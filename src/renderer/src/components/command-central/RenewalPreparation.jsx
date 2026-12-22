// @ts-check
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '../../app-context'
import { localToday } from '../../utils/localDate'
import { minorToDecimalString } from '../../utils/adminMetrics'
import { prepareCommercialRenewalDraft } from '../../utils/commercialRenewalDraft'
import { commandCentralOperatorScope } from './operatorScope'
import { ErrorNotice } from '../shared/ErrorNotice'
import { addRenewalDraft, decodeRenewalDrafts, encodeRenewalDrafts, parseRenewalLeadDays } from './renewalDraftPersistence'

/** @param {{licenses:Record<string, any>[]}} props */
export default function RenewalPreparation({ licenses }) {
  const { user, authRuntimeStatus } = useAuth()
  const scope = commandCentralOperatorScope(user, authRuntimeStatus)
  return scope ? <RenewalPreparationScoped key={scope} licenses={licenses} operatorId={String(user?.id)} /> : null
}

/** @param {{licenses:Record<string, any>[],operatorId:string}} props */
function RenewalPreparationScoped({ licenses, operatorId }) {
  const [leadDays, setLeadDays] = useState('30')
  const [drafts, setDrafts] = useState(/** @type {import('./renewalDraftPersistence').RenewalDraft[]} */ ([]))
  const [selected, setSelected] = useState(/** @type {import('./renewalDraftPersistence').RenewalDraft|null} */ (null))
  const [reused, setReused] = useState(false)
  const [revision, setRevision] = useState(0)
  const [scopeKey, setScopeKey] = useState('')
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const busyRef = useRef(false)
  const generation = useRef(0)
  const load = useCallback(async () => {
    const ticket = ++generation.current
    setReady(false); setError('')
    try {
      const result = await window.api.admin.getRenewalDrafts(operatorId)
      if (!result.scopeKey) throw new Error('The protected draft scope is unavailable.')
      const loaded = decodeRenewalDrafts(result.draft?.text || '', operatorId)
      if (ticket !== generation.current) return
      setDrafts(loaded); setRevision(result.draft?.revision || 0); setScopeKey(result.scopeKey); setReady(true)
    } catch (e) { if (ticket === generation.current) setError(e?.message || 'Protected renewal drafts are unavailable.') }
  }, [operatorId])
  useEffect(() => { void load(); return () => { generation.current++ } }, [load])
  /** @param {import('./renewalDraftPersistence').RenewalDraft[]} next */
  const persist = async (next) => {
    if (!ready || busyRef.current) return false
    const ticket = generation.current
    busyRef.current = true; setBusy(true); setError('')
    try {
      const text = encodeRenewalDrafts(next, operatorId)
      const receipt = await window.api.admin.saveRenewalDrafts(operatorId, scopeKey, text, revision)
      if (ticket !== generation.current) return false
      if (receipt.text !== text || receipt.revision !== revision + 1) throw new Error('The local draft receipt is unverified. Reload protected drafts.')
      setDrafts(next); setRevision(receipt.revision); return true
    } catch (e) { if (ticket === generation.current) setError(e?.message || 'The protected draft could not be saved.'); return false }
    finally { if (ticket === generation.current) { busyRef.current = false; setBusy(false) } }
  }
  const days = parseRenewalLeadDays(leadDays)
  const today = localToday()
  const candidates = licenses.map(license => ({ license, result: prepareCommercialRenewalDraft({ license, today, leadDays: days, operatorId }) }))
    .filter(entry => entry.result.ok)
  /** @param {Record<string, any>} license */
  const prepare = async (license) => {
    if (!ready || busyRef.current) return
    setError('')
    try {
      const result = prepareCommercialRenewalDraft({ license, today: localToday(), leadDays: days, operatorId })
      if (!result.ok || !result.draft) throw new Error(result.error || 'The subscription cannot be prepared.')
      const next = addRenewalDraft(drafts, result.draft, operatorId)
      if (!next.reused && !await persist(next.drafts)) return
      setSelected(next.draft); setReused(next.reused)
    } catch (e) { setError(e?.message || 'The protected draft could not be prepared.') }
  }
  return <section className="rounded-2xl border border-gray-700 bg-gray-800 p-5 space-y-3">
    <h3 className="text-lg font-semibold text-white">Local renewal preparation</h3>
    <p className="text-sm text-gray-400">Prepare a protected local review from the last loaded subscription. No invoice, payment, approval or activation is created.</p>
    {error && <ErrorNotice className="text-sm text-amber-300">{error} <button type="button" disabled={busy} onClick={() => void load()} className="underline">Reload protected drafts</button></ErrorNotice>}
    <label className="flex items-center gap-2 text-sm text-gray-300">Lead time (days)
      <input type="number" min="0" max="365" value={leadDays} onChange={e => { setLeadDays(e.target.value); setSelected(null) }} className="w-20 rounded bg-gray-900 border border-gray-700 p-2" />
    </label>
    {days < 0 || days > 365 ? <p className="text-sm text-amber-300">Enter a lead time from 0 to 365 days.</p> : candidates.length === 0 ? <p className="text-sm text-gray-400">No loaded subscriptions with complete identity and revision are due in this window.</p> : candidates.map(({ license }) =>
      <div key={license.id} className="flex items-center justify-between gap-3 rounded-xl border border-gray-700 p-3">
        <div><p className="font-semibold text-white">{license.lodge_name || license.lodge_id}</p><p className="text-xs text-gray-400">{license.product_id} · term ends {String(license.expires_at).slice(0, 10)}</p></div>
        <button type="button" disabled={!ready || busy} onClick={() => void prepare(license)} className="rounded-lg bg-purple-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">Prepare local draft</button>
      </div>)}
    {drafts.length > 0 && <div className="space-y-2"><h4 className="text-sm font-semibold text-white">Protected local drafts</h4>
      {drafts.map(draft => <div key={draft.occurrenceKey} className="flex items-center gap-3 text-xs text-gray-300">
        <span className="flex-1">{draft.subscriptionId} · {draft.termEnd} · {draft.revision} · {draft.state}</span>
        <button type="button" disabled={busy} onClick={() => { setSelected(draft); setReused(true) }} className="underline">Review</button>
        <button type="button" disabled={busy || !ready} onClick={() => {
          if (window.confirm('Remove this protected local renewal draft?')) {
            void persist(drafts.filter(d => d.occurrenceKey !== draft.occurrenceKey)).then(ok => { if (ok && selected?.occurrenceKey === draft.occurrenceKey) setSelected(null) })
          }
        }} className="underline">Remove</button>
      </div>)}
    </div>}
    {selected && <div role="status" className="rounded-xl bg-gray-900 p-3 text-sm text-gray-300">
      <p className="font-semibold text-white">{reused ? 'Existing local draft' : 'Local draft saved'} · {selected.state === 'blocked-pricing' ? 'Pricing evidence required' : 'Review required'}</p>
      <p>Subscription {selected.subscriptionId} · revision {selected.revision}</p>
      {selected.recurringMinor !== null && selected.currency && selected.scale !== null && <p>Last recorded annual recurring amount {selected.currency} {minorToDecimalString(BigInt(selected.recurringMinor), selected.scale)} · catalogue {selected.catalogueVersion}</p>}
      <p>Pending changes, discounts, credits and outstanding balance are unverified. Review the current subscription and authoritative ledger before any finalization.</p>
    </div>}
  </section>
}
