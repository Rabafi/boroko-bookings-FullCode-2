import React from 'react'
import './barTodayOverview.css'

const statusText = section => !section ? 'Loading…' : section.state === 'denied' ? 'Access required'
  : section.state !== 'ok' ? 'Unavailable' : null

export default function BarTodayOverview({ sales, trading, sharedDrawer, recommended, onRefresh, refreshing, onReviewSales }) {
  const shift = trading?.shift, drawer = trading?.drawer, staff = trading?.staff, attendance = trading?.attendance
  const onDuty = attendance?.state === 'ok'
  const people = onDuty ? attendance : staff
  const metrics = [
    { label: 'Recorded sales', value: sales?.state === 'ok' ? `${sales.value.currency} ${(sales.value.amounts.net_recorded_sales / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : sales?.state === 'failed' ? 'Unavailable' : sales?.state === 'denied' ? 'Access required' : 'Loading…', detail: sales?.state === 'ok' ? `${sales.value.count ? `${sales.value.count} completed sale(s)` : 'No completed sales today'} · after returns, including tax and tips` : 'Current outlet business day' },
    { label: 'My Till shift', value: statusText(shift) || (shift.value === 'open' ? 'Open' : 'Closed'), detail: 'Signed-in operator' },
    { label: sharedDrawer ? 'Shared drawer' : 'Cash handling', value: sharedDrawer ? statusText(drawer) || ({ open: 'Open', closed: 'Closed', submitted: 'Awaiting review', approved: 'Approved', rejected: 'Returned' }[drawer.value] || 'Unavailable') : 'Personal till', detail: sharedDrawer ? 'Current outlet' : 'Opening float belongs to the Till shift' },
    { label: onDuty ? 'Staff on duty' : 'Staff with open Tills', value: statusText(people) || (people.value.length ? people.value.join(', ') : 'None recorded'), detail: onDuty ? 'Open attendance at this outlet' : 'Verified open Till shifts only' },
  ]
  return <div className="bar-today-overview">
    <header><div><p className="bar-today-eyebrow">Outlet overview</p><h2>Today</h2>
      <p>{sales?.state === 'ok' ? `Business date · ${sales.value.businessDate} · ${sales.value.timezone}` : 'Current outlet business day'}</p></div>
      <button type="button" className="bar-today-secondary" onClick={onRefresh} disabled={refreshing}>{refreshing ? 'Refreshing…' : 'Refresh'}</button></header>
    <div className="bar-today-metrics">{metrics.map(metric => <article key={metric.label}>
      <h3>{metric.label}</h3><strong>{metric.value}</strong><p>{metric.detail}</p>
      {metric.label === 'Recorded sales' && sales?.state === 'ok' && onReviewSales && <button type="button" className="bar-today-inline" onClick={onReviewSales}>Review sales</button>}
    </article>)}</div>
    <div className="bar-today-recommendation"><div><p className="bar-today-eyebrow">Recommended next action</p>
      <strong>{recommended?.label || 'No verified action to recommend yet'}</strong>
      {recommended?.reason && <p>{recommended.reason}</p>}</div>
      {recommended && <button type="button" className="bar-today-primary" onClick={recommended.run}>{recommended.button || 'Review'}</button>}
    </div>
  </div>
}
