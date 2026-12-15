// @ts-check
import { useCallback, useEffect, useRef, useState } from 'react'
import { Eye, FileCheck2, RefreshCw, Upload } from 'lucide-react'
import { HposButton, HposNotice } from './HposUi'

const MAX_PROOF_BYTES = 8 * 1024 * 1024
const MAX_LOCAL_PROOF_BYTES = 600 * 1024
const PROOF_MIME_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png'])
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const SHA256 = /^[a-f0-9]{64}$/
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function operationKey(submissionId, sha256) {
  const storageKey = `hpos.cashup-proof.operation.${submissionId}.${sha256}`
  try {
    const existing = window.localStorage.getItem(storageKey)
    if (existing) return existing
    const next = `cashup-proof:${submissionId}:${sha256}`
    window.localStorage.setItem(storageKey, next)
    return next
  } catch {
    return `cashup-proof:${submissionId}:${sha256}`
  }
}

async function localOperationId(submissionId, draft, scope) {
  const seed = new TextEncoder().encode(JSON.stringify([
    submissionId, scope?.business_id, scope?.authority_id, scope?.authority_epoch, scope?.outlet_id,
    scope?.actor_staff_id, scope?.device_id, scope?.role, draft.fileName, draft.mimeType, draft.sha256
  ]))
  const digest = await window.crypto.subtle.digest('SHA-256', seed)
  const hex = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('').slice(0, 32).split('')
  hex[12] = '8'
  hex[16] = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  const value = hex.join('')
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
}

async function sha256(bytes) {
  const digest = await window.crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('')
}

function formatBytes(value) {
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(value / 1024))} KB`
}

function toBase64(bytes) {
  const view = new Uint8Array(bytes)
  let binary = ''
  for (let offset = 0; offset < view.length; offset += 0x8000) {
    binary += String.fromCharCode(...view.subarray(offset, Math.min(offset + 0x8000, view.length)))
  }
  return window.btoa(binary)
}

function fromBase64(value) {
  const binary = window.atob(String(value || '').replace(/\s/g, ''))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function scopeMatches(responseScope, trustedScope) {
  return isRecord(responseScope) && isRecord(trustedScope)
    // The proof query returns the standard authenticated business, outlet,
    // actor, device and role scope. Authority ID and epoch are checked by the
    // main-process bridge and service request, but are not projected by this
    // SQL read model.
    && ['business_id', 'outlet_id', 'actor_staff_id', 'device_id', 'role']
      .every((field) => responseScope[field] === trustedScope[field])
}

function trustedBootstrapMatches(bootstrap, localScope) {
  const scope = bootstrap?.scope
  return bootstrap?.complete === true && bootstrap?.pagination?.has_more === false
    && isRecord(scope) && UUID.test(String(scope.business_id || ''))
    && UUID.test(String(scope.authority_id || '')) && Number.isSafeInteger(scope.authority_epoch) && scope.authority_epoch > 0
    && UUID.test(String(scope.outlet_id || '')) && UUID.test(String(scope.actor_staff_id || ''))
    && UUID.test(String(scope.device_id || '')) && typeof scope.role === 'string'
    && (!localScope || (scope.business_id === localScope.businessId && scope.outlet_id === localScope.outletId
      && scope.actor_staff_id === localScope.actorStaffId && scope.device_id === localScope.deviceId
      && scope.role === localScope.role))
}

export default function HposCashupProofs({ submissionId, canUpload = false, localAuthority = false, localScope = null, expectedAttachments = null }) {
  const [attachments, setAttachments] = useState([])
  const [draft, setDraft] = useState(null)
  const [draftRetryingSaved, setDraftRetryingSaved] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [openingId, setOpeningId] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const expectedAttachmentKey = Array.isArray(expectedAttachments) ? JSON.stringify(expectedAttachments) : ''
  const snapshotBound = Array.isArray(expectedAttachments)
  const activeScopeKey = `${submissionId || ''}|${localScope?.businessId || ''}|${localScope?.outletId || ''}|${localScope?.actorStaffId || ''}|${localScope?.deviceId || ''}|${localScope?.role || ''}|${expectedAttachmentKey}`
  const activeScopeKeyRef = useRef(activeScopeKey)
  activeScopeKeyRef.current = activeScopeKey

  const localBootstrap = useCallback(async (bridge) => {
    if (!bridge || typeof bridge.query !== 'function') throw new Error('The local Bar proof reader is unavailable in this app build.')
    const bootstrap = await bridge.query('bootstrap', {})
    if (!trustedBootstrapMatches(bootstrap, localScope)) {
      throw new Error('The signed-in Bar, outlet or operator changed. Refresh Cash & Close before opening or attaching proof.')
    }
    return bootstrap.scope
  }, [localScope])

  const refresh = useCallback(async () => {
    if (!submissionId) return
    const requestKey = activeScopeKey
    setLoading(true)
    setError('')
    try {
      let rows
      if (localAuthority) {
        const bridge = window.api?.barLocal
        const trustedScope = await localBootstrap(bridge)
        const response = await bridge.query('cashup.proof_attachments', { cashup_id: submissionId, limit: 50 })
        if (!isRecord(response) || response.complete !== true || response.pagination?.has_more !== false
          || !Array.isArray(response.data) || !Number.isSafeInteger(response.snapshot_watermark) || response.snapshot_watermark < 0
          || !scopeMatches(response.scope, trustedScope)) {
          throw new Error('The local proof list is incomplete or belongs to another Bar session. Refresh the signed-in outlet before relying on it.')
        }
        rows = response.data
        if (rows.some((row) => !isRecord(row) || !UUID.test(String(row.id || '')) || row.cashup_id !== submissionId
          || !PROOF_MIME_TYPES.has(row.mime_type) || !Number.isSafeInteger(row.byte_count)
          || row.byte_count < 1 || row.byte_count > MAX_LOCAL_PROOF_BYTES || !SHA256.test(String(row.sha256 || '')))) {
          throw new Error('The local proof list contains incomplete or mismatched file evidence. Preserve it and contact the owner.')
        }
        if (snapshotBound) {
          const metadata = (row) => ({
            id: row.id || row.attachment_id,
            cashup_id: row.cashup_id,
            file_name: row.file_name,
            mime_type: row.mime_type,
            byte_count: row.byte_count,
            sha256: row.sha256,
            uploaded_by: row.uploaded_by,
            created_at: row.created_at
          })
          const actual = rows.map(metadata).sort((a, b) => String(a.id).localeCompare(String(b.id)))
          const expected = expectedAttachments.map(metadata).sort((a, b) => String(a.id).localeCompare(String(b.id)))
          if (JSON.stringify(actual) !== JSON.stringify(expected)) {
            throw new Error('The local proof list changed after this close-report snapshot. Refresh the report before relying on or approving this evidence.')
          }
        }
      } else {
        const getProofs = window.api?.pos?.getCashupProofAttachments
        if (typeof getProofs !== 'function') throw new Error('Cash-up proof support is unavailable in this app build.')
        const result = await getProofs(submissionId)
        if (result?.success === false) throw new Error(result.error || 'Cash-up proof metadata is unavailable.')
        rows = Array.isArray(result) ? result : []
      }
      if (activeScopeKeyRef.current !== requestKey) return
      setAttachments(rows)
    } catch (loadError) {
      if (activeScopeKeyRef.current !== requestKey) return
      setAttachments([])
      setError(loadError?.message || (localAuthority
        ? 'Local Bar cash-up proof metadata is unavailable until the service can confirm it.'
        : 'Cash-up proof metadata is unavailable until the server policy is ready.'))
    } finally {
      if (activeScopeKeyRef.current === requestKey) setLoading(false)
    }
  }, [activeScopeKey, expectedAttachments, localAuthority, localBootstrap, snapshotBound, submissionId])

  useEffect(() => { refresh() }, [refresh])

  const chooseFile = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    setError('')
    setNotice('')
    if (!file) return
    const mimeType = String(file.type || '').toLowerCase()
    const maxBytes = localAuthority ? MAX_LOCAL_PROOF_BYTES : MAX_PROOF_BYTES
    if (!PROOF_MIME_TYPES.has(mimeType)) {
      setError('Choose a PDF, JPG or PNG proof.')
      return
    }
    if (!file.size || file.size > maxBytes) {
      setError(`Proof files must be between 1 byte and ${localAuthority ? '600 KB' : '8 MB'}.`)
      return
    }
    if (file.name.length > 120 || /[\\/\u0000-\u001f]/.test(file.name)) {
      setError('The proof file name is too long or contains an unsafe path character.')
      return
    }
    try {
      const bytes = await file.arrayBuffer()
      const hash = await sha256(bytes)
      const proof = { fileName: file.name, mimeType, byteCount: file.size, bytes, sha256: hash }
      const localScope = localAuthority ? await localBootstrap(window.api?.barLocal) : null
      const operationId = localAuthority
        ? await localOperationId(submissionId, proof, localScope)
        : operationKey(submissionId, hash)
      const data = { ...proof, operationId }
      let savedOperation = false
      if (localAuthority && typeof window.api?.barLocal?.getOpenIntents === 'function') {
        try {
          const open = await window.api.barLocal.getOpenIntents()
          savedOperation = Array.isArray(open) && open.some((item) => item?.operation_id === data.operationId
            && item.command === 'cashup.proof.attach')
        } catch {
          // The command path still verifies the full content against the
          // durable main-process journal before any retry reaches the service.
        }
      }
      setDraft(data)
      setDraftRetryingSaved(savedOperation)
    } catch (selectionError) {
      setError(selectionError?.message || 'The proof file could not be prepared.')
    }
  }

  const uploadLocal = async () => {
    const bridge = window.api?.barLocal
    if (!bridge || typeof bridge.command !== 'function') throw new Error('Exact local proof recovery is unavailable in this app build. No attachment was submitted.')
    const trustedScope = await localBootstrap(bridge)
    const operationId = draft.operationId
    if (await localOperationId(submissionId, draft, trustedScope) !== operationId) {
      throw new Error('The authenticated Bar authority or device changed after this proof was selected. Return to the original Bar and till session before retrying its saved operation.')
    }
    // Re-submit the exact original content and deterministic operation ID.
    // The main-process journal rejects a changed payload or another unresolved
    // operation before dispatch and replays this one only when its hash matches.
    const result = await bridge.command({
      command: 'cashup.proof.attach', operation_id: operationId,
      payload: { cashup_id: submissionId, file_name: draft.fileName, mime_type: draft.mimeType,
        byte_count: draft.byteCount, sha256: draft.sha256, file_bytes_b64: toBase64(draft.bytes) }
    })
    if (result?.outcome === 'committed_local') {
      setDraft(null)
      setDraftRetryingSaved(false)
      setNotice('Proof saved to the local Bar database and linked to this submitted cash-up.')
      await refresh()
      return
    }
    if (result?.outcome === 'refused') {
      const detail = result.error?.message || result.error?.code
      throw new Error(String(detail || 'The local authority refused this proof. No attachment was saved.'))
    }
    throw Object.assign(new Error('The local Bar did not confirm whether this proof was saved. Keep this exact file and retry the same saved operation; do not choose another file yet.'), { outcomeUnknown: true })
  }

  const upload = async () => {
    if (!draft || busy || !canUpload) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (localAuthority) await uploadLocal()
      else {
        const attachProof = window.api?.pos?.attachCashupProof
        if (typeof attachProof !== 'function') throw new Error('Cash-up proof upload is unavailable in this app build.')
        const result = await attachProof({
          submission_id: submissionId, file_name: draft.fileName, mime_type: draft.mimeType,
          byte_count: draft.byteCount, sha256: draft.sha256, idempotency_key: draft.operationId, file_bytes: draft.bytes,
        })
        if (!result?.success) throw new Error(result?.error || 'Durable cash-up proof storage is unavailable. No cash-up record was changed.')
        setDraft(null)
        setDraftRetryingSaved(false)
        setNotice('Proof attached to this cash-up. The server metadata is authoritative.')
        await refresh()
      }
    } catch (uploadError) {
      setError(uploadError?.message || 'Proof upload could not be completed. Keep this file and retry with the same selected proof.')
      if (localAuthority && (uploadError?.outcomeUnknown === true || uploadError?.retrySameOperation === true
        || uploadError?.retry_same_operation === true || uploadError?.code === 'UNKNOWN_OUTCOME')) setDraftRetryingSaved(true)
    } finally {
      setBusy(false)
    }
  }

  const openProof = async (attachment) => {
    if (!attachment?.id || openingId) return
    setOpeningId(attachment.id)
    setError('')
    try {
      if (localAuthority) {
        const bridge = window.api?.barLocal
        const trustedScope = await localBootstrap(bridge)
        const response = await bridge.query('cashup.proof_content', { cashup_id: submissionId, attachment_id: attachment.id })
        const row = response?.data?.[0]
        if (response?.complete !== true || response?.pagination?.has_more !== false
          || !Array.isArray(response.unavailable) || response.unavailable.length !== 0
          || !Array.isArray(response.data) || response.data.length !== 1
          || !Number.isSafeInteger(response.snapshot_watermark) || response.snapshot_watermark < 0
          || !scopeMatches(response.scope, trustedScope) || !isRecord(row) || row.id !== attachment.id
          || row.cashup_id !== submissionId || row.sha256 !== attachment.sha256
          || row.mime_type !== attachment.mime_type || row.byte_count !== attachment.byte_count) {
          throw new Error('The local proof content does not match the verified cash-up attachment. Preserve the record and refresh the list.')
        }
        const bytes = fromBase64(row.file_bytes_b64)
        if (bytes.byteLength !== attachment.byte_count || await sha256(bytes.buffer) !== attachment.sha256) {
          throw new Error('The proof file failed its SHA-256 check. Do not open or replace it; preserve the local record.')
        }
        const url = URL.createObjectURL(new Blob([bytes], { type: attachment.mime_type }))
        const opened = window.open(url, '_blank', 'noopener,noreferrer')
        if (!opened) {
          const link = document.createElement('a')
          link.href = url
          link.download = attachment.file_name || 'cash-up-proof'
          link.click()
          setNotice('The viewer was blocked, so the verified proof was offered as a download instead.')
        }
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
      } else {
        const createSignedUrl = window.api?.pos?.createCashupProofSignedUrl
        if (typeof createSignedUrl !== 'function') throw new Error('Cash-up proof read support is unavailable in this app build.')
        const result = await createSignedUrl(submissionId, attachment.id)
        if (!result?.success || !result.signed_url) throw new Error(result?.error || 'A short-lived proof read could not be created.')
        const opened = window.open(result.signed_url, '_blank', 'noopener,noreferrer')
        if (!opened) setNotice('The short-lived proof link was created, but the window was blocked. Allow pop-ups and try View again.')
      }
    } catch (openError) {
      setError(openError?.message || 'The proof could not be opened for this authorized cash-up.')
    } finally {
      setOpeningId('')
    }
  }

  if (!submissionId) return null

  return <section className="hpos-cashup-proofs" aria-label="Cash-up proof attachments">
    <header><div><p className="hpos-eyebrow">Proof attachment</p><h3><FileCheck2 size={17} /> Cash-up evidence</h3></div><HposButton icon={RefreshCw} onClick={refresh} disabled={loading || busy}>{loading ? 'Loading…' : 'Refresh'}</HposButton></header>
    {localAuthority && <HposNotice tone="warning">Local cash-up proof storage is not wired yet. No cloud proof request was made.</HposNotice>}
    {error && <HposNotice tone="error">{error}</HposNotice>}
    {notice && <HposNotice>{notice}</HposNotice>}
    {loading ? <p className="hpos-cashup-proof-empty">Checking the authoritative proof register…</p> : error ? <p className="hpos-cashup-proof-empty">The proof register could not be read or matched to this report snapshot, so this screen will not infer that evidence is absent.</p> : attachments.length === 0 ? <p className="hpos-cashup-proof-empty">{snapshotBound ? 'No proof files were attached in this verified close-report snapshot.' : 'No proof is attached yet. Only an authorized cashier or supervisor can add one while this cash-up is still submitted.'}</p> : <ul className="hpos-cashup-proof-list">{attachments.map((attachment) => <li key={attachment.id}><span><strong>{attachment.file_name || 'Cash-up proof'}</strong><small>{attachment.sha256 ? `${attachment.sha256.slice(0, 12)}…` : 'Hash unavailable'} · {attachment.byte_count ? formatBytes(attachment.byte_count) : 'Size unavailable'} · {attachment.created_at ? new Date(attachment.created_at).toLocaleString('en-GB') : 'Time unavailable'}</small></span><HposButton icon={Eye} onClick={() => openProof(attachment)} disabled={openingId === attachment.id}>{openingId === attachment.id ? 'Opening…' : 'View'}</HposButton></li>)}</ul>}
    {canUpload && <div className="hpos-cashup-proof-upload"><label><span>Select a PDF, JPG or PNG (max {localAuthority ? '600 KB' : '8 MB'})</span><input type="file" accept="application/pdf,image/jpeg,image/png" onChange={chooseFile} disabled={busy} /></label>{draft && <div className="hpos-cashup-proof-selected"><span>{draft.fileName} · {formatBytes(draft.byteCount)} · SHA-256 verified</span><HposButton tone="primary" icon={Upload} onClick={upload} disabled={busy}>{busy ? 'Saving proof…' : localAuthority && draftRetryingSaved ? 'Retry exact saved proof' : 'Attach proof'}</HposButton></div>}</div>}
  </section>
}
