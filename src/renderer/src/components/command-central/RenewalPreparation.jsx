// @ts-check
import { useState } from 'react'
import { useAuth } from '../../app-context'
import { localToday } from '../../utils/localDate'
import { minorToDecimalString } from '../../utils/adminMetrics'
import { prepareCommercialRenewalDraft, storeCommercialRenewalDraft } from '../../utils/commercialRenewalDraft'
import { commandCentralOperatorScope } from './operatorScope'

/** @param {{licenses:Record<string, any>[]}} props */
export default function RenewalPreparation({ licenses }) {
  const { user, authRuntimeStatus } = useAuth()
  const scope = commandCentralOperatorScope(user, authRuntimeStatus)
  return scope ? <RenewalPreparationScoped key={scope} licenses={licenses} operatorId={String(user?.id)} /> : null
}

/** @param {{licenses:Record<string, any>[],operatorId:string}} props */
function RenewalPreparationScoped({ licenses, operatorId }) {
  const [leadDays, setLeadDays] = useState('30')
  const [result, setResult] = useState(/** @type {ReturnType<typeof storeCommercialRenewalDraft>|null} */ (null))
  const days = /^\d+$/.test(leadDays) ? Number(leadDays) : -1
  const today = localToday()
  const candidates = licenses.map(license => ({ license, result: prepareCommercialRenewalDraft({ license, today, leadDays: days, operatorId }) }))
    .filter(entry => entry.result.ok)
  const prepare = (/** @type {Record<string, any>} */ license) => {
    try {
      setResult(storeCommercialRenewalDraft(window.localStorage, prepareCommercialRenewalDraft({ license, today: localToday(), leadDays: days, operatorId })))
    } catch {
      setResult({ ok: false, error: 'Local storage is unavailable. No renewal was sent or posted.' })
    }
  }
  return <section className="rounded-2xl border border-gray-700 bg-gray-800 p-5 space-y-3">
    <h3 className="text-lg font-semibold text-white">Local renewal preparation</h3>
    <p className="text-sm text-gray-400">Prepare a review from the last loaded subscription. No invoice, payment, approval or activation is created.</p>
    <label className="flex items-center gap-2 text-sm text-gray-300">Lead time (days)
      <input type="number" min="0" max="365" value={leadDays} onChange={e => { setLeadDays(e.target.value); setResult(null) }} className="w-20 rounded bg-gray-900 border border-gray-700 p-2" />
    </label>
    {days < 0 || days > 365 ? <p className="text-sm text-amber-300">Enter a lead time from 0 to 365 days.</p> : candidates.length === 0 ? <p className="text-sm text-gray-400">No loaded subscriptions with complete identity and revision are due in this window.</p> : candidates.map(({ license }) =>
      <div key={license.id} className="flex items-center justify-between gap-3 rounded-xl border border-gray-700 p-3">
        <div><p className="font-semibold text-white">{license.lodge_name || license.lodge_id}</p><p className="text-xs text-gray-400">{license.product_id} · term ends {String(license.expires_at).slice(0, 10)}</p></div>
        <button type="button" onClick={() => prepare(license)} className="rounded-lg bg-purple-700 px-3 py-2 text-xs font-semibold text-white">Prepare local draft</button>
      </div>)}
    {result && (result.ok ? <div role="status" className="rounded-xl bg-gray-900 p-3 text-sm text-gray-300">
      <p className="font-semibold text-white">{result.reused ? 'Existing local draft' : 'Local draft saved'} · {result.draft.state === 'blocked-pricing' ? 'Pricing evidence required' : 'Review required'}</p>
      <p>Subscription {result.draft.subscriptionId} · revision {result.draft.revision}</p>
      {result.draft.recurringMinor !== null && result.draft.currency && result.draft.scale !== null && <p>Last recorded annual recurring amount {result.draft.currency} {minorToDecimalString(BigInt(result.draft.recurringMinor), result.draft.scale)} · catalogue {result.draft.catalogueVersion}</p>}
      <p>Pending changes, discounts, credits and outstanding balance are unverified. Review against the authoritative ledger before any finalization.</p>
    </div> : <p role="alert" className="text-sm text-amber-300">{result.error}</p>)}
  </section>
}
