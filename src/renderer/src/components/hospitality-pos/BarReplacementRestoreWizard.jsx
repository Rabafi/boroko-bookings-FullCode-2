import { useCallback, useEffect, useState } from 'react'
import BarRecoveryHelp from './BarRecoveryHelp'
import { recoveryDeviceTimezone, resolveRecoveryLocalTime } from './bar-local/recoveryLocalTime.js'

const barApi = () => window.api?.barLocal
const messageOf = (error) => error instanceof Error ? error.message : 'The recovery step could not be confirmed. Refresh its status before retrying.'
const isRecord = (value) => value && typeof value === 'object' && !Array.isArray(value)
const stateLabel = (value) => String(value?.state || value?.phase || 'not started').replaceAll('_', ' ')
const asRecord = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {}
const operationIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const recoveryTarget = (value) => {
  const result = resolveRecoveryLocalTime(value, recoveryDeviceTimezone())
  if (!result.ok) throw new Error(result.error)
  return result.iso
}

function CandidateEvidence({ status, candidate, onChooseOperation, onCreateTillChallenge, canCreateTillChallenge }) {
  const reconciliation = asRecord(status?.reconciliation)
  const databaseOperations = asRecord(reconciliation.database_operation_rows)
  const executionRows = Array.isArray(databaseOperations.unresolved_execution_rows)
    ? databaseOperations.unresolved_execution_rows.filter(row => operationIdPattern.test(String(asRecord(row).operation_id || '')))
    : []
  const devicesReport = asRecord(reconciliation.known_devices)
  const devices = Array.isArray(devicesReport.devices) ? devicesReport.devices.filter(row => operationIdPattern.test(String(asRecord(row).device_id || ''))) : []
  const journalReport = asRecord(reconciliation.signed_journal_imports)
  const imports = Array.isArray(journalReport.imports) ? journalReport.imports.filter(row => operationIdPattern.test(String(asRecord(row).device_id || ''))) : []
  const unresolvedImported = imports.flatMap(entry => {
    const record = asRecord(entry)
    const operations = Array.isArray(record.operations) ? record.operations : []
    return operations.filter(operation => {
      const item = asRecord(operation)
      return item.state !== 'exact_candidate_ledger_match' && operationIdPattern.test(String(item.operation_id || ''))
    }).map(operation => ({ ...asRecord(operation), device_id: record.device_id }))
  })
  const assetEvidence = asRecord(candidate?.external_asset_evidence)
  const retained = asRecord(assetEvidence.retained_cloud_recovery)
  const retainedObjects = Array.isArray(retained.objects) ? retained.objects.filter(item => {
    const object = asRecord(item)
    return typeof object.object_id === 'string' && Number.isSafeInteger(object.bytes) && object.bytes >= 0
  }) : []
  const blockers = Array.isArray(status?.blockers) ? status.blockers.filter(item => typeof item === 'string' && item.length > 0) : []

  return <section className="mt-3 grid gap-3 rounded-lg border border-[#ead5c8] bg-white p-3" aria-label="Authenticated replacement candidate evidence">
    <div><h3 className="font-semibold text-slate-900">Candidate identity and safety evidence</h3>
      <dl className="mt-2 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
        <div><dt className="font-semibold">Business</dt><dd className="break-all">{String(candidate?.business_id || 'Not confirmed')}</dd></div>
        <div><dt className="font-semibold">Authority</dt><dd className="break-all">{String(candidate?.authority_id || 'Not confirmed')} · epoch {Number.isSafeInteger(candidate?.authority_epoch) ? candidate.authority_epoch : 'unknown'}</dd></div>
        <div><dt className="font-semibold">Candidate state</dt><dd>{String(candidate?.state || 'unknown').replaceAll('_', ' ')}</dd></div>
        <div><dt className="font-semibold">Old host/storage fence</dt><dd>{String(status?.external_old_host_fence || 'not verified').replaceAll('_', ' ')}</dd></div>
        <div><dt className="font-semibold">Candidate routes</dt><dd>{String(status?.operational_routes || 'unknown').replaceAll('_', ' ')}</dd></div>
        <div><dt className="font-semibold">Candidate writes</dt><dd>{status?.candidate_writable === true ? 'Enabled only for fenced reconciliation' : 'Not enabled'}</dd></div>
        <div><dt className="font-semibold">Promotion</dt><dd>{status?.promotion_ready === true ? 'Service reports ready' : 'Not ready'}</dd></div>
      </dl>
    </div>

    <div className="grid gap-2 sm:grid-cols-3">
      <p className="rounded border border-slate-200 bg-slate-50 p-2"><strong>External files:</strong> {String(candidate?.external_assets || 'unknown').replaceAll('_', ' ')}</p>
      <p className="rounded border border-slate-200 bg-slate-50 p-2"><strong>Till journals:</strong> {String(candidate?.device_journals || 'unknown').replaceAll('_', ' ')}</p>
      <p className="rounded border border-slate-200 bg-slate-50 p-2"><strong>Pending operations:</strong> {String(candidate?.pending_operations || 'unknown').replaceAll('_', ' ')}</p>
    </div>

    {retained.package_id && <div className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
      <strong>Cloud asset group retained, not restored</strong>
      <p className="mt-1">Package {String(retained.package_id)} · recoverable at {String(retained.recoverable_at || 'time not confirmed')} · acknowledgement {String(retained.acknowledgement_id || 'not confirmed')}.</p>
      <p className="mt-1">The encrypted files are present in the recovery set, but have not been decrypted, mapped or attached to this candidate. External-file completeness remains unknown.</p>
      {retainedObjects.length > 0 && <ul className="mt-2 list-disc pl-5">{retainedObjects.map(object => <li key={String(object.object_id)}>{String(object.object_id)} · {object.bytes} bytes</li>)}</ul>}
    </div>}

    {devicesReport.status_checked === true && <details className="rounded border border-slate-200 p-2">
      <summary className="cursor-pointer font-semibold">Registered devices ({String(devicesReport.devices?.length ?? 'not returned')}{devicesReport.truncated === true ? ' shown; list truncated' : ''})</summary>
      <p className="mt-1 text-xs text-slate-600">A device row does not prove that the till is online or its latest journal watermark has been reconciled.</p>
      {devices.length > 0 ? <ul className="mt-2 grid gap-2">{devices.slice(0, 100).map(device => <li key={device.device_id} className="flex flex-wrap items-center justify-between gap-2 break-all text-xs"><span>{device.device_id} · outlet {String(device.outlet_id || 'unknown')} · {String(device.status || 'status unknown')} · journal {String(device.journal_status || 'not verified').replaceAll('_', ' ')}</span><button type="button" disabled={!canCreateTillChallenge} onClick={() => onCreateTillChallenge?.(device.device_id)} className="rounded border border-[#bd755c] px-2 py-1 font-semibold text-[#87351f] disabled:opacity-50">Save one-use freshness challenge</button></li>)}</ul> : <p className="mt-2 text-xs">No registered-device rows were returned in this verified report.</p>}
    </details>}

    {databaseOperations.status_checked === true && <details className="rounded border border-slate-200 p-2">
      <summary className="cursor-pointer font-semibold">Unresolved operations in restored ledger ({String(databaseOperations.unresolved_execution_count ?? 'count unavailable')}{databaseOperations.truncated === true ? '; list truncated' : ''})</summary>
      <p className="mt-1 text-xs text-slate-600">This covers only saved operations already in the restored database; it cannot prove that every offline till package was included.</p>
      {executionRows.length > 0 ? <ul className="mt-2 grid gap-1">{executionRows.slice(0, 100).map(row => <li key={row.operation_id} className="flex flex-wrap items-center gap-2 text-xs"><button type="button" className="break-all text-left font-mono text-[#87351f] underline" onClick={() => onChooseOperation(String(row.operation_id))}>{String(row.operation_id)}</button><span>{String(row.command || 'operation')} · device {String(row.device_id || 'unknown')}</span></li>)}</ul> : <p className="mt-2 text-xs">No unresolved execution rows were returned from this restored-ledger query. Till-journal completeness remains a separate check.</p>}
    </details>}

    {journalReport.status_checked === true && <details className="rounded border border-slate-200 p-2">
      <summary className="cursor-pointer font-semibold">Signed till journal packages ({imports.length})</summary>
      <p className="mt-1 text-xs text-slate-600">Owner authorization and a signed watermark prove the included rows only. They do not prove that an offline till omitted no later frames.</p>
      {imports.length > 0 ? <ul className="mt-2 grid gap-2">{imports.slice(0, 100).map(entry => {
        const sequence = asRecord(entry.sequence)
        const packageOperations = Array.isArray(entry.operations) ? entry.operations : []
        return <li key={`${entry.device_id}:${entry.outlet_id}:${sequence.last}`} className="rounded bg-slate-50 p-2 text-xs">
          <strong className="break-all">Device {String(entry.device_id)}</strong><span className="block">Outlet {String(entry.outlet_id)} · sequence {String(sequence.first ?? '?')}–{String(sequence.last ?? '?')} ({String(sequence.row_count ?? '?')} rows)</span>
          <span className="block">Owner authorization: {entry.owner_authorization ? 'present in authenticated package evidence' : 'not confirmed'} · exact row outcomes: {String(entry.ledger_reconciliation || 'unknown').replaceAll('_', ' ')}</span>
          {packageOperations.filter(operation => asRecord(operation).state !== 'exact_candidate_ledger_match' && operationIdPattern.test(String(asRecord(operation).operation_id || ''))).slice(0, 100).map(operation => <button key={operation.operation_id} type="button" className="mt-1 mr-2 break-all font-mono text-[#87351f] underline" onClick={() => onChooseOperation(String(operation.operation_id))}>Resolve {String(operation.operation_id)} · {String(operation.state || 'unknown').replaceAll('_', ' ')}</button>)}
        </li>
      })}</ul> : <p className="mt-2 text-xs">No authenticated signed-journal import evidence is listed.</p>}
    </details>}

    {blockers.length > 0 && <div className="rounded border border-red-200 bg-red-50 p-2 text-sm text-red-900"><strong>Promotion blockers from the service</strong><ul className="mt-1 list-disc pl-5">{blockers.map((blocker, index) => <li key={`${blocker}:${index}`}>{blocker.replaceAll('_', ' ')}</li>)}</ul></div>}
  </section>
}

/**
 * Guided entry point for a blank replacement computer. It calls only the
 * authenticated recovery and isolated replacement setup APIs; the service
 * remains responsible for scope, signature, fencing and promotion checks.
 */
export default function BarReplacementRestoreWizard({ onClose }) {
  const deviceTimezone = recoveryDeviceTimezone()
  const [step, setStep] = useState('choose')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [setup, setSetup] = useState(null)
  const [preflight, setPreflight] = useState(null)
  const [prepared, setPrepared] = useState(null)
  const [restoreStatus, setRestoreStatus] = useState(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [bars, setBars] = useState([])
  const [selectedBar, setSelectedBar] = useState(null)
  const [points, setPoints] = useState([])
  const [selectedPoint, setSelectedPoint] = useState(null)
  const [targetLocal, setTargetLocal] = useState('')
  const [keyPassphrase, setKeyPassphrase] = useState('')
  const [keySource, setKeySource] = useState('owner_bundle')
  const [recoveryPassphrase, setRecoveryPassphrase] = useState('')
  const [recoveryKey, setRecoveryKey] = useState('')
  const [operationId, setOperationId] = useState('')
  const [actorPin, setActorPin] = useState('')
  const [ownerEmail, setOwnerEmail] = useState('')
  const [ownerPassword, setOwnerPassword] = useState('')
  const [candidateId, setCandidateId] = useState('')
  const [fenceConfirmed, setFenceConfirmed] = useState(false)

  const run = useCallback(async (name, action) => {
    setBusy(name)
    setError('')
    setNotice('')
    try { return await action() }
    catch (cause) { setError(messageOf(cause)); return null }
    finally { setBusy('') }
  }, [])

  const refreshSetup = useCallback(async () => {
    const api = barApi()
    if (!api?.serverSetupStatus) return null
    const current = await api.serverSetupStatus()
    setSetup(isRecord(current) ? current : null)
    if (current?.replacement_escrow_session) setKeySource(current.replacement_escrow_session === 'available' ? 'vendor_escrow' : 'owner_bundle')
    if (current?.workflow === 'replacement_restore') setStep('local')
    return current
  }, [])

  const refreshRecovery = useCallback(async () => {
    const api = barApi()
    if (!api?.serverSetupReplacementImportStatus) return null
    const current = await api.serverSetupReplacementImportStatus()
    setRestoreStatus(isRecord(current) ? current : null)
    const id = current?.candidate?.candidate_id || current?.candidate_id
    if (typeof id === 'string' && id) setCandidateId(id)
    return current
  }, [])

  useEffect(() => {
    let active = true
    Promise.all([
      barApi()?.serverSetupStatus?.(),
      barApi()?.cloudRecoveryPreparedReplacementStatus?.()
    ]).then(async ([currentSetup, currentPrepared]) => {
      if (!active) return
      if (isRecord(currentSetup)) {
        setSetup(currentSetup)
        if (currentSetup.replacement_escrow_session) setKeySource(currentSetup.replacement_escrow_session === 'available' ? 'vendor_escrow' : 'owner_bundle')
        if (currentSetup.workflow === 'replacement_restore') setStep('local')
      }
      if (isRecord(currentPrepared) && currentPrepared.prepared === true) setPrepared(currentPrepared)
      if (currentSetup?.workflow === 'replacement_restore' && currentSetup.replacement_import_started) {
        const currentImport = await barApi()?.serverSetupReplacementImportStatus?.()
        if (active && isRecord(currentImport)) {
          setRestoreStatus(currentImport)
          const id = currentImport?.candidate?.candidate_id || currentImport?.candidate_id
          if (typeof id === 'string' && id) setCandidateId(id)
        }
      }
    }).catch((cause) => { if (active) setError(messageOf(cause)) })
    return () => { active = false }
  }, [])

  const beginReplacementSetup = async () => run('preflight', async () => {
    const api = barApi()
    const current = await api.serverSetupStatus()
    if (current?.workflow === 'replacement_restore') {
      setSetup(current)
      setStep('local')
      return current
    }
    if (current?.available === true) throw new Error('A different local Bar setup is already saved on this computer. Preserve it and use its existing recovery workflow.')
    const checked = await api.serverSetupPreflight()
    setPreflight(checked)
    if (checked?.ready !== true) {
      const blockers = Array.isArray(checked?.blockers) ? checked.blockers.map(item => item?.message).filter(Boolean) : []
      throw new Error(blockers.join(' ') || 'This computer is not ready for an isolated Bar replacement setup. No business was created.')
    }
    const started = await api.serverSetupBegin({ workflow: 'replacement_restore' })
    setSetup(isRecord(started) ? started : await api.serverSetupStatus())
    setStep('local')
    setNotice('The saved replacement installer has started or is waiting for Windows approval. No recovery import or Bar activation has started.')
    return started
  })

  const signIn = async (event) => {
    event.preventDefault()
    await run('sign-in', async () => {
      const api = barApi()
      const result = await api.cloudRecoverySignIn({ email: email.trim(), password })
      setPassword('')
      if (result?.signed_in !== true) throw new Error('The recovery account did not confirm sign-in.')
      const owned = await api.cloudRecoveryListOwnedBars()
      if (!Array.isArray(owned)) throw new Error('The authenticated recovery service did not return a verified Bar list.')
      setBars(owned)
      setStep('bars')
      if (owned.length === 0) setNotice('This verified account has no linked Bar recovery scopes. Email similarity does not grant access.')
    }).finally(() => setPassword(''))
  }

  const selectBar = async (bar) => run('bars', async () => {
    const list = await barApi().cloudRecoveryListRestorePoints({
      business_id: bar.business_id,
      authority_id: bar.authority_id,
      authority_epoch: bar.authority_epoch
    })
    if (!Array.isArray(list)) throw new Error('The recovery service did not confirm a restore-point list for this Bar.')
    setSelectedBar(bar)
    setPoints(list)
    setSelectedPoint(null)
    setTargetLocal('')
    setStep('points')
    if (list.length === 0) setNotice('No verified restore point is available for this Bar. Keep the off-computer recovery kit and key.')
  })

  const prepareCloudPoint = async (event) => {
    event.preventDefault()
    await run('prepare-cloud', async () => {
      if (!selectedBar || !selectedPoint) throw new Error('Select one authenticated Bar and one signed restore point first.')
      if (!targetLocal) throw new Error('Choose the restore time. No default recovery time is selected.')
      const targetDate = new Date(recoveryTarget(targetLocal))
      const pointDate = new Date(selectedPoint.recoverable_at)
      if (!Number.isFinite(pointDate.getTime()) || targetDate.getTime() > pointDate.getTime()) {
        throw new Error('Choose a restore time at or before the signed point’s last recoverable time.')
      }
      if (!keyPassphrase && keySource !== 'vendor_escrow') throw new Error('Enter the passphrase for the separately held recovery-key file.')
      const result = await barApi().cloudRecoveryPrepareReplacement({
        business_id: selectedBar.business_id,
        authority_id: selectedBar.authority_id,
        authority_epoch: selectedBar.authority_epoch,
        package_id: selectedPoint.package_id,
        target_time: targetDate.toISOString(),
        key_passphrase: keySource === 'vendor_escrow' ? '' : keyPassphrase
      })
      setKeyPassphrase('')
      if (result?.prepared !== true) throw new Error('The signed recovery package was not confirmed as prepared.')
      setPrepared(result)
      setNotice('The signed package and separate key were verified. The package is prepared locally; no service was installed and no Bar was activated.')
      setStep('local')
    }).finally(() => setKeyPassphrase(''))
  }

  const installService = async () => run('install', async () => {
    let current = setup?.workflow === 'replacement_restore' ? setup : await beginReplacementSetup()
    if (!current || current === null) return
    if (current.phase === 'prepared' || current.phase === 'failed') {
      const resumed = await barApi().serverSetupResume({})
      if (isRecord(resumed)) setSetup(resumed)
    }
    const status = await barApi().serverSetupStatus()
    setSetup(status)
    setNotice(status?.phase === 'installed'
      ? 'The isolated service reports installed. Select a recovery kit and start its exact import.'
      : `Service setup status: ${stateLabel(status)}. Check status before retrying an uncertain installer result.`)
  })

  const selectRecoveryKit = async () => run('select-kit', async () => {
    const result = await barApi().serverSetupChooseRecoveryKit()
    if (result?.cancelled || result?.canceled) return
    if (result?.selected !== true) throw new Error('The local service did not confirm a recovery kit selection.')
    setPrepared(result.source === 'verified_cloud' ? result : null)
    setTargetLocal('')
    setKeySource(result.key_source === 'vendor_escrow' ? 'vendor_escrow' : 'owner_bundle')
    setNotice(`Recovery source selected${result.source === 'verified_cloud' ? ` · signed point ${result.recoverable_at}` : ''}. No import has started.`)
    setSetup(await barApi().serverSetupStatus())
  })

  const startImport = async (event) => {
    event.preventDefault()
    await run('import', async () => {
      if (!setup?.replacement_recovery_kit_selected) throw new Error('Select the off-computer recovery kit or prepared cloud point first.')
      if (!targetLocal && !prepared?.target_time) throw new Error('Choose an explicit restore time with the local time zone.')
      const target = prepared?.target_time || recoveryTarget(targetLocal)
      const result = await barApi().serverSetupStartReplacementImport({ passphrase: recoveryPassphrase, target_time: target })
      setRecoveryPassphrase('')
      if (result?.started !== true || typeof result.request_id !== 'string') throw new Error('The service did not confirm the saved recovery request. Check status before retrying.')
      setNotice(`Recovery request ${result.request_id} is saved. The candidate remains isolated and cannot trade.`)
      await refreshRecovery()
    }).finally(() => setRecoveryPassphrase(''))
  }

  const importJournal = async () => run('journal', async () => {
    if (setup?.replacement_escrow_session === 'unavailable') throw new Error('Preserve the saved candidate and contact support to continue recovery.')
    const result = await barApi().serverSetupImportReplacementJournal({ recovery_key: recoveryKey.trim() })
    setRecoveryKey('')
    if (result?.canceled || result?.cancelled) return
    if (result?.imported !== true || result?.promotion_ready !== false) throw new Error('The service did not confirm a non-writable staged till journal.')
    setNotice('Till journal evidence was staged for this candidate. Refresh recovery status and resolve each exact saved operation before promotion.')
    await refreshRecovery()
  }).finally(() => setRecoveryKey(''))

  const replayOperation = async (event) => {
    event.preventDefault()
    await run('replay', async () => {
      if (setup?.replacement_escrow_session === 'unavailable') throw new Error('Preserve the saved candidate and contact support to continue recovery.')
      const request = {
        operation_id: operationId.trim(),
        recovery_key: recoveryKey.trim(),
        ...(actorPin ? { pin: actorPin } : { email: ownerEmail.trim(), password: ownerPassword })
      }
      const result = await barApi().serverSetupReplayReplacementOperation(request)
      setActorPin(''); setOwnerPassword(''); setRecoveryKey('')
      if (result?.replayed !== true || result?.operation_id !== operationId.trim() || result?.promotion_ready !== false) {
        throw new Error('The service did not confirm replay of the exact saved operation. Preserve its ID and refresh status.')
      }
      setNotice(`Exact operation ${result.operation_id} was confirmed for actor ${result.actor_staff_id || 'unknown'}. Candidate promotion remains blocked.`)
      setOperationId('')
      await refreshRecovery()
    }).finally(() => { setActorPin(''); setOwnerPassword(''); setRecoveryKey('') })
  }

  const candidateAction = async (action) => run(action, async () => {
    if (setup?.replacement_escrow_session === 'unavailable') throw new Error('Preserve the saved candidate and contact support to continue recovery.')
    if (!candidateId) throw new Error('Refresh the isolated candidate status before continuing.')
    if (action === 'activate' && !fenceConfirmed) throw new Error('Confirm that you have the signed old-host and storage fence proof and have reconciled the listed till work.')
    const result = action === 'prepare'
      ? await barApi().prepareReplacementReconciliation({ candidate_id: candidateId, passphrase: recoveryPassphrase })
      : await barApi().activateReplacementCandidate({ candidate_id: candidateId, passphrase: recoveryPassphrase })
    setRecoveryPassphrase('')
    if (result?.success !== true || result?.restart_required !== true || result?.candidate_id !== candidateId) {
      throw new Error('The exact replacement transition was not confirmed. Refresh status before retrying.')
    }
    setNotice(action === 'prepare'
      ? 'The service accepted the signed reconciliation proof and requested a restart. The replacement is still not confirmed active.'
      : `The service confirmed Bar ${result.business_id} at authority epoch ${result.authority_epoch}. Restart and re-pair tills only after the service reports the promoted authority.`)
    setFenceConfirmed(false)
    await refreshRecovery()
  }).finally(() => setRecoveryPassphrase(''))

  const createTillFreshnessChallenge = async (deviceId) => {
    const passphrase = recoveryPassphrase
    setRecoveryPassphrase('')
    return run('freshness-challenge', async () => {
      if (setup?.replacement_escrow_session === 'unavailable') throw new Error('Preserve the saved candidate and contact support to continue recovery.')
      if (!candidateId || !operationIdPattern.test(candidateId)) throw new Error('Refresh the isolated candidate status before requesting a till challenge.')
      if (!operationIdPattern.test(String(deviceId || ''))) throw new Error('The registered till identity is malformed. Refresh the verified device list.')
      if (!passphrase && keySource !== 'vendor_escrow') throw new Error('Enter the separate recovery-key passphrase before requesting a till challenge.')
      const api = barApi()
      if (typeof api?.serverSetupCreateTillFreshnessChallenge !== 'function') throw new Error('This app build does not expose the local till-freshness challenge route.')
      const result = await api.serverSetupCreateTillFreshnessChallenge({ candidate_id: candidateId, device_id: deviceId, passphrase })
      if (result?.saved !== true || result.candidate_id !== candidateId || result.device_id !== deviceId
        || !operationIdPattern.test(String(result.challenge_id || '')) || typeof result.expires_at !== 'string') {
        throw new Error('The scoped freshness challenge was not saved. Refresh candidate status before retrying.')
      }
      setNotice(`Saved one-use challenge ${result.challenge_id} for till ${deviceId}, expiring ${result.expires_at}. Transfer that JSON file to the matching till; its signed export will freeze that till until verified rejoin.`)
    }).finally(() => setRecoveryPassphrase(''))
  }

  const statusCandidate = restoreStatus?.candidate || null
  const candidateReady = restoreStatus?.state === 'candidate' && isRecord(statusCandidate)
  const apiReady = Boolean(barApi()?.cloudRecoverySignIn && barApi()?.serverSetupStatus && barApi()?.serverSetupCreateTillFreshnessChallenge)

  return <section className="mt-4 rounded-xl border border-[#d7b8a7] bg-[#fffaf5] p-4 text-left text-sm text-slate-800" aria-label="Restore an existing Bar">
    <div className="flex items-start justify-between gap-3">
      <div><h2 className="text-base font-bold text-slate-900">Restore an existing Bar</h2><p className="mt-1 text-slate-700">Restore the same Bar on this computer. The replacement stays isolated until its data, tills and old-host fence are verified.</p></div>
      {onClose && <button type="button" onClick={onClose} className="rounded border border-slate-300 px-2 py-1 text-slate-700 hover:bg-white">Close</button>}
    </div>
    {!apiReady && <p role="alert" className="mt-3 rounded border border-red-300 bg-red-50 p-3 text-red-800">This app build does not expose the required local recovery bridge. No restore action is available.</p>}
    {error && <p role="alert" className="mt-3 rounded border border-red-300 bg-red-50 p-3 text-red-800">{error}</p>}
    {notice && <p role="status" className="mt-3 rounded border border-emerald-300 bg-emerald-50 p-3 text-emerald-900">{notice}</p>}
    <BarRecoveryHelp />

    {step === 'choose' && <div className="mt-4 grid gap-3 sm:grid-cols-2">
      <button type="button" disabled={!apiReady || Boolean(busy)} onClick={() => setStep('cloud-sign-in')} className="rounded-lg bg-[#b94d32] px-4 py-3 font-semibold text-white disabled:opacity-60">Restore from verified cloud recovery</button>
      <button type="button" disabled={!apiReady || Boolean(busy)} onClick={() => void beginReplacementSetup()} className="rounded-lg border border-[#bd755c] bg-white px-4 py-3 font-semibold text-[#87351f] disabled:opacity-60">Start off-computer recovery setup</button>
      <p className="sm:col-span-2 rounded border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">Continuing runs the verified local server installer after preflight and may show a Windows administrator prompt. It does not restore or activate a Bar. If this computer already has a local setup, the flow will preserve it and refuse to create another.</p>
      <p className="sm:col-span-2 text-xs text-slate-600">Cloud account sign-in is separate from Bar staff login. A matching email alone never grants access. Local trading remains independent of cloud recovery.</p>
    </div>}

    {step === 'cloud-sign-in' && <form onSubmit={signIn} className="mt-4 grid gap-3">
      <label className="grid gap-1 font-medium">Verified recovery account email<input type="email" autoComplete="username" required value={email} onChange={event => setEmail(event.target.value)} className="rounded border border-slate-300 bg-white px-3 py-2" /></label>
      <label className="grid gap-1 font-medium">Recovery account password<input type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} className="rounded border border-slate-300 bg-white px-3 py-2" /></label>
      <div className="flex gap-2"><button disabled={Boolean(busy)} className="rounded bg-[#b94d32] px-4 py-2 font-semibold text-white disabled:opacity-60">{busy === 'sign-in' ? 'Signing in…' : 'Sign in and find saved Bars'}</button><button type="button" onClick={() => setStep('choose')} className="rounded border border-slate-300 px-3 py-2">Back</button></div>
    </form>}

    {step === 'bars' && <div className="mt-4 grid gap-2"><p className="font-semibold">Choose a Bar linked to this verified account</p>{bars.length ? bars.map(bar => <button key={`${bar.business_id}:${bar.authority_id}:${bar.authority_epoch}`} type="button" disabled={Boolean(busy)} onClick={() => void selectBar(bar)} className="rounded border border-slate-300 bg-white p-3 text-left hover:border-[#b94d32]"><span className="font-semibold">{bar.business_name || 'Saved Bar'}</span><span className="block text-xs text-slate-600">Authority epoch {bar.authority_epoch} · {bar.business_id}</span></button>) : <p className="rounded border border-amber-300 bg-amber-50 p-3">No verified Bar is linked to this account. Use the off-computer recovery kit if you have one.</p>}<div className="flex gap-2"><button type="button" onClick={() => setStep('choose')} className="rounded border border-slate-300 px-3 py-2">Back</button><button type="button" onClick={() => void beginReplacementSetup()} className="rounded border border-slate-300 px-3 py-2">Use an off-computer kit</button></div></div>}

    {step === 'points' && <div className="mt-4 grid gap-3">
      <p className="font-semibold">Signed recovery points for {selectedBar?.business_name || 'this Bar'}</p>
      {points.map(point => <button key={point.package_id} type="button" onClick={() => { setSelectedPoint(point); setTargetLocal('') }} className={`rounded border p-3 text-left ${selectedPoint?.package_id === point.package_id ? 'border-[#b94d32] bg-orange-50' : 'border-slate-300 bg-white'}`}><span className="font-semibold">Last recoverable: {point.recoverable_at || 'unavailable'}</span><span className="block text-xs text-slate-600">Assets: {point.external_assets} · Till journals: {point.device_journals} · Pending operations: {point.pending_operations}</span></button>)}
      {!points.length && <p className="rounded border border-amber-300 bg-amber-50 p-3">No verified restore points are available.</p>}
      {selectedPoint && <form onSubmit={prepareCloudPoint} className="grid gap-3 rounded border border-slate-200 bg-white p-3">
        <label className="grid gap-1 font-medium">Restore to local date and time<input type="datetime-local" required value={targetLocal} onChange={event => setTargetLocal(event.target.value)} className="rounded border border-slate-300 px-3 py-2" /><span className="text-xs font-normal text-slate-600">Device time zone: {deviceTimezone || 'Not confirmed'}. Choose the restore time explicitly. It must be at or before the signed recoverable point.</span></label>
        {keySource === 'vendor_escrow'
          ? <p className="rounded border border-emerald-300 bg-emerald-50 p-3 text-sm">Your recovery key is provided automatically by your signed-in recovery account. No key file or passphrase is needed.</p>
          : <label className="grid gap-1 font-medium">Separate recovery-key passphrase<input type="password" required value={keyPassphrase} onChange={event => setKeyPassphrase(event.target.value)} autoComplete="new-password" className="rounded border border-slate-300 px-3 py-2" /><span className="text-xs font-normal text-slate-600">The key file is selected in a protected Windows file picker. The passphrase is used for this step only.</span></label>}
        <div className="flex gap-2"><button disabled={Boolean(busy)} className="rounded bg-[#b94d32] px-4 py-2 font-semibold text-white disabled:opacity-60">{busy === 'prepare-cloud' ? 'Verifying and preparing…' : 'Verify and prepare this point'}</button><button type="button" onClick={() => setStep('bars')} className="rounded border border-slate-300 px-3 py-2">Back</button></div>
      </form>}
    </div>}

    {step === 'local' && <div className="mt-4 grid gap-3">
      <div className="rounded border border-slate-300 bg-white p-3"><p className="font-semibold">Local replacement service: {stateLabel(setup)}</p><p className="mt-1 text-xs text-slate-600">The isolated service needs Windows administrator approval. Installing it does not activate a Bar or authorize tills.</p>{setup?.phase && <p className="mt-1 text-xs text-slate-600">Saved setup: {setup.phase_label || setup.phase}{setup.replacement_recovery_kit_selected ? ' · recovery source selected' : ''}</p>}</div>
      {preflight?.ready === false && <ul className="list-disc pl-5 text-sm text-amber-900">{(preflight.blockers || []).map((blocker, index) => <li key={`${blocker.code}:${index}`}>{blocker.message}</li>)}</ul>}
      {!setup?.available && <button type="button" disabled={Boolean(busy)} onClick={() => void beginReplacementSetup()} className="justify-self-start rounded border border-[#bd755c] bg-white px-4 py-2 font-semibold text-[#87351f] disabled:opacity-60">Preflight and install the isolated replacement service</button>}
      {setup?.workflow === 'replacement_restore' && ['prepared', 'installing', 'failed'].includes(setup.phase) && <button type="button" disabled={Boolean(busy)} onClick={() => void installService()} className="justify-self-start rounded bg-[#b94d32] px-4 py-2 font-semibold text-white disabled:opacity-60">{busy === 'install' ? 'Checking installer…' : setup.phase === 'installing' ? 'Refresh Windows installer status' : setup.phase === 'failed' ? 'Retry the saved installer step' : 'Start Windows service installation'}</button>}
      {setup?.workflow === 'replacement_restore' && setup.phase === 'installed' && <>
        {setup.replacement_escrow_session === 'unavailable' && <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <p className="font-semibold">The saved escrow key is unavailable in this app session.</p>
          <p>Preserve the candidate and saved request. Contact support to continue recovery. Do not start another restore.</p>
        </div>}
        <button type="button" disabled={Boolean(busy)} hidden={setup.replacement_escrow_session === 'unavailable'} onClick={() => void selectRecoveryKit()} className="justify-self-start rounded border border-[#bd755c] bg-white px-4 py-2 font-semibold text-[#87351f] disabled:opacity-60">Choose cloud package or off-computer kit</button>
        <form onSubmit={startImport} className="grid gap-3 rounded border border-slate-200 bg-white p-3">
          <label className="grid gap-1 font-medium">Restore time{!prepared?.target_time && <input type="datetime-local" required value={targetLocal} onChange={event => setTargetLocal(event.target.value)} className="rounded border border-slate-300 px-3 py-2" />}<span className="text-xs font-normal text-slate-600">{prepared?.target_time ? `Using the selected verified point: ${prepared.target_time}` : `Device time zone: ${deviceTimezone || 'Not confirmed'}. Choose a time explicitly. There is no default.`}</span></label>
          {setup?.replacement_escrow_session === 'unavailable' ? null : keySource === 'vendor_escrow'
            ? <p className="text-sm">Your signed-in recovery account supplies the key for this import.</p>
            : <label className="grid gap-1 font-medium">Recovery-key passphrase<input type="password" required minLength={12} maxLength={1024} value={recoveryPassphrase} onChange={event => setRecoveryPassphrase(event.target.value)} autoComplete="new-password" className="rounded border border-slate-300 px-3 py-2" /></label>}
          <button disabled={Boolean(busy) || !setup.replacement_recovery_kit_selected || setup.replacement_escrow_session === 'unavailable'} className="justify-self-start rounded bg-[#b94d32] px-4 py-2 font-semibold text-white disabled:opacity-60">Start isolated import</button>
        </form>
      </>}
      {setup?.replacement_import_started && <button type="button" disabled={Boolean(busy)} onClick={() => void run('status', refreshRecovery)} className="justify-self-start rounded border border-slate-300 bg-white px-4 py-2 font-semibold disabled:opacity-60">Refresh saved import status</button>}
      {restoreStatus && <div className="rounded border border-slate-300 bg-white p-3"><p className="font-semibold">Recovery status: {stateLabel(restoreStatus)}</p>{restoreStatus.message && <p className="mt-1">{restoreStatus.message}</p>}{candidateReady && <>
        <p className="mt-1">Candidate {candidateId} remains isolated. Promotion readiness: {String(restoreStatus.promotion_ready === true)}.</p>
        {setup?.replacement_escrow_session === 'unavailable' ? null : keySource === 'vendor_escrow'
          ? <p className="mt-2 text-xs text-slate-600">Your signed-in recovery account supplies the key for the till challenge and reconciliation.</p>
          : <label className="mt-2 grid gap-1 font-medium">Separate recovery-key passphrase<input type="password" value={recoveryPassphrase} onChange={event => setRecoveryPassphrase(event.target.value)} autoComplete="new-password" className="rounded border border-slate-300 px-3 py-2" /><span className="text-xs font-normal text-slate-600">Used for the one-use till challenge and fenced reconciliation. It is not saved.</span></label>}
        <CandidateEvidence status={restoreStatus} candidate={statusCandidate} onChooseOperation={setOperationId} onCreateTillChallenge={createTillFreshnessChallenge} canCreateTillChallenge={Boolean(!busy && setup?.replacement_escrow_session !== 'unavailable' && statusCandidate?.state === 'fenced_reconciliation' && (keySource === 'vendor_escrow' || recoveryPassphrase))} />
        <p className="mt-1 text-xs text-slate-600">Inspect and reconcile files, final WAL position, till journals and every uncertain operation before activation. After the independent old-host fence, issue one challenge per registered till, then create each device-signed hold at that till.</p>
        <div className="mt-3 grid gap-3">
          <label className="grid gap-1 font-medium">Recovery key for signed till journal import<input type="password" value={recoveryKey} onChange={event => setRecoveryKey(event.target.value)} autoComplete="off" className="rounded border border-slate-300 px-3 py-2" /></label>
          <button type="button" disabled={Boolean(busy) || setup?.replacement_escrow_session === 'unavailable'} onClick={() => void importJournal()} className="justify-self-start rounded border border-slate-300 px-3 py-2">Import signed till journal</button>
          <form onSubmit={replayOperation} className="grid gap-2 rounded border border-slate-200 p-3"><p className="font-semibold">Replay one saved operation</p><label className="grid gap-1">Exact operation ID<input required value={operationId} onChange={event => setOperationId(event.target.value)} className="rounded border border-slate-300 px-3 py-2" /></label><label className="grid gap-1">Recovery key<input type="password" required value={recoveryKey} onChange={event => setRecoveryKey(event.target.value)} className="rounded border border-slate-300 px-3 py-2" /></label><label className="grid gap-1">Actor PIN<input type="password" inputMode="numeric" value={actorPin} onChange={event => setActorPin(event.target.value)} className="rounded border border-slate-300 px-3 py-2" /></label><span className="text-xs text-slate-600">Or authenticate the original actor with owner email and password below.</span><label className="grid gap-1">Owner email<input type="email" value={ownerEmail} onChange={event => setOwnerEmail(event.target.value)} className="rounded border border-slate-300 px-3 py-2" /></label><label className="grid gap-1">Owner password<input type="password" value={ownerPassword} onChange={event => setOwnerPassword(event.target.value)} autoComplete="current-password" className="rounded border border-slate-300 px-3 py-2" /></label><button disabled={Boolean(busy) || setup?.replacement_escrow_session === 'unavailable'} className="justify-self-start rounded bg-[#b94d32] px-3 py-2 font-semibold text-white">Replay exact operation</button></form>
          <label className="flex items-start gap-2"><input type="checkbox" checked={fenceConfirmed} onChange={event => setFenceConfirmed(event.target.checked)} className="mt-1" /><span>I have the signed old-host and storage fence proof, and I have reconciled the final WAL position, external files, till journals and uncertain operations.</span></label>
          <div className="flex flex-wrap gap-2"><button type="button" disabled={Boolean(busy) || setup?.replacement_escrow_session === 'unavailable' || !fenceConfirmed || !(keySource === 'vendor_escrow' || recoveryPassphrase)} onClick={() => void candidateAction('prepare')} className="rounded border border-[#bd755c] px-3 py-2 font-semibold text-[#87351f] disabled:opacity-50">Prepare fenced reconciliation</button><button type="button" disabled={Boolean(busy) || setup?.replacement_escrow_session === 'unavailable' || restoreStatus.promotion_ready !== true || !fenceConfirmed || !(keySource === 'vendor_escrow' || recoveryPassphrase)} onClick={() => void candidateAction('activate')} className="rounded bg-[#b94d32] px-3 py-2 font-semibold text-white disabled:opacity-50">Activate verified replacement</button></div>
          <p className="text-xs text-slate-600">The service independently verifies the selected signed proof and candidate. The activation action stays disabled until its status reports promotion-ready.</p>
        </div>
      </>}</div>}
      {setup?.workflow === 'replacement_restore' && <button type="button" disabled={Boolean(busy)} onClick={() => void run('refresh', refreshSetup)} className="justify-self-start rounded border border-slate-300 px-3 py-2">Refresh local setup status</button>}
    </div>}
  </section>
}
