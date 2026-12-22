import React, { useState } from 'react'
import { productMarginPreview } from './productMargin.js'

export default function ProductMarginPreview({ price, currency }) {
  const [cost, setCost] = useState('')
  const [units, setUnits] = useState('')
  const [target, setTarget] = useState('')
  const [basis, setBasis] = useState('')
  const [tax, setTax] = useState('')
  const preview = productMarginPreview({
    landedCost: cost, saleableUnits: units, price, targetPercent: target, taxBasis: basis, taxPercent: tax
  })
  return <details className="hpos-product-margin-preview is-wide">
    <summary>Preview cost and margin</summary>
    <p>Enter comparable landed cost and saleable units. This preview does not change the product price.</p>
    <div onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault() }}>
      <label>Landed cost ({currency}) <input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} /></label>
      <label>Saleable units <input inputMode="decimal" value={units} onChange={(e) => setUnits(e.target.value)} /></label>
      <label>Selling price basis
        <select value={basis} onChange={(e) => setBasis(e.target.value)}>
          <option value="">Select basis</option>
          <option value="exclusive">Tax exclusive</option>
          <option value="inclusive">Tax inclusive</option>
        </select>
      </label>
      {basis === 'inclusive' && <label>Tax rate (%) <input inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} /></label>}
      <label>Target margin (%) <input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} /></label>
    </div>
    <p role="status">{!currency ? 'Set the business currency before calculating a preview.' : preview
      ? `Unit cost ${currency} ${preview.unitCost} · Gross profit ${currency} ${preview.grossProfit} · Margin ${preview.marginPercent}% · Suggested price ${currency} ${preview.suggestedPrice}${preview.effectiveMargin === null ? '' : ` (effective margin ${preview.effectiveMargin}%)`}`
      : 'Enter valid cost, units, price, tax basis and target to calculate a preview.'}</p>
  </details>
}
