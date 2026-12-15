// @ts-check
import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Eye, EyeOff, FileArchive, Loader2, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react'
import { resolveProductFamily, getProductFamilyLabel } from '../../../shared/productIdentity'
import { approvedStarterRecoverySources, deriveRecoverySteps, recoveryOperationSummary, isDisposableRecoveryDestination, reuseOrMintOperationId } from '../utils/ccReleaseRecovery'

/** The fields rendered from AdminCentral's AdminCompanyRecord rows. */
/** @typedef {{lodge_id: string, lodge_name: string, name?: string|null}} RecoveryCompanyProp */

function safeError(value) {
  return String(value || 'The recovery action could not be completed.')
    .replace(/(passphrase\s*(?:value)?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[hidden]')
}

function formatAt(value) {
  if (!value) return 'Not yet'
  try { return new Date(value).toLocaleString('en-GB') } catch { return 'Unknown' }
}

function StatusPill({ value }) {
  const complete = value === 'verified'
  const failed = value === 'failed' || value === 'discarded'
  return <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${complete ? 'bg-emerald-500/15 text-emerald-300' : failed ? 'bg-red-500/15 text-red-300' : 'bg-amber-500/15 text-amber-300'}`}>{String(value || 'draft').replaceAll('_', ' ')}</span>
}

/** @param {{companies?: RecoveryCompanyProp[], unlocked?: boolean}} props */
export default function StarterRecoveryWorkspace({ companies = [], unlocked = false }) {
  // The main recovery list reads persisted JSON and checks only the operation
  // ID before forwarding rows; the renderer's Array.isArray guard proves only
  // the outer container, not each operation's fields.
  const [operations, setOperations] = useState(/** @type {unknown[]} */ ([]))
  const [operation, setOperation] = useState(null)
  const [preview, setPreview] = useState(null)
  const [selectedLodgeId, setSelectedLodgeId] = useState('')
  const [reason, setReason] = useState('')
  const [ticketRef, setTicketRef] = useState('')
  const [sourcePath, setSourcePath] = useState('')
  const [sourceName, setSourceName] = useState('')
  const [passphrase, setPassphrase] = useState('')
  const [showPassphrase, setShowPassphrase] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  // A failed list read must never present as a clean empty workspace.
  const [listError, setListError] = useState('')
  const [listLoaded, setListLoaded] = useState(false)
  // Discard is a separate reviewed step, never a bare one-click button.
  const [discardReviewOpen, setDiscardReviewOpen] = useState(false)
  const [discardReviewed, setDiscardReviewed] = useState(false)
  // Retained begin operation ID: one stable ID per frozen begin intent.
  const [beginIntent, setBeginIntent] = useState(/** @type {{fingerprint: string, operationId: string}|null} */ (null))

  const refresh = async () => {
    try {
      const result = await window.api?.backup?.recoveryList?.()
      if (result?.success && Array.isArray(result.operations)) {
        setOperations(result.operations); setListError(''); setListLoaded(true)
        return
      }
      setListError(safeError(result?.error || 'Recovery operations could not be listed.'))
    } catch (e) { setListError(safeError(e?.message)) }
  }

  useEffect(() => { refresh().catch(() => {}) }, [])

  const run = async (action, onSuccess) => {
    setBusy(true)
    setNotice('')
    try {
      const result = await action()
      if (!result?.success) throw new Error(result?.error || 'The recovery action was rejected.')
      await onSuccess?.(result)
      await refresh()
    } catch (error) {
      setNotice(safeError(error?.message))
    } finally {
      setBusy(false)
    }
  }

  const approvedSources = approvedStarterRecoverySources(companies, (c) => resolveProductFamily(c.property_type || c.business_type))

  const begin = () => {
    if (!selectedLodgeId) return setNotice('Select the exact customer lodge first.')
    if (!approvedSources.some((c) => c.lodge_id === selectedLodgeId)) return setNotice('That company is not an approved Starter recovery source (LodgingOS/HotelOS, not deleted). Hospitality POS / local Bar companies use the separate local Bar recovery route.')
    if (reason.trim().length < 8) return setNotice('Enter a clear recovery reason of at least 8 characters.')
    if (ticketRef.trim().length < 3) return setNotice('Enter the support ticket reference.')
    const fingerprint = `${selectedLodgeId}|${reason.trim()}|${ticketRef.trim()}`
    const mint = () => (typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : `recovery-${Math.random().toString(16).slice(2)}`)
    const { operationId } = reuseOrMintOperationId(beginIntent, fingerprint, mint)
    setBeginIntent({ fingerprint, operationId })
    return run(
      () => window.api?.backup?.recoveryBegin?.({ operation_id: operationId, lodge_id: selectedLodgeId, reason: reason.trim(), ticket_ref: ticketRef.trim() }),
      (result) => { setOperation(result.operation); setPreview(null); setBeginIntent(null); setDiscardReviewOpen(false); setDiscardReviewed(false); setNotice('Recovery operation created. Choose the customer backup file.') }
    )
  }

  const choosePackage = () => run(
    () => window.api?.backup?.recoveryChoosePackage?.(),
    (result) => {
      if (result.canceled) return
      setSourcePath(result.path || '')
      setSourceName(result.fileName || '')
      setNotice('Backup selected. Enter its passphrase, then validate it.')
    }
  )

  const validatePackage = () => {
    if (!operation?.operation_id) return setNotice('Start a recovery operation first.')
    if (!sourcePath) return setNotice('Choose the customer backup file.')
    if (!passphrase) return setNotice('Enter the backup passphrase.')
    return run(async () => {
      const staged = await window.api?.backup?.recoveryStage?.({ operation_id: operation.operation_id, source_path: sourcePath, passphrase })
      if (!staged?.success) return staged
      const sealed = await window.api?.backup?.recoverySeal?.({ operation_id: operation.operation_id, passphrase })
      if (!sealed?.success) return sealed
      const checked = await window.api?.backup?.recoveryPreview?.(operation.operation_id)
      if (!checked?.success) return checked
      return { success: true, operation: sealed.operation, preview: checked.preview }
    }, (result) => {
      setOperation(result.operation)
      setPreview(result.preview)
      setPassphrase('') // never retained after validation; re-enter only at Execute
      setNotice('File validated locally. No lodge has been restored. Review the counts and disposable target before approval. The passphrase was cleared — enter it again only when executing.')
    })
  }

  const approve = () => run(
    () => window.api?.backup?.recoveryApprove?.({ operation_id: operation?.operation_id, reason: reason.trim(), ticket_ref: ticketRef.trim() }),
    (result) => { setOperation(result.operation); setNotice('Recovery approved. Execute only after confirming the target and counts.') }
  )

  const execute = () => run(
    () => window.api?.backup?.recoveryExecute?.({ operation_id: operation?.operation_id, passphrase }),
    (result) => {
      setOperation(result.operation)
      if (result.operation?.status === 'verified') {
        setNotice('Disposable recovery lodge restored and confirmed by the server.')
        setPassphrase('')
      } else {
        setNotice('The server did not confirm a completed restore. Review the operation details before retrying.')
      }
    }
  )

  const verify = async () => {
    setBusy(true); setNotice('')
    try {
      const result = await window.api?.backup?.recoveryVerify?.(operation?.operation_id)
      const failedChecks = result?.server_checks ? Object.entries(result.server_checks).filter(([, ok]) => ok !== true).map(([name]) => name) : []
      if (result?.success === true) setNotice('Server confirmed the disposable recovery lodge and its checks.')
      else setNotice(`Server did NOT confirm the disposable recovery checks${failedChecks.length ? ` (failed: ${failedChecks.join(', ')})` : ''}. No completion is claimed — refresh the operation status before retrying.`)
      if (result?.operation_id) {
        const fresh = await window.api?.backup?.recoveryGet?.(operation.operation_id)
        if (fresh?.success && fresh.operation) setOperation(fresh.operation)
      }
    } catch (error) { setNotice(safeError(error?.message)) }
    finally { setBusy(false); refresh() }
  }

  const discard = () => {
    if (!discardReviewed) return setNotice('Review the source and disposable destination below before discarding.')
    if (operation?.recovery_lodge_id && operation.lodge_id && operation.recovery_lodge_id === operation.lodge_id) {
      return setNotice('Refusing to discard: this operation\'s destination equals its live source lodge. Escalate with the operation ID instead.')
    }
    return run(
      () => window.api?.backup?.recoveryDiscard?.(operation?.operation_id),
      (result) => { setOperation(result.operation); setPreview(null); setPassphrase(''); setDiscardReviewOpen(false); setDiscardReviewed(false); setNotice('Recovery operation discarded. Only this operation\'s local staged copy/workspace was removed; live lodge data was not changed.') }
    )
  }

  const recheckStatus = () => run(
    () => window.api?.backup?.recoveryGet?.(operation?.operation_id),
    (result) => { setOperation(result.operation); setNotice(`Authoritative status re-checked: ${String(result.operation?.status || 'unknown').replaceAll('_', ' ')}.`) }
  )

  const selectExisting = async (item) => {
    // Resume from authoritative status, not the (possibly stale) list snapshot.
    let authoritative = item
    let snapshotWarning = ''
    try {
      const fresh = await window.api?.backup?.recoveryGet?.(item.operation_id)
      if (fresh?.success && fresh.operation) authoritative = fresh.operation
      else snapshotWarning = 'Could not load the authoritative status for this operation; showing the list snapshot. Re-check status before acting.'
    } catch { snapshotWarning = 'Could not load the authoritative status for this operation; showing the list snapshot. Re-check status before acting.' }
    setOperation(authoritative)
    setSelectedLodgeId(authoritative.lodge_id || '')
    setReason(authoritative.reason || '')
    setTicketRef(authoritative.ticket_ref || '')
    setSourcePath('')
    setSourceName('')
    setPassphrase('')
    setPreview(null)
    setDiscardReviewOpen(false)
    setDiscardReviewed(false)
    setNotice(snapshotWarning)
    if (['sealed', 'preview_ready', 'approved'].includes(authoritative.status)) {
      const result = await window.api?.backup?.recoveryPreview?.(authoritative.operation_id)
      if (result?.success) setPreview(result.preview)
    }
  }

  const counts = Object.entries(preview?.table_counts || operation?.table_counts || {})
  const canMutate = unlocked && !busy
  const summary = recoveryOperationSummary(operation, preview)
  const steps = deriveRecoverySteps(operation, { hasPreview: !!preview })
  const stepById = (id) => steps.find((s) => s.id === id)
  const manifestMismatch = summary.sourceManifestLodgeId && summary.sourceLodgeId && summary.sourceManifestLodgeId !== summary.sourceLodgeId

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-purple-500/30 bg-purple-500/10 p-5">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-purple-300">Support recovery</p>
        <h2 className="mt-2 text-xl font-bold text-white">Restore into a disposable recovery lodge</h2>
        <p className="mt-2 max-w-3xl text-sm text-gray-300">This workflow never overwrites the customer’s live lodge. A result is complete only after the server confirms the quarantined recovery lodge and verification checks pass.</p>
      </div>
      <div className="rounded-xl border border-gray-700 bg-gray-900/60 p-4 text-sm text-gray-300">
        <p><strong className="text-white">Separate from local Bar recovery.</strong> Bar operators use the Bar application&apos;s local route — Manage → System Health → Local Recovery (Database Recovery at local sign-in) — and its runbook. This Command Central workspace has no Bar restore button: it only restores Starter backups into a disposable recovery lodge, never a live lodge or Bar.</p>
      </div>

      {!unlocked && <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200"><ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" /><p>Select <strong>Unlock changes</strong> in the Command Central header before beginning, staging, approving, executing, or discarding recovery work.</p></div>}
      {notice && <div className="rounded-xl border border-gray-700 bg-gray-900 px-4 py-3 text-sm text-gray-200" role="status">{notice}</div>}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <section className="space-y-4 rounded-xl border border-gray-800 bg-gray-900/60 p-5">
          <div className="flex items-center justify-between gap-3"><h3 className="font-bold text-white">Current operation</h3>{operation && <StatusPill value={operation.status} />}</div>

          {!operation && <>
            <label className="block text-xs font-semibold uppercase tracking-wide text-gray-400">Source customer lodge (Starter package)<select value={selectedLodgeId} onChange={(event) => setSelectedLodgeId(event.target.value)} className="mt-2 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2.5 text-sm font-normal normal-case text-white"><option value="">Select the exact source lodge</option>{approvedSources.map((company) => <option key={company.lodge_id} value={company.lodge_id}>{company.name || company.lodge_name || company.lodge_id} · {getProductFamilyLabel(resolveProductFamily(company.property_type || company.business_type))} (approved source)</option>)}</select></label>
            {approvedSources.length === 0 && <p className="text-xs text-amber-300">No approved Starter source companies are loaded. Only LodgingOS/HotelOS companies that are not deleted can be recovery sources here; Hospitality POS / local Bar companies use the separate local Bar recovery route.</p>}
            <p className="text-xs text-gray-500">The destination is always a new disposable recovery lodge — the source lodge above is never overwritten.</p>
            <label className="block text-xs font-semibold uppercase tracking-wide text-gray-400">Support ticket<input value={ticketRef} onChange={(event) => setTicketRef(event.target.value)} className="mt-2 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2.5 text-sm font-normal normal-case text-white" placeholder="Example: SUP-1042" /></label>
            <label className="block text-xs font-semibold uppercase tracking-wide text-gray-400">Reason<textarea value={reason} onChange={(event) => setReason(event.target.value)} className="mt-2 min-h-20 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2.5 text-sm font-normal normal-case text-white" placeholder="Why is this recovery required?" /></label>
            <button type="button" onClick={begin} disabled={!canMutate} className="inline-flex items-center gap-2 rounded-lg bg-purple-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40">{busy && <Loader2 className="h-4 w-4 animate-spin" />}Start recovery</button>
          </>}

          {operation && <>
            <div className="grid gap-3 text-sm sm:grid-cols-2">
              <div className="rounded-lg bg-gray-950 p-3"><p className="text-xs text-gray-500">Operation</p><p className="mt-1 break-all font-mono text-gray-200">{summary.operationId}</p></div>
              <div className="rounded-lg bg-gray-950 p-3"><p className="text-xs text-gray-500">Source lodge (live — never overwritten)</p><p className="mt-1 break-all font-mono text-gray-200">{summary.sourceLodgeId}</p>{manifestMismatch && <p className="mt-1 text-xs text-red-300">Package manifest lodge {summary.sourceManifestLodgeId} does not match this source — sealing will fail closed.</p>}</div>
              <div className="rounded-lg bg-gray-950 p-3"><p className="text-xs text-gray-500">Destination (disposable recovery lodge)</p><p className="mt-1 break-all font-mono text-gray-200">{summary.destinationLabel}</p></div>
              <div className="rounded-lg bg-gray-950 p-3"><p className="text-xs text-gray-500">Case / ticket</p><p className="mt-1 text-gray-200">{summary.caseRef || 'Not recorded'}</p></div>
              <div className="rounded-lg bg-gray-950 p-3"><p className="text-xs text-gray-500">Operator</p><p className="mt-1 text-gray-200">{summary.operator || 'Not recorded on this operation'}</p></div>
              <div className="rounded-lg bg-gray-950 p-3"><p className="text-xs text-gray-500">Reason</p><p className="mt-1 text-gray-200">{summary.reason || 'Not recorded'}</p></div>
              <div className="rounded-lg bg-gray-950 p-3"><p className="text-xs text-gray-500">Backup captured</p><p className="mt-1 text-gray-200">{summary.capturedAt ? formatAt(summary.capturedAt) : 'Not recorded yet'}</p></div>
              <div className="rounded-lg bg-gray-950 p-3"><p className="text-xs text-gray-500">Operation expires</p><p className="mt-1 text-gray-200">{summary.expiresAt ? formatAt(summary.expiresAt) : 'Not recorded'} {summary.expired && <span className="text-red-300 font-semibold">— expired; begin a new operation</span>}</p></div>
              {summary.packageSha256 && <div className="rounded-lg bg-gray-950 p-3 sm:col-span-2"><p className="text-xs text-gray-500">Package fingerprint (SHA-256)</p><p className="mt-1 break-all font-mono text-xs text-gray-300">{summary.packageSha256}</p></div>}
            </div>
            {summary.consistencyWarning && <p className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{summary.consistencyWarning}</p>}
            <ol className="space-y-1.5" aria-label="Recovery steps">
              {steps.filter((s) => s.id !== 'begin').map((step) => (
                <li key={step.id} className="flex items-start justify-between gap-3 rounded-lg bg-gray-950 px-3 py-2 text-xs">
                  <span className={step.phase === 'current' ? 'font-semibold text-white' : step.phase === 'done' ? 'text-emerald-300' : 'text-gray-400'}>{step.label} <span className="text-gray-500">· {step.phase}</span></span>
                  <span className="text-right text-gray-500">{step.allowed ? '' : step.reason}</span>
                </li>
              ))}
            </ol>
            <div><button type="button" onClick={recheckStatus} disabled={!canMutate} className="text-xs font-semibold text-purple-300 underline underline-offset-4 disabled:opacity-40">Re-check authoritative status</button></div>

            {['draft', 'staging', 'failed'].includes(operation.status) && <div className="space-y-3 rounded-xl border border-gray-700 bg-gray-950 p-4">
              <button type="button" onClick={choosePackage} disabled={!canMutate} className="inline-flex items-center gap-2 rounded-lg border border-purple-500/40 bg-purple-500/10 px-3 py-2 text-sm font-semibold text-purple-200 disabled:opacity-40"><FileArchive className="h-4 w-4" />Choose .tbbackup file</button>
              {sourceName && <p className="text-sm text-gray-300">Selected: <strong>{sourceName}</strong></p>}
              <label className="block text-xs font-semibold uppercase tracking-wide text-gray-400">Backup passphrase<div className="mt-2 flex overflow-hidden rounded-lg border border-gray-700 bg-gray-900"><input type={showPassphrase ? 'text' : 'password'} value={passphrase} onChange={(event) => setPassphrase(event.target.value)} autoComplete="new-password" className="min-w-0 flex-1 bg-transparent px-3 py-2.5 text-sm font-normal normal-case text-white outline-none" /><button type="button" onClick={() => setShowPassphrase((value) => !value)} className="border-l border-gray-700 px-3 text-gray-300" aria-label={showPassphrase ? 'Hide passphrase' : 'Show passphrase'}>{showPassphrase ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button></div></label>
              <button type="button" onClick={validatePackage} disabled={!canMutate || !sourcePath || !passphrase} className="rounded-lg bg-purple-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40">Validate file locally</button>
            </div>}

            {preview && <div className="rounded-xl border border-gray-700 bg-gray-950 p-4"><div className="flex items-start gap-3"><CheckCircle2 className="mt-0.5 h-5 w-5 text-emerald-400" /><div><h4 className="font-semibold text-white">Local validation passed — not restored</h4><p className="mt-1 text-sm text-gray-400">The file is valid on this computer. It has not restored any lodge yet. Approval sends a metadata-bound request for a new quarantined disposable lodge; the live customer lodge will not be overwritten.</p></div></div><div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{counts.map(([name, count]) => <div key={name} className="flex justify-between rounded-lg bg-gray-900 px-3 py-2 text-sm"><span className="text-gray-400">{name.replaceAll('_', ' ')}</span><strong className="text-white">{Number(count || 0).toLocaleString()}</strong></div>)}</div>{preview.snapshot_coherence?.snapshot_coherent !== true && <p className="mt-3 flex items-start gap-2 text-xs text-amber-300"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />The source export was not captured in one database transaction. Review its warnings before approval.</p>}</div>}

            {['sealed', 'preview_ready'].includes(operation.status) && <button type="button" onClick={approve} disabled={!canMutate || !preview} className="rounded-lg bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40">Approve server restore</button>}
            {operation.status === 'approved' && <>
              <label className="block text-xs font-semibold uppercase tracking-wide text-gray-400">Backup passphrase (re-enter; cleared after use)<div className="mt-2 flex overflow-hidden rounded-lg border border-gray-700 bg-gray-900"><input type={showPassphrase ? 'text' : 'password'} value={passphrase} onChange={(event) => setPassphrase(event.target.value)} autoComplete="new-password" className="min-w-0 flex-1 bg-transparent px-3 py-2.5 text-sm font-normal normal-case text-white outline-none" /><button type="button" onClick={() => setShowPassphrase((value) => !value)} className="border-l border-gray-700 px-3 text-gray-300" aria-label={showPassphrase ? 'Hide passphrase' : 'Show passphrase'}>{showPassphrase ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button></div></label>
              {!summary.disposable && <p className="flex items-start gap-2 text-xs text-red-300"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />Execution is blocked: this operation does not prove a disposable destination separate from the live source lodge.</p>}
              <button type="button" onClick={execute} disabled={!canMutate || !passphrase || !summary.disposable || !isDisposableRecoveryDestination(operation)} className="rounded-lg bg-red-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40">Execute into disposable recovery lodge</button>
            </>}
            {stepById('verify')?.allowed && <button type="button" onClick={verify} disabled={!canMutate} className="rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40">{operation.status === 'verified' ? 'Run server verification again' : 'Verify disposable recovery'}</button>}
            {stepById('discard')?.allowed && !discardReviewOpen && <button type="button" onClick={() => { setDiscardReviewOpen(true); setDiscardReviewed(false) }} disabled={!canMutate} className="inline-flex items-center gap-2 rounded-lg border border-red-500/40 px-3 py-2 text-sm font-semibold text-red-300 disabled:opacity-40"><Trash2 className="h-4 w-4" />Discard operation…</button>}
            {stepById('discard')?.allowed && discardReviewOpen && <div className="space-y-3 rounded-xl border border-red-500/30 bg-red-500/5 p-4">
              <h4 className="font-semibold text-white">Review before discarding</h4>
              <p className="text-sm text-gray-300">Source lodge <span className="font-mono">{summary.sourceLodgeId}</span> is never touched. Destination: <span className="font-mono">{summary.destinationLabel}</span>. Discarding removes only this operation&apos;s local staged copy and workspace; it does not delete any server-side disposable recovery lodge already created.</p>
              <label className="flex items-start gap-2 text-sm text-gray-200"><input type="checkbox" checked={discardReviewed} onChange={(event) => setDiscardReviewed(event.target.checked)} className="mt-1" />I reviewed the source and disposable destination above and confirm this operation alone should be discarded.</label>
              <div className="flex gap-2">
                <button type="button" onClick={discard} disabled={!canMutate || !discardReviewed} className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-40"><Trash2 className="h-4 w-4" />Confirm discard</button>
                <button type="button" onClick={() => { setDiscardReviewOpen(false); setDiscardReviewed(false) }} className="rounded-lg border border-gray-700 px-3 py-2 text-sm text-gray-300">Keep operation</button>
              </div>
            </div>}
          </>}
        </section>

        <aside className="rounded-xl border border-gray-800 bg-gray-900/60 p-4">
          <div className="flex items-center justify-between"><h3 className="font-bold text-white">Recent operations</h3><button type="button" onClick={() => refresh()} disabled={busy} className="rounded-lg p-2 text-gray-400 hover:bg-gray-800 hover:text-white" aria-label="Refresh recovery operations"><RefreshCw className="h-4 w-4" /></button></div>
          <div className="mt-3 space-y-2">
            {listError && <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-200"><p>Recovery operations could not be loaded: {listError}</p><button type="button" onClick={() => refresh()} disabled={busy} className="mt-2 inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40"><RefreshCw className="h-3.5 w-3.5" />Retry</button>{operations.length > 0 && <p className="mt-2 text-xs">Showing the last loaded operations below — re-check authoritative status before acting.</p>}</div>}
            {!listLoaded && !listError && <p className="text-sm text-gray-500">Loading recovery operations…</p>}
            {listLoaded && !listError && operations.length === 0 && <p className="text-sm text-gray-500">No recovery operations yet.</p>}
            {operations.map((item) => <button key={item.operation_id} type="button" onClick={() => selectExisting(item)} className="w-full rounded-lg border border-gray-800 bg-gray-950 p-3 text-left hover:border-purple-500/50"><div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-semibold text-gray-200">{item.ticket_ref || item.operation_id}</span><StatusPill value={item.status} /></div><p className="mt-2 truncate font-mono text-xs text-gray-500">{item.lodge_id}</p><p className="mt-1 text-xs text-gray-600">{formatAt(item.created_at)}</p></button>)}
          </div>
          {operation && <button type="button" onClick={() => { setOperation(null); setPreview(null); setPassphrase(''); setSourcePath(''); setSourceName(''); setNotice(''); setDiscardReviewOpen(false); setDiscardReviewed(false); setBeginIntent(null) }} className="mt-4 text-xs font-semibold text-purple-300 underline underline-offset-4">Start another operation</button>}
        </aside>
      </div>
    </div>
  )
}
