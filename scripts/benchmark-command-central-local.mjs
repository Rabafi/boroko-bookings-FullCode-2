// Synthetic selector and cache costs. Browser paint and hosted reads are excluded.
import { performance } from 'node:perf_hooks'
import os from 'node:os'
import assert from 'node:assert/strict'
import { buildWorkList } from '../src/renderer/src/components/command-central/workList.js'

const now = Date.parse('2026-12-22T12:00:00Z')
const customers = Array.from({ length: 10000 }, (_, i) => ({
  id: 'business-' + i, lodge_id: 'business-' + i, lodge_name: 'Synthetic company ' + (i % 100), device_id: 'device-' + i,
  failed_queue_count: 1, issue_type: i % 5 ? 'sync_failure' : 'mismatch',
  reported_at: '2026-12-22T11:00:00Z'
}))
const events = Array.from({ length: 1000 }, (_, i) => ({
  id: 'ticket-' + i, company_id: customers[i].id, company_name: customers[i].lodge_name,
  title: 'Synthetic case ' + i, status: 'open', priority: i % 3 ? 'normal' : 'urgent'
}))
const data = { failed_devices: customers, urgent_tickets: events, overdue_bookings: [], lead_followups: [], trials_ending: [] }
const cache = JSON.stringify(data)
const list = buildWorkList({ data, now })
assert.equal(list.totalLive, 11000)
assert.equal(new Set(list.items.map((item) => item.id)).size, 11000)
const denied = buildWorkList({ data, now, loadFailed: true })
assert.equal(denied.unavailableSources.length, 5)
assert.equal(denied.countsBySource.failed_devices, null)

function measure(name, operation) {
  const sample = () => { const start = performance.now(); operation(); return performance.now() - start }
  const firstMs = sample()
  for (let i = 0; i < 5; i++) operation()
  const warm = Array.from({ length: 30 }, sample).sort((a, b) => a - b)
  return { name, firstMs, warmSamples: 30, p50Ms: warm[14], p95Ms: warm[28] }
}
console.log(JSON.stringify({
  scope: 'Synthetic local selector and cache only. Browser paint, IPC and network excluded.',
  host: { platform: os.platform(), release: os.release(), cpu: os.cpus()[0]?.model, node: process.version },
  customers: customers.length, events: events.length,
  results: [
    measure('work-list', () => buildWorkList({ data, now })),
    measure('cache-parse', () => JSON.parse(cache)),
    measure('cached-work-list', () => buildWorkList({ data: JSON.parse(cache), now })),
    measure('denied-source', () => buildWorkList({ data, now, loadFailed: true }))
  ]
}, null, 2))
