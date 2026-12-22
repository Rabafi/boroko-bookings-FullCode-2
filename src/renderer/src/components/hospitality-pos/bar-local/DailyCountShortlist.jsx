import { useEffect, useRef, useState } from 'react'
import { ErrorNotice } from '../../shared/ErrorNotice'
import { loadDailyCountShortlist } from './dailyCountShortlist.js'

const labels = {
  'current-value': 'Higher value using recorded unit cost',
  'repeated-variance': 'Differences on multiple count dates',
  'frequent-usage': 'Frequent recorded sale usage',
  rotation: 'Daily rotation'
}
const statusLabels = { open: 'Awaiting count', pending: 'Awaiting variance review', conflict: 'Recount required',
  no_variance: 'Count recorded', applied: 'Variance reviewed', unavailable: 'Item unavailable' }

function SelectionEvidence({ evidence }) {
  if (!evidence) return <p>Original selection evidence is unavailable for this saved job.</p>
  return <details>
    <summary>Original selection evidence</summary>
    <p>Saved {new Date(evidence.captured_at).toLocaleString()} · Source revision {evidence.source_revision} · {evidence.time_zone}</p>
    <p>Recorded balance {evidence.balance_quantity} · Stock version {evidence.balance_version}</p>
    {evidence.unit_cost === null ? <p>Recorded unit cost was unavailable.</p> : <p>
      Unit cost {evidence.currency} {evidence.unit_cost} · Recorded value {evidence.currency} {evidence.recorded_value}
      {' '}· Movement {evidence.cost_movement_id} · Operation {evidence.cost_operation_id}
    </p>}
    <p>Variance dates in 45 days {evidence.variance_days} · Sale usage operations in 45 days {evidence.usage_operations}
      {' '}· Last recorded count {evidence.last_count_date || 'Unavailable'}</p>
    {evidence.variance_sources.length > 0 && <ul>{evidence.variance_sources.map(source =>
      <li key={source.count_id}>Count {source.count_id} · {new Date(source.created_at).toLocaleString()}</li>)}</ul>}
    {evidence.usage_sources.length > 0 && <ul>{evidence.usage_sources.map(source =>
      <li key={source.movement_id}>Movement {source.movement_id} · Operation {source.operation_id}
        {' '}· {new Date(source.created_at).toLocaleString()}</li>)}</ul>}
    <small>Source lists show up to ten recent records each.</small>
  </details>
}

// Reviewer-only projection. Blind sheets and count approval retain their own contracts.
export default function DailyCountShortlist({ outletId, actorStaffId, canManageSettings = false, onPendingChange }) {
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [limit, setLimit] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(null)
  const hasPending = Boolean(pending.current)
  useEffect(() => { onPendingChange?.(hasPending) }, [hasPending, onPendingChange])
  useEffect(() => () => { onPendingChange?.(false) }, [onPendingChange])
  useEffect(() => {
    let current = true
    setResult(null); setError('')
    const query = window.api?.barLocal?.query
    if (typeof query !== 'function' || !outletId || !actorStaffId) {
      setError('A verified local reviewer session is required.')
      return () => { current = false }
    }
    void loadDailyCountShortlist((name, filters) => query(name, filters), outletId, null, actorStaffId)
      .then(value => { if (current) { setResult(value); if (!pending.current) setLimit(String(value.configuredLimit)) } })
      .catch(cause => { if (current) setError(cause?.message || 'The daily plan could not be verified.') })
    return () => { current = false }
  }, [outletId, actorStaffId, revision])
  const save = async () => {
    if (!canManageSettings || !result || busy || !/^(?:[1-9]|10)$/.test(limit)) return
    if (!pending.current) pending.current = { command: 'settings.update', operation_id: crypto.randomUUID(),
      payload: { key: 'daily_count_limit', value: Number(limit), expected_version: result.settingVersion } }
    setBusy(true); setError('')
    try {
      const response = await window.api.barLocal.command(pending.current)
      if (response?.ok === true) { pending.current = null; setRevision(value => value + 1) }
      else if (response?.outcome === 'refused') { pending.current = null; setError(response.error?.message || 'The setting was refused. Refresh and review it.') }
      else setError('The setting outcome is unknown. Retry the same saved operation.')
    } catch { setError('The setting outcome is unknown. Retry the same saved operation.') }
    finally { setBusy(false) }
  }
  return <section className="no-print" aria-label="Daily count shortlist" style={{ margin: '12px 0', padding: 14, border: '1px solid #d7c4ba', borderRadius: 14, background: '#fffdf9' }}>
    <h3>Daily count shortlist</h3>
    <p>Review the saved daily selection. Use the blank count sheet for physical counts and the variance review for adjustments.</p>
    {error && <ErrorNotice>{error}</ErrorNotice>}
    {!result && !error ? <p role="status">Checking the local daily plan…</p> : result && <>
      <p>{result.date} · Saved daily selection</p>
      {result.items.length ? <ul>{result.items.map(item => <li key={item.id}>
        {item.name} · {item.unit} · {item.reason ? labels[item.reason] + ' · ' : ''}{statusLabels[item.status]}
        {item.countId && <SelectionEvidence evidence={item.evidence} />}
      </li>)}</ul>
        : <p>No eligible items were selected.</p>}
      <small>Reasons reflect the original selection. Count and approval remain separate actions.</small>
      {canManageSettings && <form onSubmit={event => { event.preventDefault(); void save() }}>
        <label>Daily count limit for future plans <input type="number" min="1" max="10" step="1" value={limit}
          disabled={busy || Boolean(pending.current)} onChange={event => setLimit(event.target.value)} /></label>{' '}
        <button type="submit" disabled={busy || (!pending.current && limit === String(result.configuredLimit))}>
          {pending.current ? 'Retry saved setting' : 'Save limit'}</button>
      </form>}
    </>}
    <button type="button" disabled={busy || Boolean(pending.current)} onClick={() => setRevision(value => value + 1)}>Refresh shortlist</button>
  </section>
}
