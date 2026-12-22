import { useCallback, useEffect, useRef, useState } from 'react'
import { supportDraftForSnapshot } from '../../../../shared/commandCentralIncidents.js'
import { ErrorNotice } from '../shared/ErrorNotice'
import { createCcReadFence } from './readFence'
import { readSupportEvidence } from './supportEvidenceRead'

// Mounted with the company/operator scope. The main process verifies the
// company and local authority before returning this redacted projection.
/** @param {{businessId:string,openCases:number|null}} props */
export default function SupportEvidencePanel({ businessId, openCases }) {
  const [snapshot, setSnapshot] = useState(/** @type {ReturnType<typeof import('../../../../shared/commandCentralIncidents.js').projectSupportSnapshot>} */ (null))
  const [draft, setDraft] = useState(/** @type {string|null} */ (null))
  const [draftOpen, setDraftOpen] = useState(false)
  const [draftRevision, setDraftRevision] = useState(0)
  const [savedText, setSavedText] = useState(null)
  const [draftBusy, setDraftBusy] = useState(false)
  const [draftError, setDraftError] = useState('')
  const generation = useRef(0)
  const readFence = useRef(createCcReadFence())
  readFence.current.setScope(businessId)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const loadEvidence = useCallback(async () => {
    setSnapshot(null); setFailed(false); setLoading(true)
    const result = await readSupportEvidence(readFence.current, window.api?.admin?.getLocalCompanySupportEvidence, businessId)
    if (result.status === 'superseded') return
    if (result.status === 'ready') setSnapshot(result.value)
    if (result.status === 'failed') setFailed(true)
    setLoading(false)
  }, [businessId])
  useEffect(() => {
    generation.current++
    setDraft(null); setDraftOpen(false); setDraftRevision(0); setSavedText(null); setDraftError(''); setDraftBusy(false)
    void loadEvidence()
    return () => { readFence.current.invalidate(); generation.current++ }
  }, [loadEvidence])
  const openDraft = async () => {
    const ticket = generation.current
    setDraftBusy(true); setDraftError('')
    try {
      const read = window.api?.admin?.getLocalCompanySupportDraft
      if (typeof read !== 'function') throw new Error('Protected draft storage is unavailable.')
      const stored = await read(businessId)
      if (ticket !== generation.current) return
      const text = stored?.text ?? supportDraftForSnapshot(snapshot, openCases)
      setDraft(text); setSavedText(stored?.text ?? null); setDraftRevision(stored?.revision || 0); setDraftOpen(true)
    } catch (error) { if (ticket === generation.current) setDraftError(error?.message || 'The protected draft could not be opened.') }
    finally { if (ticket === generation.current) setDraftBusy(false) }
  }
  const saveDraft = async () => {
    const ticket = generation.current
    setDraftBusy(true); setDraftError('')
    try {
      const save = window.api?.admin?.saveLocalCompanySupportDraft
      if (typeof save !== 'function') throw new Error('Protected draft storage is unavailable.')
      const stored = await save(businessId, draft, draftRevision)
      if (ticket !== generation.current) return
      setSavedText(stored.text); setDraftRevision(stored.revision)
    } catch (error) { if (ticket === generation.current) setDraftError(error?.message || 'The protected draft could not be saved.') }
    finally { if (ticket === generation.current) setDraftBusy(false) }
  }
  if (loading) return <p className="text-xs text-gray-400">Checking retained local support evidence…</p>
  if (!snapshot) return <div className="space-y-1">
    <p className="text-xs text-gray-400">{failed
      ? 'Local support evidence could not be verified.' : 'No retained local support snapshot is available for this company.'}</p>
    <button type="button" className="text-xs text-purple-300 underline" onClick={() => void loadEvidence()}>Retry local evidence</button>
  </div>
  const next = snapshot.freshness === 'stale' ? 'Request a fresh authorized snapshot.'
    : snapshot.licenceAssignment === 'assigned' && snapshot.licenceAcknowledged === false ? 'Review licence installation acknowledgement.'
      : snapshot.pendingOperations > 0 ? 'Review local operations in System Health.'
        : 'Review open cases and confirm the reported symptom.'
  return <section className="bg-gray-800 rounded-xl p-4 space-y-2" aria-label="Retained support evidence">
    <h3 className="text-sm font-semibold text-white">Support evidence</h3>
    <p className="text-xs text-gray-300">{snapshot.freshness} · observed {snapshot.observedAt} · revision {snapshot.revision}</p>
    <p className="text-xs text-gray-300">Local Bar service version · {snapshot.serviceVersion || 'Unknown'}</p>
    <p className="text-xs text-gray-400">Version support status · Unknown. {snapshot.versionReview.nextAction}</p>
    <p className="text-xs text-gray-300">Licence · {snapshot.licenceAssignment || 'Assignment unknown'} · {snapshot.licenceAcknowledged === null ? 'Acknowledgement unknown' : snapshot.licenceAcknowledged ? 'Acknowledged' : 'Acknowledgement missing'}</p>
    <p className="text-xs text-gray-300">Pending local operations · {snapshot.pendingOperations ?? 'Unknown'}</p>
    <p className="text-xs text-gray-300">Last reporting receipt · {snapshot.lastReportingReceipt || 'Unknown'} · Last Sync attempt · Unknown</p>
    <p className="text-xs text-gray-300">Last recovery package evidence · {snapshot.lastRecoveryEvidence || 'Unknown'}</p>
    <p className="text-xs text-gray-400">Incident history and protection coverage · Unknown</p>
    <p className="text-xs text-amber-300">Next action · {next}</p>
    {draftError && <ErrorNotice className="text-xs text-red-300">{draftError}</ErrorNotice>}
    {!draftOpen ? <button type="button" disabled={draftBusy} className="text-xs text-purple-300 underline" onClick={() => void openDraft()}>
      {draft === null ? 'Prepare or open local draft' : 'Reopen local draft'}</button>
      : <div className="space-y-2"><label className="text-xs text-gray-300">Local draft · Nothing is sent<textarea
        className="block w-full bg-gray-900 text-white p-2" rows={10} maxLength={12000} value={draft} disabled={draftBusy}
        onChange={(event) => setDraft(event.target.value)} /></label>
        <button type="button" disabled={draftBusy || draft === savedText} className="text-xs text-purple-300 underline" onClick={() => void saveDraft()}>Save protected local draft</button>{' '}
        <button type="button" disabled={draftBusy || draft !== savedText} className="text-xs text-gray-300 underline" onClick={() => setDraftOpen(false)}>Close draft</button>
        {draft !== savedText && <><p className="text-xs text-amber-300">Save changes before closing or leaving this company.</p>
          <button type="button" disabled={draftBusy} className="text-xs text-gray-300 underline" onClick={() => {
            setDraft(null); setSavedText(null); setDraftRevision(0); setDraftOpen(false); setDraftError('')
          }}>Discard unsaved edits and reopen</button></>}</div>}
  </section>
}
