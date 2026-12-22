// @ts-check
import { currencyMinorScale, normalizeCurrencyCode } from './adminMetrics.js'

/** @param {unknown} value */
function dateOnly(value) {
  const text = String(value || '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null
  const date = new Date(`${text}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text ? text : null
}

/** @param {unknown} value @param {number} scale */
function minorAmount(value, scale) {
  const raw = String(value ?? '').trim()
  if (!/^\d+(?:\.\d+)?$/.test(raw)) return null
  const [whole, fraction = ''] = raw.split('.')
  if (fraction.length > scale) return null
  return (BigInt(whole) * 10n ** BigInt(scale) + BigInt((fraction + '0'.repeat(scale)).slice(0, scale) || '0')).toString()
}

/**
 * Prepare a local review only. No catalogue fallback or inferred balance can
 * become a billable amount. The stored subscription snapshot is historical.
 * @param {{license:Record<string, any>, today:string, leadDays:number, operatorId:string}} input
 */
export function prepareCommercialRenewalDraft({ license, today, leadDays, operatorId }) {
  const termEnd = dateOnly(license?.expires_at)
  const asOf = dateOnly(today)
  const id = String(license?.id || '').trim()
  const lodgeId = String(license?.lodge_id || '').trim()
  const productId = String(license?.product_id || '').trim()
  const revision = String(license?.updated_at || '').trim()
  if (!id || !lodgeId || !productId || !revision || !termEnd || !asOf || !operatorId ||
      !Number.isInteger(leadDays) || leadDays < 0 || leadDays > 365) {
    return { ok: false, error: 'Subscription identity, revision, term end, operator and a valid lead time are required.' }
  }
  const daysRemaining = (Date.parse(`${termEnd}T00:00:00Z`) - Date.parse(`${asOf}T00:00:00Z`)) / 86400000
  if (daysRemaining > leadDays) return { ok: false, error: 'This subscription is outside the configured renewal lead time.' }
  const snapshot = license.commercial_pricing_snapshot
  const currency = normalizeCurrencyCode(snapshot?.currency)
  const scale = currencyMinorScale(currency)
  const version = String(snapshot?.catalog_version || '').trim()
  const packageKey = String(license.commercial_package_key || '').trim()
  const lines = Array.isArray(snapshot?.lines) ? snapshot.lines : []
  const selected = snapshot?.selection?.selected_addon_keys
  const packageLines = lines.filter(line => line?.line_type === 'package' && line?.key === packageKey)
  const addonLines = lines.filter(line => line?.line_type === 'addon').map(line => String(line.key || '')).sort()
  const selectionMatches = Array.isArray(selected) && selected.every(key => typeof key === 'string') &&
    JSON.stringify([...selected].sort()) === JSON.stringify(addonLines) && packageLines.length === 1 && lines.length === addonLines.length + 1
  const matching = !!currency && scale !== null && !!version && version === String(license.commercial_catalog_version || '').trim() &&
    currency === normalizeCurrencyCode(license.currency) && snapshot?.product_id === productId &&
    !!packageKey && snapshot?.commercial_package_key === packageKey && selectionMatches
  const pricedLines = matching && scale !== null ? lines.map(line => ({
    key: String(line?.key || ''), basis: String(line?.billing_basis || ''),
    recurringMinor: minorAmount(line?.recurring_amount, scale)
  })) : []
  const total = matching && scale !== null ? minorAmount(snapshot?.totals?.recurring_annual, scale) : null
  const validLines = pricedLines.length > 0 && new Set(pricedLines.map(line => line.key)).size === pricedLines.length && pricedLines.every(line => line.key &&
    ['annual_license', 'annual_addon', 'initial_purchase', 'one_time_addon'].includes(line.basis) && line.recurringMinor !== null &&
    (['annual_license', 'annual_addon'].includes(line.basis) || line.recurringMinor === '0'))
  const priceComplete = validLines && total !== null && pricedLines.reduce((sum, line) => sum + BigInt(line.recurringMinor || '0'), 0n) === BigInt(total)
  const occurrenceKey = JSON.stringify([id, termEnd, revision])
  return { ok: true, draft: {
    occurrenceKey, subscriptionId: id, lodgeId, productId, termEnd, revision, operatorId, preparedOn: asOf,
    leadDays, daysRemaining, state: priceComplete ? 'review-required' : 'blocked-pricing',
    catalogueVersion: priceComplete ? version : null, currency: priceComplete ? currency : null,
    scale: priceComplete ? scale : null, lines: priceComplete ? pricedLines : [], recurringMinor: priceComplete ? total : null,
    pendingChange: 'unknown', discounts: 'unknown', credits: 'unknown', outstanding: 'unknown'
  } }
}

/**
 * One local draft per subscription and term. A revision change needs review of
 * the existing draft and cannot silently create another occurrence.
 * @param {Pick<Storage,'getItem'|'setItem'>} storage @param {ReturnType<typeof prepareCommercialRenewalDraft>} result
 */
export function storeCommercialRenewalDraft(storage, result) {
  if (!result.ok) return result
  const draft = result.draft
  const key = `cc-renewal-draft:v1:${encodeURIComponent(draft.subscriptionId)}:${draft.termEnd}`
  try {
    const existing = storage.getItem(key)
    if (existing) {
      const saved = JSON.parse(existing)
      if (saved.occurrenceKey !== draft.occurrenceKey) return { ok: false, error: 'The subscription changed. Review the existing renewal draft before preparing another.' }
      return { ok: true, draft: saved, reused: true }
    }
    const serialized = JSON.stringify(draft)
    storage.setItem(key, serialized)
    if (storage.getItem(key) !== serialized) throw new Error('Storage verification failed')
    return { ok: true, draft, reused: false }
  } catch {
    return { ok: false, error: 'The local renewal draft could not be saved safely. Check device storage and retry.' }
  }
}
