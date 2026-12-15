// @ts-check
/**
 * Offline catalogue spreadsheet transfer for the local Bar authority.
 *
 * Import plans and outcomes are owned by the protected main-process recovery
 * store. This component deliberately keeps no durable state in renderer
 * storage: after a restart it asks main for the currently scoped saved batch
 * and resumes only that exact batch identity.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Download, FileSpreadsheet, RefreshCw, Upload } from 'lucide-react'
import { useAuth, useSettings } from '../../app-context'

/** @typedef {{ row_id?: string, operation_id?: string, operation_key?: string, row_number: number, name: string, category: string, price: number, barcode?: string|null, track_stock?: boolean, stock_name?: string, stock_category?: string, stock_unit?: string, opening_stock?: number, reorder_level?: number, unit_cost?: number, selling_price?: number, available?: boolean, error?: string }} PreviewRow */
/** @typedef {{ success: boolean, cancelled?: boolean, preview_id?: string, batch_id?: string, plan_hash?: string, scope?: { business_id?: string|null, outlet_id?: string|null, actor_id?: string|null }, source?: { file_name?: string|null, sheet_name?: string|null }, fileName?: string, sheetName?: string, rows?: PreviewRow[], errors?: string[], validation_errors?: string[], error?: string }} PreviewResult */
/** @typedef {{ row_id?: string, operation_id?: string, row_number: number, name: string, status?: 'committed'|'refused'|'unknown'|'unattempted', ok?: boolean, outcome?: string|null, product_id?: string|null, inventory_item_id?: string|null, error?: string|null }} ApplyRow */
/** @typedef {{ committed?: number, refused?: number, unknown?: number, unattempted?: number, not_attempted?: number }} ImportCounts */
/** @typedef {{ success: boolean, imported?: number, batch_id?: string, preview_id?: string, counts?: ImportCounts, results?: ApplyRow[], error?: string }} ApplyResult */

const statuses = /** @type {const} */ (['committed', 'refused', 'unknown', 'unattempted'])
const previewColumns = /** @type {const} */ ([
  ['name', 'Name'], ['category', 'Category'], ['price', 'Price'], ['barcode', 'Barcode'],
  ['track_stock', 'Track stock'], ['stock_name', 'Stock name'], ['stock_category', 'Stock category'],
  ['stock_unit', 'Stock unit'], ['opening_stock', 'Opening stock'], ['reorder_level', 'Reorder level'],
  ['unit_cost', 'Unit cost'], ['selling_price', 'Selling price'], ['available', 'Available']
])

/** @param {unknown} scope @param {{businessId:string,outletId:string,actorId:string}} expected */
function matchesCurrentImportScope(scope, expected) {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return false
  const value = /** @type {Record<string, unknown>} */ (scope)
  return value.business_id === expected.businessId
    && value.outlet_id === expected.outletId
    && value.actor_id === expected.actorId
}

/** @param {unknown} value @param {'committed'|'refused'|'unknown'|'unattempted'} [fallback] */
function normalizeStatus(value, fallback = 'refused') {
  if (value === 'not_attempted') return 'unattempted'
  if (value === 'pending') return 'unattempted'
  if (typeof value === 'string' && statuses.some((status) => status === value)) return /** @type {'committed'|'refused'|'unknown'|'unattempted'} */ (value)
  return fallback
}

/** @param {ApplyRow[]} results @param {ImportCounts} [supplied] */
function countResults(results, supplied = {}) {
  const counts = { committed: 0, refused: 0, unknown: 0, unattempted: 0 }
  for (const row of results) {
    const rawStatus = row.status || (row.ok ? 'committed' : (row.outcome === 'unknown' ? 'unknown' : 'refused'))
    const status = normalizeStatus(rawStatus)
    counts[status] += 1
  }
  return Object.fromEntries(statuses.map((status) => [status, Number((status === 'unattempted' ? (supplied.unattempted ?? supplied.not_attempted) : supplied[status]) ?? counts[status])]))
}

/** @param {any} statusResult */
function getBatch(statusResult) {
  if (!statusResult || statusResult.success !== true) return null
  return statusResult.batch || statusResult.pending_batch || null
}

export default function LocalCatalogueTransfer() {
  const { settings } = useSettings()
  const { user } = useAuth()
  const localAuthority = settings?.authority_mode === 'bar_local'
  const businessId = String(settings?.business_id || settings?.businessId || settings?.id || settings?.lodge_id || '')
  const outletId = String(settings?.outlet_id || '')
  const actorId = String(user?.id || '')
  const deviceId = String(settings?.device_id || '')
  const importScopeKey = JSON.stringify([localAuthority ? 'bar_local' : 'not_local', businessId, outletId, actorId, deviceId])
  const importScopeRef = useRef(importScopeKey)
  importScopeRef.current = importScopeKey
  const recoveryRequestRef = useRef(0)
  const [preview, setPreview] = useState(/** @type {PreviewResult|null} */ (null))
  const [applied, setApplied] = useState(/** @type {ApplyResult|null} */ (null))
  const [savedBatch, setSavedBatch] = useState(/** @type {any|null} */ (null))
  const [recoveryReady, setRecoveryReady] = useState(false)
  const [checkingRecovery, setCheckingRecovery] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')

  const refreshRecovery = useCallback(async () => {
    const requestId = ++recoveryRequestRef.current
    const requestedScopeKey = importScopeKey
    const api = window.api?.barLocal
    if (!api?.catalogueImportStatus) {
      if (recoveryRequestRef.current !== requestId || importScopeRef.current !== requestedScopeKey) return
      setRecoveryReady(false)
      setSavedBatch(null)
      setError('Restart-safe catalogue recovery is not available in this app build. No catalogue rows were submitted.')
      return
    }
    setCheckingRecovery(true)
    try {
      const result = await api.catalogueImportStatus()
      if (!result?.success) throw new Error(result?.error || 'The saved catalogue import status could not be verified.')
      if (recoveryRequestRef.current !== requestId || importScopeRef.current !== requestedScopeKey) return
      const batch = getBatch(result)
      if (batch && !matchesCurrentImportScope(batch.scope, { businessId, outletId, actorId })) {
        throw new Error('The saved catalogue batch belongs to a different Bar, outlet or operator. No rows were resumed.')
      }
      setSavedBatch(batch)
      setRecoveryReady(true)
      setError('')
    } catch (cause) {
      if (recoveryRequestRef.current !== requestId || importScopeRef.current !== requestedScopeKey) return
      setRecoveryReady(false)
      setSavedBatch(null)
      setError(cause instanceof Error ? cause.message : 'The saved catalogue import status could not be verified.')
    } finally {
      if (recoveryRequestRef.current === requestId && importScopeRef.current === requestedScopeKey) setCheckingRecovery(false)
    }
  }, [actorId, businessId, importScopeKey, outletId])

  useEffect(() => {
    recoveryRequestRef.current += 1
    setPreview(null)
    setApplied(null)
    setSavedBatch(null)
    setRecoveryReady(false)
    setCheckingRecovery(false)
    setBusy('')
    setError('')
    if (!localAuthority) {
      return undefined
    }
    void refreshRecovery()
    return () => { recoveryRequestRef.current += 1 }
  }, [localAuthority, importScopeKey, refreshRecovery])

  if (!localAuthority) return null

  const runExport = async () => {
    const requestedScopeKey = importScopeKey
    setBusy('export')
    setError('')
    try {
      const result = await window.api?.barLocal?.catalogueExport?.({ defaultName: 'bar-catalogue' })
      if (result?.cancelled) return
      if (!result?.success) throw new Error(result?.error || 'The workbook was not written.')
      if (importScopeRef.current !== requestedScopeKey) return
      setApplied(null)
      setPreview({ success: true, fileName: result.filePath, rows: [], errors: [`Exported ${result.rows ?? 0} products to ${result.filePath}.`] })
    } catch (cause) {
      if (importScopeRef.current === requestedScopeKey) setError(cause instanceof Error ? cause.message : 'The catalogue could not be exported.')
    } finally {
      if (importScopeRef.current === requestedScopeKey) setBusy('')
    }
  }

  const runPreview = async () => {
    const requestedScopeKey = importScopeKey
    setBusy('preview')
    setError('')
    setApplied(null)
    try {
      const result = await window.api?.barLocal?.catalogueImportPreview?.()
      if (result?.cancelled) return
      if (!result?.success) throw new Error(result?.error || 'The spreadsheet could not be previewed.')
      if (importScopeRef.current !== requestedScopeKey) return
      if (!businessId || !outletId || !actorId
        || !result.preview_id || !result.plan_hash
        || !matchesCurrentImportScope(result.scope, { businessId, outletId, actorId })) {
        throw new Error('The import preview does not match the current verified Bar, outlet and signed-in operator. No rows can be submitted.')
      }
      if ((result.rows || []).some((row) => !row.row_id || !row.operation_id)) {
        throw new Error('The import preview is missing stable row or operation identities. Reopen the app after its catalogue recovery update is installed.')
      }
      setPreview(result)
    } catch (cause) {
      if (importScopeRef.current === requestedScopeKey) setError(cause instanceof Error ? cause.message : 'The spreadsheet could not be previewed.')
    } finally {
      if (importScopeRef.current === requestedScopeKey) setBusy('')
    }
  }

  /** @param {string} batchId */
  const runApply = async (batchId) => {
    if (!recoveryReady || !batchId) return
    const requestedScopeKey = importScopeKey
    setBusy('apply')
    setError('')
    try {
      // Only the batch identity crosses IPC. The main process replays its
      // protected immutable plan and refuses any scope or payload mismatch.
      const result = await window.api?.barLocal?.catalogueImportApply?.({ batch_id: batchId })
      if (!result) throw new Error('The local Bar service did not respond to the import.')
      if (importScopeRef.current !== requestedScopeKey) return
      setApplied(result)
      setPreview(null)
      await refreshRecovery()
    } catch (cause) {
      if (importScopeRef.current === requestedScopeKey) setError(cause instanceof Error ? cause.message : 'The saved catalogue import could not be resolved.')
      // Preserve a clear unknown state until main confirms the saved outcome.
      if (importScopeRef.current === requestedScopeKey) await refreshRecovery()
    } finally {
      if (importScopeRef.current === requestedScopeKey) setBusy('')
    }
  }

  const rows = preview?.rows || []
  const rowErrors = preview?.validation_errors || preview?.errors || []
  const savedRows = Array.isArray(savedBatch?.results) ? savedBatch.results : (Array.isArray(savedBatch?.rows) ? savedBatch.rows : [])
  const savedCounts = countResults(savedRows, savedBatch?.counts || {})
  const previewBatchId = preview?.batch_id || preview?.preview_id || ''
  const hasUnresolvedBatch = Boolean(savedBatch && (savedCounts.unknown > 0 || savedCounts.unattempted > 0 || savedBatch.state === 'pending' || savedBatch.state === 'unknown'))

  /** @param {ApplyRow[]} resultRows @param {ImportCounts} [suppliedCounts] */
  const renderOutcomeGroups = (resultRows, suppliedCounts = {}) => {
    const counts = countResults(resultRows, suppliedCounts)
    const labels = {
      committed: 'Committed',
      refused: 'Refused',
      unknown: 'Unknown outcome',
      unattempted: 'Not attempted'
    }
    return (
      <div className="hpos-help-text" aria-label="Catalogue import row outcomes">
        <div aria-live="polite"><strong>{labels.committed}: {counts.committed}</strong> · <strong>{labels.refused}: {counts.refused}</strong> · <strong>{labels.unknown}: {counts.unknown}</strong> · <strong>{labels.unattempted}: {counts.unattempted}</strong></div>
        {statuses.map((status) => {
          const matching = resultRows.filter((row) => normalizeStatus(row.status || (row.ok ? 'committed' : 'refused')) === status)
          if (!matching.length) return null
          return (
            <section key={status} aria-label={labels[status]}>
              <strong>{labels[status]}</strong>
              <ul>{matching.map((row) => (
                <li key={row.row_id || row.operation_id || `${status}-${row.row_number}`}>
                  Row {row.row_number} · {row.name}{row.error ? `: ${row.error}` : ''}
                </li>
              ))}</ul>
            </section>
          )
        })}
        {counts.committed > 0 && <p>Refresh Products and Stock to see rows confirmed by the local Bar authority.</p>}
        {counts.unknown > 0 && <p role="alert">The saved row may already have committed. Resolve this exact saved operation before starting another import.</p>}
      </div>
    )
  }

  return (
    <section className="hpos-device-panel" aria-label="Catalogue spreadsheet transfer">
      <div className="hpos-section-heading">
        <span><FileSpreadsheet size={18} /></span>
        <div>
          <h2>Catalogue spreadsheet</h2>
          <p>Export the verified local product catalogue, or preview and validate a spreadsheet before creating products through the local Bar authority. Nothing here contacts the cloud.</p>
          <small>The import creates new products and their stock identities with the opening quantity in the sheet. It does not change existing products, prices are exact, and every row is re-validated before it is written.</small>
        </div>
      </div>

      <div className="hpos-device-actions">
        <button type="button" className="hpos-button" onClick={runExport} disabled={busy !== ''}>
          <Download size={16} /> {busy === 'export' ? 'Exporting…' : 'Export products'}
        </button>
        <button type="button" className="hpos-button" onClick={runPreview} disabled={busy !== '' || hasUnresolvedBatch || checkingRecovery}>
          <Upload size={16} /> {busy === 'preview' ? 'Reading…' : 'Choose spreadsheet'}
        </button>
        {rows.length > 0 && (
          <button type="button" className="hpos-button hpos-button-primary" onClick={() => runApply(previewBatchId)} disabled={busy !== '' || !recoveryReady || rowErrors.length > 0 || hasUnresolvedBatch}>
            <RefreshCw size={16} /> {busy === 'apply' ? 'Importing…' : `Import ${rows.length} product${rows.length === 1 ? '' : 's'}`}
          </button>
        )}
        <button type="button" className="hpos-button" onClick={refreshRecovery} disabled={busy !== '' || checkingRecovery}>
          <RefreshCw size={16} /> {checkingRecovery ? 'Checking saved import…' : 'Refresh recovery status'}
        </button>
      </div>

      {error && <p role="alert" className="hpos-help-text" style={{ color: '#b42318' }}>{error}</p>}
      {!recoveryReady && !checkingRecovery && <p role="status" className="hpos-help-text">Import is unavailable until the protected saved-import status can be verified.</p>}

      {(preview?.fileName || preview?.source?.file_name) && (
        <div className="hpos-help-text">
          <p>Previewed {preview.fileName || preview.source?.file_name}{(preview.sheetName || preview.source?.sheet_name) ? ` · sheet “${preview.sheetName || preview.source?.sheet_name}”` : ''}. {rows.length} valid row{rows.length === 1 ? '' : 's'}.</p>
          <p>Business {preview.scope?.business_id} · outlet {preview.scope?.outlet_id || 'not assigned'} · operator {preview.scope?.actor_id}. Plan {preview.preview_id}.</p>
        </div>
      )}

      {rowErrors.length > 0 && (
        <div role="alert" className="hpos-help-text">
          <strong>Fix these rows before importing:</strong>
          <ul>{rowErrors.slice(0, 20).map((message) => <li key={message}>{message}</li>)}</ul>
          {rowErrors.length > 20 && <span>{rowErrors.length - 20} more row problem(s) not shown.</span>}
        </div>
      )}

      {rows.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table className="hpos-table" aria-label="Validated product rows">
            <thead><tr><th>Row</th>{previewColumns.map(([key, label]) => <th key={key}>{label}</th>)}</tr></thead>
            <tbody>{rows.slice(0, 50).map((row) => (
              <tr key={row.row_id || row.operation_id || row.operation_key}>
                <td>{row.row_number}</td>{previewColumns.map(([key]) => {
                  const value = row[key]
                  const display = typeof value === 'boolean' ? (value ? 'Yes' : 'No')
                    : typeof value === 'number' ? value.toFixed(2) : (value ?? '')
                  return <td key={key}>{display}</td>
                })}
              </tr>
            ))}</tbody>
          </table>
          {rows.length > 50 && <p className="hpos-help-text">Showing the first 50 of {rows.length} rows.</p>}
        </div>
      )}

      {savedBatch && (
        <div className="hpos-help-text" aria-label="Saved catalogue import recovery">
          <h3>Saved import recovery</h3>
          <p>Batch {savedBatch.batch_id || savedBatch.preview_id} · business {savedBatch.scope?.business_id || 'verified by the local authority'} · outlet {savedBatch.scope?.outlet_id || 'not assigned'} · operator {savedBatch.scope?.actor_id || 'verified by the local authority'}.</p>
          {renderOutcomeGroups(savedRows, savedBatch.counts)}
          {hasUnresolvedBatch && (
            <button type="button" className="hpos-button hpos-button-primary" onClick={() => runApply(savedBatch.batch_id || savedBatch.preview_id)} disabled={busy !== '' || !recoveryReady}>
              <RefreshCw size={16} /> {busy === 'apply' ? 'Resolving saved import…' : 'Resolve saved import'}
            </button>
          )}
        </div>
      )}

      {applied && renderOutcomeGroups(applied.results || [], applied.counts)}
    </section>
  )
}
