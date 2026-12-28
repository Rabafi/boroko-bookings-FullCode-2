// @ts-check

/** Resolve the authenticated service's canonical staff ID. A legacy ID is
 * accepted only when it is a UUID and no conflicting canonical ID is present.
 * @param {unknown} staff
 * @returns {string | null}
 */
export function resolveLocalBarStaffId(staff) {
  if (!staff || typeof staff !== 'object' || Array.isArray(staff)) return null
  const record = /** @type {{staff_id?: unknown, id?: unknown}} */ (staff)
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const canonical = record.staff_id
  const legacy = record.id
  if (canonical != null && (typeof canonical !== 'string' || !uuid.test(canonical))) return null
  if (legacy != null && (typeof legacy !== 'string' || !uuid.test(legacy))) return null
  if (typeof canonical === 'string' && typeof legacy === 'string' && canonical.toLowerCase() !== legacy.toLowerCase()) return null
  const id = canonical ?? legacy
  return typeof id === 'string' ? id.toLowerCase() : null
}

/** Bind local privileged IPC to the current serving session, including a
 * switched operator. A base login cannot confer its rights on that operator.
 * @param {any} status @param {any} serving
 */
export function projectLocalBarServingStatus(status, serving) {
  const base = status?.session
  const actor = resolveLocalBarStaffId(serving?.staff)
  if (!status?.session_active || !base || !actor || !['base', 'operator'].includes(serving?.kind)
    || !base.business_id || !base.outlet_id || !base.device_id
    || serving.business_id !== base.business_id || serving.outlet_id !== base.outlet_id
    || serving.device_id !== base.device_id || serving.authority_epoch !== base.authority_epoch
    || (serving.kind === 'base' && actor !== resolveLocalBarStaffId(base.staff))
    || typeof serving.staff.role !== 'string' || !Array.isArray(serving.staff.capabilities)
    || !serving.staff.capabilities.every((/** @type {unknown} */ cap) => typeof cap === 'string')) {
    return { ...status, session_active: false, session: null }
  }
  return { ...status, session: { ...base, staff: serving.staff } }
}
