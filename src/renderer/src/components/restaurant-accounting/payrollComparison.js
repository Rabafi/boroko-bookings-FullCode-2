// Compare complete, frozen local payroll runs only. Missing evidence is unknown.
import { formatCentsSigned } from './bankStatementParser.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const components = ['gross', 'tax', 'social_security', 'pension', 'health_fixed', 'deductions', 'net']

function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date.getTime() / 86400000 : null
}

function cadence(run) {
  const start = day(run?.period_start), end = day(run?.period_end)
  if (start === null || end === null || end < start) return null
  const after = new Date((end + 1) * 86400000)
  if (String(run.period_start).endsWith('-01') && after.getUTCDate() === 1 && end - start >= 27 && end - start <= 30) return 'calendar-month'
  return `days:${end - start + 1}`
}

/** Return the nearest unambiguous earlier finalised run of the same cadence. */
export function priorEquivalentPayrollRun(current, runs) {
  const basis = cadence(current)
  if (!basis || !current?.snapshot_hash || current.calculation_version !== 'local-payroll-v1') return null
  const candidates = (Array.isArray(runs) ? runs : []).filter(run => run?.id !== current.id
    && run.status === 'finalised' && run.calculation_version === current.calculation_version
    && /^[a-f0-9]{64}$/.test(String(run.snapshot_hash || '')) && cadence(run) === basis
    && run.period_end < current.period_start)
    .sort((a, b) => String(b.period_end).localeCompare(String(a.period_end)))
  if (!candidates.length || candidates[1]?.period_end === candidates[0].period_end) return null
  return candidates[0]
}

function money(value) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value ?? ''))
  if (!match) throw new Error('Payroll comparison is missing exact component amounts.')
  return BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0') || '0')
}

function readRun(run) {
  if (!run || run.roster_complete !== true || run.calculation_version !== 'local-payroll-v1'
    || !/^[a-f0-9]{64}$/.test(String(run.snapshot_hash || '')) || !/^[A-Z]{3}$/.test(String(run.currency || ''))
    || !Array.isArray(run.lines) || !run.lines.length || !Array.isArray(run.roster)) throw new Error('Payroll comparison requires complete verified snapshots.')
  const rosterIds = new Set(), includedIds = new Set()
  for (const member of run.roster) {
    if (!UUID.test(String(member?.staff_id || '')) || rosterIds.has(member.staff_id)
      || !['included', 'excluded'].includes(member.disposition)) throw new Error('Payroll comparison has an invalid roster.')
    rosterIds.add(member.staff_id)
    if (member.disposition === 'included') includedIds.add(member.staff_id)
  }
  const rows = new Map(), totals = Object.fromEntries(components.map(key => [key, 0n]))
  for (const line of run.lines) {
    if (!UUID.test(String(line?.staff_id || '')) || rows.has(line.staff_id) || !includedIds.has(line.staff_id)) throw new Error('Payroll comparison has an invalid employee identity.')
    const amounts = Object.fromEntries(components.map(key => [key, money(line[key])]))
    if (amounts.tax + amounts.social_security + amounts.pension + amounts.health_fixed !== amounts.deductions
      || amounts.gross - amounts.deductions !== amounts.net) throw new Error('Payroll comparison components do not reconcile.')
    for (const key of components) totals[key] += amounts[key]
    rows.set(line.staff_id, { name: String(line.staff_name || 'Employee'), amounts })
  }
  if (rows.size !== includedIds.size || totals.gross !== money(run.gross_total) || totals.deductions !== money(run.deductions_total)
    || totals.net !== money(run.net_total)) throw new Error('Payroll comparison totals do not reconcile.')
  return { rows, totals }
}

/** Amounts are exact signed decimal strings. A missing employee is labelled. */
export function comparePayrollRuns(current, previous) {
  if (!previous || priorEquivalentPayrollRun(current, [previous])?.id !== previous.id
    || current.currency !== previous.currency) throw new Error('These payroll snapshots are not comparable.')
  const a = readRun(current), b = readRun(previous)
  const delta = (x, y) => Object.fromEntries(components.map(key => [key, formatCentsSigned((x?.[key] || 0n) - (y?.[key] || 0n))]))
  const ids = [...new Set([...a.rows.keys(), ...b.rows.keys()])].sort()
  return { previous_id: previous.id, period_start: previous.period_start, period_end: previous.period_end,
    currency: current.currency, totals: delta(a.totals, b.totals), employees: ids.map(id => ({
      id, name: a.rows.get(id)?.name || b.rows.get(id)?.name || 'Employee',
      presence: !a.rows.has(id) ? 'previous only' : !b.rows.has(id) ? 'current only' : 'both',
      delta: delta(a.rows.get(id)?.amounts, b.rows.get(id)?.amounts)
    })) }
}
