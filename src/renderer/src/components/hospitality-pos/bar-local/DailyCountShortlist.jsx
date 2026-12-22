import { useEffect, useState } from 'react'
import { loadDailyCountShortlist } from './dailyCountShortlist.js'

const labels = {
  'current-value': 'Higher value using recorded unit cost',
  'repeated-variance': 'Differences on multiple count dates',
  'frequent-usage': 'Frequent recorded sale usage',
  rotation: 'Daily rotation'
}

// Mount only for authorized reviewers. Counter entry remains in the existing
// blind count workflow and requires its usual authorization and approval.
export default function DailyCountShortlist({ outletId, actorStaffId }) {
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let current = true
    setResult(null)
    setError('')
    const query = window.api?.barLocal?.query
    if (typeof query !== 'function' || !outletId || !actorStaffId) {
      setError('A verified local reviewer session is required.')
      return () => { current = false }
    }
    let storage = null
    try { storage = window.localStorage } catch { /* Daily persistence is unavailable. */ }
    void loadDailyCountShortlist((name, filters) => query(name, filters), outletId, storage, actorStaffId)
      .then(value => { if (current) setResult(value) })
      .catch(cause => { if (current) setError(cause?.message || 'The daily shortlist could not be verified.') })
    return () => { current = false }
  }, [outletId, actorStaffId, revision])
  return <section className="no-print" aria-label="Daily count shortlist" style={{ margin: '12px 0', padding: 14, border: '1px solid #d7c4ba', borderRadius: 14, background: '#fffdf9' }}>
    <h3>Daily count shortlist</h3>
    <p>Read-only review suggestions. Counting and variance approval remain separate actions.</p>
    {error ? <p role="alert">{error}</p> : !result ? <p role="status">Checking local stock evidence…</p> : <>
      <p>{result.date} · {result.stable ? 'Daily selection' : 'Temporary selection, local storage unavailable'}</p>
      {!result.valueKnown && <p>Recorded stock value is unavailable for ranking.</p>}
      {!result.usageKnown && <p>Sale usage coverage is unavailable for ranking.</p>}
      {result.items.length ? <ul>{result.items.map(item => <li key={item.id}>{item.name} · {item.unit} · {labels[item.reason]}</li>)}</ul>
        : <p>No eligible items in this selection.</p>}
      <small>Open or conflicting visible counts are excluded. Reasons reflect the selection when it was first saved.</small>
    </>}
    <button type="button" onClick={() => setRevision(value => value + 1)}>Refresh shortlist</button>
  </section>
}
