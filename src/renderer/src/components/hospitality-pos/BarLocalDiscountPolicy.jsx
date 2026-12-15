import { useEffect, useState } from 'react'

const PERCENT = /^(?:0|[1-9]\d{0,2})(?:\.\d{1,4})?$/

/** Existing Legacy local Bar control for the manager-approval threshold. */
export default function BarLocalDiscountPolicy({ policy, busy, blocked, onCommand }) {
  const [approval, setApproval] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!policy) return
    setApproval(String(policy.approval_threshold_percent))
    setError('')
  }, [policy?.approval_threshold_percent])

  const save = (event) => {
    event.preventDefault()
    setError('')
    if (!PERCENT.test(approval) || Number(approval) > 100) {
      setError('Enter a percentage from 0 to 100 with up to four decimal places.')
      return
    }
    onCommand('settings.update', { key: 'discount_approval_threshold_percent', value: approval })
  }

  return <section className="mt-5 max-w-3xl rounded-xl border border-slate-700 bg-slate-900 p-4">
    <h3 className="font-semibold">Discount approval</h3>
    <p className="mt-1 text-xs text-slate-400">A discount above this percentage needs a different authorised manager. Managers can approve up to the item’s full menu value; the discount cannot exceed that value.</p>
    <form onSubmit={save} className="mt-3 max-w-md">
      <label className="block text-xs">Manager approval threshold (%)<input required inputMode="decimal" value={approval} onChange={(event) => setApproval(event.target.value)} disabled={busy || blocked || !policy} className="mt-1 w-full rounded bg-slate-800 p-2" /></label>
      <button type="submit" disabled={busy || blocked || !policy || approval === String(policy?.approval_threshold_percent)} className="mt-2 rounded bg-slate-700 px-3 py-2 text-sm disabled:opacity-40">Save threshold</button>
    </form>
    {error && <p role="alert" className="mt-2 text-sm text-red-200">{error}</p>}
    {!policy && <p className="mt-2 text-xs text-amber-200">Discount approval policy is unavailable until the local authority refresh succeeds.</p>}
  </section>
}
