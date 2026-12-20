// @ts-check
import { useEffect, useMemo, useState } from 'react'
import { centsToMoney, denominationRows, parseDenominationCounts } from './bar-local/tenderMath.js'

/**
 * Blind denomination counting for My Cash-up (W08). Counts live in the
 * parent when controlled (`counts`/`onCountsChange`), so switching the
 * count mode away and back preserves the draft instead of discarding
 * it; the parent receives the exact total in cents (or null when
 * untouched/invalid) and submits it through the existing counted-cash
 * field. Expected drawer totals are never passed in, so the count stays
 * blind. Currencies without a reviewed preset render nothing and the
 * manual total entry remains the fallback.
 * @param {{currency:string, disabled?:boolean, onTotalCents:(totalCents:number|null)=>void, counts?: string[]|null, onCountsChange?:(counts:string[])=>void}} props
 */
export default function DenominationCountInput({ currency, disabled = false, onTotalCents, counts: controlledCounts = null, onCountsChange = null }) {
  const presets = useMemo(() => denominationRows(currency), [currency])
  const [internalCounts, setInternalCounts] = useState(() => presets.map((row) => row.countText))
  const counts = Array.isArray(controlledCounts) ? controlledCounts : internalCounts
  const setCounts = (next) => {
    const nextCounts = typeof next === 'function' ? next(counts) : next
    setInternalCounts(nextCounts)
    if (onCountsChange) onCountsChange(nextCounts)
  }
  const [history, setHistory] = useState([])
  if (presets.length === 0) return null

  const applyCounts = (nextCounts) => {
    setHistory((current) => [...current.slice(-19), counts])
    setCounts(nextCounts)
    const parsed = parseDenominationCounts(presets.map((row, index) => ({
      denominationCents: row.denominationCents,
      countText: nextCounts[index] ?? ''
    })))
    if (!parsed.ok) {
      onTotalCents(null)
      return parsed
    }
    const touched = nextCounts.some((text) => String(text || '').trim() !== '')
    onTotalCents(touched ? parsed.totalCents : null)
    return parsed
  }

  const parsed = parseDenominationCounts(presets.map((row, index) => ({
    denominationCents: row.denominationCents,
    countText: counts[index] ?? ''
  })))
  // Re-emit on mount/controlled change so switching count modes away and
  // back (which unmounts this input) restores the parent total from the
  // preserved counts instead of stranding a visible-but-unsubmittable sum.
  // Explicit zero rows count as touched, so a confirmed zero submits as 0.
  useEffect(() => {
    const touched = counts.some((text) => String(text || '').trim() !== '')
    if (!touched || !parsed.ok) { onTotalCents(null); return }
    onTotalCents(parsed.totalCents)
    // parsed is derived from counts+presets; onTotalCents identity is unstable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counts, presets])
  const populated = counts.some((text) => String(text || '').trim() !== '')

  return <div className="hpos-denom-count">
    <div className="hpos-denom-count-rows">
      {presets.map((row, index) => {
        const countValue = /^\d+$/.test(String(counts[index] || '').trim()) ? Number(counts[index]) : 0
        const invalid = !parsed.ok && String(counts[index] || '').trim() !== '' && !/^\d+$/.test(String(counts[index]).trim())
        return <label key={row.denominationCents} className="hpos-denom-row">
          <span>{currency} {centsToMoney(row.denominationCents)}</span>
          <input
            aria-label={`Count of ${centsToMoney(row.denominationCents)} notes`}
            inputMode="numeric"
            value={counts[index] ?? ''}
            disabled={disabled}
            onChange={(event) => {
              const next = [...counts]
              next[index] = event.target.value.slice(0, 9)
              applyCounts(next)
            }}
            placeholder="0"
            aria-invalid={invalid || undefined}
          />
          <span>{Number.isSafeInteger(countValue) && countValue > 0 ? centsToMoney(row.denominationCents * countValue) : ''}</span>
        </label>
      })}
    </div>
    {!parsed.ok && <p className="hpos-denom-error" role="alert">{parsed.error}</p>}
    {parsed.ok && populated && <p className="hpos-denom-total">Counted cash: {currency} {centsToMoney(parsed.totalCents)}</p>}
    <div className="hpos-denom-actions">
      <button type="button" disabled={disabled || history.length === 0} onClick={() => {
        const previous = history[history.length - 1]
        if (!previous) return
        setHistory((current) => current.slice(0, -1))
        setCounts(previous)
        const restored = parseDenominationCounts(presets.map((row, index) => ({
          denominationCents: row.denominationCents,
          countText: previous[index] ?? ''
        })))
        onTotalCents(restored.ok && previous.some((text) => String(text || '').trim() !== '') ? restored.totalCents : null)
      }}>Undo</button>
      <button type="button" disabled={disabled || !populated} onClick={() => {
        if (window.confirm('Clear all denomination counts?')) applyCounts(presets.map(() => ''))
      }}>Clear counts</button>
    </div>
  </div>
}
