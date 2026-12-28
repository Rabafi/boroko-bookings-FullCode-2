import { useEffect, useRef, useState } from 'react'
import { CALENDAR_DAYS, calendarSpecFromEditor, createCalendarPublisher, formatCalendarIntervals } from './tradingCalendarEditor.js'
import './tradingCalendarSettings.css'

const initial = () => ({
  effective: new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10),
  zone: '', boundary: '04:00', weekly: Array(7).fill(''), exceptions: [], reason: ''
})
const clock = minutes => String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')

function HoursEditor({ label, value, onChange, onCopy }) {
  const previous = useRef('09:00-17:00')
  const ranges = value ? value.split(',').map(part => part.trim().split('-')) : []
  const update = next => onChange(next.map(pair => pair.join('-')).join(', '))
  return <div className="bar-hours-row">
    <label className="bar-hours-toggle"><input type="checkbox" checked={Boolean(value)} onChange={event => {
      if (!event.target.checked) { previous.current = value || previous.current; onChange('') }
      else onChange(previous.current || '09:00-17:00')
    }} /> <strong>{label}</strong><span>{value ? 'Open' : 'Closed'}</span></label>
    <div className="bar-hours-ranges">{ranges.map((pair, index) => <div className="bar-hours-range" key={index}>
      <label><span>Opens</span><input type="time" value={pair[0] || ''} onChange={event => update(ranges.map((r, i) => i === index ? [event.target.value, r[1] || ''] : r))} /></label>
      <label><span>Closes</span><input type="time" value={pair[1] || ''} onChange={event => update(ranges.map((r, i) => i === index ? [r[0] || '', event.target.value] : r))} /></label>
      {ranges.length > 1 && <button type="button" onClick={() => update(ranges.filter((_, i) => i !== index))}>Remove interval</button>}
    </div>)}
      {value && <div className="bar-hours-actions">
        {ranges.length < 4 && <button type="button" onClick={() => update([...ranges, ['18:00', '22:00']])}>Add interval</button>}
        {onCopy && <button type="button" onClick={onCopy}>Copy to all days</button>}
      </div>}
    </div>
  </div>
}

// Mounted only for a local owner. The service also checks owner, scope and
// the current Stock Pro preference on every read and write.
export default function TradingCalendarSettings({ businessId, outletId, staffId }) {
  const [editor, setEditor] = useState(initial)
  const [version, setVersion] = useState(null)
  const [preview, setPreview] = useState(null)
  const [pending, setPending] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [revision, setRevision] = useState(0)
  const publisher = useRef(null)

  useEffect(() => {
    let current = true
    setVersion(null); setPreview(null); setMessage('')
    try {
      const bridge = window.api?.barLocal
      publisher.current = createCalendarPublisher(bridge, { businessId, outletId, staffId }, localStorage)
      setPending(Boolean(publisher.current.pending()))
      void bridge.query('settings.trading_calendar', { outlet_id: outletId }).then(result => {
        if (!current) return
        const scope = result?.scope, data = result?.data
        if (result?.complete !== true || result?.pagination?.has_more !== false || result?.unavailable?.length
          || scope?.business_id !== businessId || scope?.outlet_id !== outletId
          || scope?.actor_staff_id !== staffId || scope?.role !== 'owner'
          || !Number.isSafeInteger(data?.version) || data.version < 0
          || (data.version > 0 && data.latest?.version !== data.version)) {
          throw new Error('The local calendar could not be verified for this owner and outlet.')
        }
        const latest = data.latest
        setVersion(data.version)
        setEditor(latest ? {
          effective: latest.effective_from, zone: latest.time_zone, boundary: clock(latest.boundary_minute),
          weekly: latest.weekly.map(day => formatCalendarIntervals(day, latest.boundary_minute)),
          exceptions: latest.exceptions.map(row => ({ date: row.date, hours: formatCalendarIntervals(row.intervals, latest.boundary_minute) })),
          reason: ''
        } : initial())
      }).catch(error => { if (current) setMessage(error?.message || 'Enable Stock & Purchasing Pro and refresh the local calendar.') })
    } catch (error) { setMessage(error?.message || 'The calendar is unavailable.') }
    return () => { current = false; publisher.current = null }
  }, [businessId, outletId, staffId, revision])

  function edit(change) { setEditor(previous => ({ ...previous, ...change })); setPreview(null); setMessage('') }
  function review() {
    try { setPreview(calendarSpecFromEditor(editor, version)); setMessage('') }
    catch (error) { setPreview(null); setMessage(error.message) }
  }
  async function submit(retry) {
    if (!publisher.current || busy || (!retry && !preview)) return
    setBusy(true); setMessage('')
    try {
      if (retry) await publisher.current.retry()
      else await publisher.current.save(preview)
      setPreview(null); setMessage('Calendar revision saved locally. It applies from its effective date.')
      setRevision(value => value + 1)
    } catch (error) { setMessage(error?.message || 'The outcome is uncertain. Retry the saved request.') }
    finally {
      try { setPending(Boolean(publisher.current?.pending())) } catch { setPending(true) }
      setBusy(false)
    }
  }
  const locked = busy || pending
  return <section className="bar-hours-settings no-print" aria-label="Outlet trading calendar">
    <h2>Outlet trading calendar</h2>
    <p>Set planned trading hours for this outlet. These hours do not prove that service opened or that stock was available.</p>
    {message && <p role="status">{message}</p>}
    {version === null && <button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}>Refresh calendar</button>}
    {version !== null && <>
      <p>Changes must start more than two days ahead and cannot precede an already scheduled revision.</p>
      <details><summary>Calendar version</summary><p>Latest scheduled revision {version}</p></details>
      <fieldset disabled={locked}>
        <legend>Schedule</legend>
        <label>Effective date <input type="date" value={editor.effective} onChange={e => edit({ effective: e.target.value })} /></label>
        <details><summary>Time zone and service-day boundary</summary>
          <label>Time zone <input value={editor.zone} placeholder="Africa/Gaborone" onChange={e => edit({ zone: e.target.value })} /></label>
          <label>Service-day boundary <input type="time" value={editor.boundary} onChange={e => edit({ boundary: e.target.value })} /></label>
        </details>
        <p>Set opening and closing times for each day. Overnight hours must end before the next service-day boundary.</p>
        {CALENDAR_DAYS.map((day, index) => <HoursEditor key={day} label={day} value={editor.weekly[index]}
          onChange={value => edit({ weekly: editor.weekly.map((hours, i) => i === index ? value : hours) })}
          onCopy={() => edit({ weekly: Array(7).fill(editor.weekly[index]) })} />)}
        <h3>Dated exceptions</h3>
        {editor.exceptions.map((row, index) => <div key={index}>
          <label>Business date <input type="date" value={row.date} onChange={e => edit({ exceptions: editor.exceptions.map((r, i) => i === index ? { ...r, date: e.target.value } : r) })} /></label>
          <HoursEditor label="Exception hours" value={row.hours} onChange={hours => edit({ exceptions: editor.exceptions.map((r, i) => i === index ? { ...r, hours } : r) })} />
          <button type="button" onClick={() => edit({ exceptions: editor.exceptions.filter((_, i) => i !== index) })}>Remove exception</button>
        </div>)}
        <button type="button" disabled={editor.exceptions.length >= 64} onClick={() => edit({ exceptions: [...editor.exceptions, { date: '', hours: '' }] })}>Add exception</button>
        <label className="block">Reason for change <textarea maxLength={500} value={editor.reason} onChange={e => edit({ reason: e.target.value })} /></label>
        <button type="button" onClick={review}>Preview calendar</button>
      </fieldset>
      {preview && !pending && <div aria-label="Calendar preview">
        <h3>Review before saving</h3>
        <p>From {preview.effective_from} · {preview.time_zone} · boundary {clock(preview.boundary_minute)}</p>
        <ul>{CALENDAR_DAYS.map((day, i) => <li key={day}>{day} · {formatCalendarIntervals(preview.weekly[i], preview.boundary_minute) || 'Closed'}</li>)}</ul>
        {preview.exceptions.map(row => <p key={row.date}>{row.date} · {formatCalendarIntervals(row.intervals, preview.boundary_minute) || 'Closed'}</p>)}
        <p>Reason: {preview.reason}</p>
        <button type="button" disabled={busy} onClick={() => void submit(false)}>Save reviewed calendar</button>
      </div>}
      {pending && <button type="button" disabled={busy} onClick={() => void submit(true)}>Retry saved calendar request</button>}
      <button type="button" disabled={locked} onClick={() => setRevision(value => value + 1)}>Refresh calendar</button>
    </>}
  </section>
}
