import { useEffect, useState } from 'react'
import { comparePayrollRuns, priorEquivalentPayrollRun } from './payrollComparison.js'

const labels = { gross: 'Gross', tax: 'Tax', social_security: 'Social security', pension: 'Pension', health_fixed: 'Health', deductions: 'Deductions', net: 'Net' }

/** Read-only comparison of two verified snapshots from the same local scope. */
export default function PayrollComparisonPanel({ api, current, runs, watermark }) {
  const [comparison, setComparison] = useState(null)
  const [message, setMessage] = useState('Loading the prior equivalent payroll…')
  useEffect(() => {
    let active = true
    setComparison(null)
    const previous = priorEquivalentPayrollRun(current, runs)
    if (!previous) {
      setMessage('No unambiguous earlier finalised run with the same period length or calendar-month cadence is available.')
      return () => { active = false }
    }
    setMessage('Loading the prior equivalent payroll…')
    api.getRun(previous.id, watermark).then(run => {
      if (!active) return
      setComparison(comparePayrollRuns(current, run))
      setMessage('')
    }).catch(() => {
      if (active) setMessage('The prior snapshot could not be verified or compared. Refresh payroll to try again.')
    })
    return () => { active = false }
  }, [api, current, runs, watermark])
  return <section className="mb-4 rounded-xl border border-slate-200 p-3">
    <h3 className="font-semibold">Change from prior equivalent payroll</h3>
    {message && <p className="mt-2 text-sm text-slate-600">{message}</p>}
    {comparison && <>
      <p className="mt-1 text-xs text-slate-600">Compared with {comparison.period_start}–{comparison.period_end}. Amounts show current minus prior in {comparison.currency}.</p>
      <div className="mt-3 overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-slate-500"><th>Employee</th>{Object.values(labels).map(label => <th key={label} className="text-right">{label}</th>)}</tr></thead>
        <tbody><tr className="border-b font-semibold"><td>All employees</td>{Object.keys(labels).map(key => <td key={key} className="text-right">{comparison.totals[key]}</td>)}</tr>
          {comparison.employees.map(employee => <tr key={employee.id} className="border-b"><td className="py-2">{employee.name}{employee.presence !== 'both' && <small className="block text-slate-500">{employee.presence}</small>}</td>
            {Object.keys(labels).map(key => <td key={key} className="text-right">{employee.delta[key]}</td>)}</tr>)}</tbody></table></div>
    </>}
  </section>
}
