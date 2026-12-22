import { businessDateAt, configuredBusinessTimezone } from '../../../../../shared/businessDate.js'

const valid = (r) => r?.complete === true && Array.isArray(r.unavailable) && r.unavailable.length === 0
  && r.pagination?.has_more === false && Number.isSafeInteger(r.snapshot_watermark)
const scope = (s) => JSON.stringify(['business_id', 'outlet_id', 'actor_staff_id', 'device_id', 'role'].map(k => s?.[k]))

// The close assessment is the authority for these counts. Its normal
// period-complete blocker is intentionally excluded from daily work.
export async function loadTodayAccountingChecks(query, expected) {
  const bootstrap = await query('bootstrap', {})
  const business = bootstrap?.data?.business
  const timezone = configuredBusinessTimezone(bootstrap)
  if (!valid(bootstrap) || bootstrap.scope?.business_id !== expected.businessId
    || bootstrap.scope?.outlet_id !== expected.outletId || bootstrap.scope?.actor_staff_id !== expected.actorStaffId
    || !bootstrap.scope?.device_id || business?.id !== expected.businessId || !timezone) {
    throw new Error('The local accounting scope could not be verified.')
  }
  // The authority's current_business_date uses the configured timezone at midnight.
  const date = businessDateAt(bootstrap.as_of, { timeZone: timezone, cutoff: '00:00' })
  if (!date) throw new Error('The local accounting date is unavailable.')
  const period = date.slice(0, 7)
  const result = await query('accounting.period_close.checklist', { period })
  const assessment = result?.data?.current_assessment
  if (!valid(result) || scope(result.scope) !== scope(bootstrap.scope)
    || result.snapshot_watermark !== bootstrap.snapshot_watermark || result.data?.period !== period
    || assessment?.period !== period || !Array.isArray(assessment.checks)) {
    throw new Error('The local accounting checks changed or are incomplete. Refresh before relying on them.')
  }
  const counts = {}
  for (const check of assessment.checks) {
    if (!check || typeof check.code !== 'string' || !Number.isSafeInteger(check.count) || check.count < 0 || check.code in counts) {
      throw new Error('The local accounting checks are invalid.')
    }
    counts[check.code] = check.count
  }
  const groups = {
    bank: ['bank_packets', 'bank_statement_coverage', 'bank_exceptions', 'bank_statement_lines', 'bank_allocations'],
    payroll: ['payroll_runs'],
    documents: ['ap_invoices', 'ap_credit_notes'],
    close: ['journal_integrity', 'journal_scope', 'manual_journals']
  }
  return { period, groups: Object.fromEntries(Object.entries(groups).map(([name, codes]) => [name,
    codes.every(code => Object.hasOwn(counts, code)) ? codes.filter(code => counts[code] > 0).length : null])) }
}
