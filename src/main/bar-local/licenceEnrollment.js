// @ts-check
// The renderer supplies only explicit consent and the account action. Scope
// comes from the live local owner session; credentials never enter a file.
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const keysAre = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))

/** @param {any} status */
export function licenceEnrollmentScope(status) {
  const authority = status?.adapter?.authority, session = status?.session
  if (status?.authority_mode !== 'bar_local' || status.training || !status.session_active
    || session?.staff?.role !== 'owner' || !uuid(session.staff.id ?? session.staff.staff_id)
    || !uuid(session.business_id) || !uuid(session.device_id)
    || !uuid(authority?.authority_id) || authority.business_id !== session.business_id
    || !Number.isSafeInteger(authority.authority_epoch) || authority.authority_epoch < 1
    || session.authority_epoch !== authority.authority_epoch) return null
  return { business_id: session.business_id, authority_id: authority.authority_id,
    authority_epoch: authority.authority_epoch, device_id: session.device_id }
}

/** @param {any} status @param {any} input */
export function buildLicenceEnrollmentRequest(status, input) {
  const scope = licenceEnrollmentScope(status)
  if (!scope || !keysAre(input, ['consent', 'account']) || input.consent !== true) throw new Error('An authorized local owner and explicit licence consent are required.')
  const account = input.account
  const fields = { sign_in: ['action', 'email', 'password'], sign_up: ['action', 'email', 'password'],
    verify: ['action', 'email', 'token'], resend: ['action', 'email'] }
  if (!object(account) || !Object.hasOwn(fields, account.action) || !keysAre(account, fields[account.action])
    || typeof account.email !== 'string' || account.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.email.trim())
    || (['sign_in', 'sign_up'].includes(account.action) && (typeof account.password !== 'string' || !account.password.length || account.password.length > 256))
    || (account.action === 'verify' && (typeof account.token !== 'string' || !/^\d{6,10}$/.test(account.token)))) {
    throw new Error('Enter valid licence account details for the selected action.')
  }
  return { consent: true, ...scope, account: { ...account, email: account.email.trim().toLowerCase() } }
}

/** @param {any} response @param {ReturnType<typeof licenceEnrollmentScope>} scope */
export function verifyLicenceEnrollment(response, scope) {
  const result = response?.licence_enrollment
  if (!scope || response?.ok !== true || !object(result)
    || Object.keys(scope).some(key => result[key] !== scope[key])
    || !['verified', 'verification_pending', 'verification_sent'].includes(result.status)
    || (result.status === 'verified' && !uuid(result.binding_id))
    || (result.status !== 'verified' && result.binding_id != null)) {
    throw new Error('The service did not confirm licence enrollment for this Bar. Refresh before retrying.')
  }
  return result
}

/** A confirmed enrollment is durable independently of the later grant refresh.
 * @param {ReturnType<typeof verifyLicenceEnrollment>} enrollment
 * @param {()=>Promise<any>} refresh */
export async function finishLicenceEnrollment(enrollment, refresh) {
  if (enrollment.status !== 'verified') return { ok: true, licence_enrollment: enrollment, refresh: null }
  try {
    const result = await refresh()
    return { ok: true, licence_enrollment: enrollment, refresh: { status: result?.delivery_status === 'installed' ? 'installed' : 'pending' } }
  } catch { return { ok: true, licence_enrollment: enrollment, refresh: { status: 'failed' } } }
}
