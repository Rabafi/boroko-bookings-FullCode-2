// A disposable, encrypted cache of scoped report aggregates. Every read first
// obtains fresh authority and report permission from the local service.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadDailySalesBriefing, loadBriefingWeekdayComparison, summarizeBriefingWeekdays } from '../../shared/dailySalesBriefing.js'
import { loadBriefingExpenseComparison } from '../../shared/dailyExpenseBriefing.js'
import { loadBriefingGrossProfit } from '../../shared/dailyProfitBriefing.js'

const VERSION = 3
const scopeParts = (scope) => ['business_id', 'outlet_id', 'actor_staff_id', 'device_id', 'role'].map(k => scope?.[k])
const keyFor = (scope) => createHash('sha256').update(JSON.stringify([VERSION, ...scopeParts(scope)])).digest('hex')

/** @param {{query:(name:string,filters?:object)=>Promise<any>,userDataPath:string,safeStorage:{isEncryptionAvailable:()=>boolean,encryptString:(s:string)=>Buffer,decryptString:(b:Buffer)=>string}}} options */
export function createDailyBriefingStore({ query, userDataPath, safeStorage }) {
  const directory = join(userDataPath, 'bar-daily-briefings')
  const read = (file) => {
    try {
      if (!safeStorage.isEncryptionAvailable() || !existsSync(file)) return null
      return JSON.parse(safeStorage.decryptString(readFileSync(file)))
    } catch { return null }
  }
  const save = (file, value) => {
    let temporary
    try {
      if (!safeStorage.isEncryptionAvailable()) return
      mkdirSync(directory, { recursive: true })
      temporary = `${file}.${randomUUID()}.tmp`
      writeFileSync(temporary, safeStorage.encryptString(JSON.stringify(value)), { flag: 'wx', mode: 0o600 })
      renameSync(temporary, file)
    } catch {
      if (temporary) { try { unlinkSync(temporary) } catch { /* derived cache only */ } }
    }
  }
  return async function load() {
    let bootstrap, current, pending, file
    const readQuery = async (name, filters = {}) => {
      if (name === 'bootstrap') return (bootstrap = await query(name, filters))
      if (name !== 'reports.sales_controls') throw new Error('Unsupported briefing query.')
      if (!filters.from) return (current = await query(name, filters))
      // loadDailySalesBriefing has already checked bootstrap and the current
      // report. Never use a cache without a fresh matching authorized scope.
      if (current?.complete === true && current?.scope?.role && current?.scope?.device_id
        && JSON.stringify(scopeParts(current.scope)) === JSON.stringify(scopeParts(bootstrap?.scope))
        && Number.isSafeInteger(current.snapshot_watermark)) {
        file = join(directory, keyFor(current.scope) + '.bin')
        const cached = read(file)
        const profile = JSON.stringify([bootstrap?.data?.business?.currency, bootstrap?.data?.business?.timezone,
          bootstrap?.data?.settings?.timezone, bootstrap?.data?.settings?.currency])
        if (cached?.version === VERSION && cached.profile === profile && cached.watermark === current.snapshot_watermark
          && cached.date === filters.from && filters.from === filters.to
          && JSON.stringify(scopeParts(cached.result?.scope)) === JSON.stringify(scopeParts(current.scope))) return { ...cached.result, as_of: current.as_of }
      }
      const result = await query(name, filters)
      pending = { version: VERSION, profile: JSON.stringify([bootstrap?.data?.business?.currency, bootstrap?.data?.business?.timezone,
        bootstrap?.data?.settings?.timezone, bootstrap?.data?.settings?.currency]), date: filters.from, watermark: result?.snapshot_watermark, result: {
        complete: result?.complete, unavailable: result?.unavailable, pagination: result?.pagination,
        scope: result?.scope, snapshot_watermark: result?.snapshot_watermark, as_of: result?.as_of,
        data: Object.fromEntries(['dataset_complete', 'from', 'to', 'gross_sales', 'returns', 'tax', 'tips', 'net_recorded_sales', 'completed_sale_count', 'comparison_coverage']
          .map(k => [k, result?.data?.[k]]))
      } }
      return result
    }
    // Obtain the identity from the authenticated session, never from renderer input.
    bootstrap = await query('bootstrap', {})
    const scope = bootstrap?.scope
    const model = await loadDailySalesBriefing((name, filters) => name === 'bootstrap' ? Promise.resolve(bootstrap) : readQuery(name, filters), {
      businessId: scope?.business_id, outletId: scope?.outlet_id, actorStaffId: scope?.actor_staff_id
    })
    if (pending && file && pending.watermark === model.watermark) save(file, pending)
    let comparison = null
    if (file && model.comparisonBasis && model.closedCoverage) {
      const comparisonFile = file + '.comparison'
      const profile = JSON.stringify([model.comparisonBasis, model.closedCoverage])
      const cached = read(comparisonFile)
      const age = Date.now() - Date.parse(model.asOf)
      const dayMs = 86400000
      const validDays = Array.isArray(cached?.days) && cached.days.every(day => {
        const difference = (Date.parse(model.businessDate + 'T00:00:00Z') - Date.parse(day?.date + 'T00:00:00Z')) / dayMs
        return Number.isInteger(difference) && difference >= 7 && difference <= 56 && difference % 7 === 0
      })
      if (cached?.version === VERSION && cached.profile === profile && cached.watermark === model.watermark
        && cached.date === model.businessDate && JSON.stringify(cached.scope) === JSON.stringify(scopeParts(model.scope))
        && Number.isFinite(age) && age >= -30000 && age <= 300000 && validDays) {
        comparison = summarizeBriefingWeekdays(cached.days, model.amounts.net_recorded_sales)
      }
      if (!comparison) {
        try {
          comparison = await loadBriefingWeekdayComparison((name, filters) => name === 'bootstrap'
            ? Promise.resolve(bootstrap) : query(name, filters), model)
          if (comparison) save(comparisonFile, { version: VERSION, profile, watermark: model.watermark,
            date: model.businessDate, scope: scopeParts(model.scope), days: comparison.days })
        } catch { /* Optional comparison cannot hide the verified primary briefing. */ }
      }
    }
    let expenses = null, grossProfit = null
    if (comparison && bootstrap?.data?.operator?.capabilities?.includes('accounting.read')) {
      try { expenses = await loadBriefingExpenseComparison(query, { ...model, comparison }) }
      catch { /* Accounting access or complete journal evidence is unavailable. */ }
      try { grossProfit = await loadBriefingGrossProfit(query, { ...model, comparison }) }
      catch { /* Missing or unreconciled cost coverage leaves profit unavailable. */ }
    }
    return { ...model, comparison, expenses, grossProfit }
  }
}
