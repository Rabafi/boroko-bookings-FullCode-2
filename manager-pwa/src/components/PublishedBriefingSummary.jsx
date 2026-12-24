// @ts-check
import { formatBriefingCents } from '../lib/publishedBriefing'

/** @param {{projection:NonNullable<ReturnType<typeof import('../lib/publishedBriefing').parsePublishedBriefing>>, stale:boolean}} props */
export default function PublishedBriefingSummary({ projection, stale }) {
  const s = projection.snapshot
  const amount = (/** @type {number} */ cents) => `${s.currency} ${formatBriefingCents(cents)}`
  return <div className="mt-2 space-y-1 text-sm text-slate-700">
    <p>{amount(s.amounts.net_recorded_sales)} net recorded sales · {s.count} completed sales</p>
    <p>Returns {amount(s.amounts.returns)} · Tax {amount(s.amounts.tax)} · Tips {amount(s.amounts.tips)}</p>
    <p>Average completed sale (gross) {s.average_cents === null ? 'Unavailable' : amount(s.average_cents)}</p>
    {s.comparison && <>
      <p>Four comparable weekdays · Median {amount(s.comparison.medianCents)} · Change {amount(s.comparison.deltaCents)}
        {' · '}{s.comparison.percentBps === null ? 'Percentage unavailable' : `${formatBriefingCents(s.comparison.percentBps)}%`}</p>
      <details>
        <summary>Comparable dates</summary>
        <ul>{s.comparison.days.map(day => <li key={day.date}>{day.date} · {amount(day.netCents)} net recorded sales</li>)}</ul>
      </details>
    </>}
    <p className="text-xs">Revision {s.revision} · {s.timezone} · Published {new Date(s.published_at).toLocaleString()}</p>
    <p className={stale ? 'text-xs text-amber-900' : 'text-xs text-slate-500'}>{stale ? 'Saved copy · Last received' : 'Received'} {new Date(projection.received_at).toLocaleString()}</p>
    {s.version === 2 && s.expense && s.profit && <>
      {s.coverage.expense
        ? <p>Posted expenses {amount(s.expense.expense_total_cents)} · {s.expense.posted_document_count} documents</p>
        : <p>Posted expenses unavailable.</p>}
      {s.coverage.profit
        ? <p>Net revenue {amount(s.profit.revenue_cents)} · COGS {amount(s.profit.cost_of_goods_sold_cents)} · Gross profit {amount(s.profit.gross_profit_cents)}</p>
        : <p>Gross profit unavailable.</p>}
      {s.coverage.product_profit && s.profit.products.length > 0 && <details>
        <summary>Verified product profit</summary>
        <ul>{s.profit.products.map(product => <li key={product.product_id}>{product.name} · Revenue {amount(product.revenue_cents)}
          {' · '}COGS {amount(product.cost_of_goods_sold_cents)} · Gross profit {amount(product.gross_profit_cents)}</li>)}</ul>
      </details>}
      {s.coverage.profit && !s.coverage.product_profit && <p>Product profit unavailable.</p>}
    </>}
    <p className="text-xs text-slate-500">{s.version === 1 ? 'Expenses and profit are excluded. ' : ''}Comparison requires verified closed-shift coverage.</p>
  </div>
}
