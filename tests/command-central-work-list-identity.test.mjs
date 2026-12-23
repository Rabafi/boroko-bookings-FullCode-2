import test from 'node:test'
import assert from 'node:assert/strict'
import { buildWorkList } from '../src/renderer/src/components/command-central/workList.js'

test('namesakes without stable identifiers cannot inherit issue state or merge', () => {
  const data = {
    failed_devices: [
      { lodge_id: 'company-1', device_id: 'device-1', lodge_name: 'Same', failed_queue_count: 1 },
      { lodge_id: 'company-2', device_id: 'device-1', lodge_name: 'Same', failed_queue_count: 1 },
      { lodge_name: 'Same', device_id: 'device-1', failed_queue_count: 1 },
      { lodge_id: 'company-1', client_type: 'desktop', failed_queue_count: 1 }
    ],
    urgent_tickets: [
      { id: 'ticket-1', title: 'Same', status: 'open' }, { id: 'ticket-2', title: 'Same', status: 'open' },
      { title: 'Same', company_name: 'Same', status: 'open' }, { title: 'Same', company_name: 'Same', status: 'open' }
    ],
    overdue_bookings: [{ id: 'booking-1', booking_number: '007' }, { booking_number: '007', lodge_name: 'Same' }],
    lead_followups: [{ id: 'lead-1', stage: 'new' }, { contact_name: 'Same', lodge_name: 'Same', stage: 'new' }],
    trials_ending: [{ id: 'company-1', lodge_name: 'Same' }, { lodge_name: 'Same' }]
  }
  const result = buildWorkList({ data, now: 1000, states: [{ issue_id: 'urgent_tickets:Same|Same', status: 'resolved' }] })
  assert.equal(result.items.length, 7)
  assert.equal(result.snoozedItems.length, 0)
  assert.deepEqual(result.incompleteSources.map(s => [s.key, s.skippedRows]), [
    ['failed_devices', 2], ['urgent_tickets', 2], ['overdue_bookings', 1], ['lead_followups', 1], ['trials_ending', 1]
  ])
  for (const source of result.incompleteSources) assert.equal(result.countsBySource[source.key], null)
  assert.deepEqual(result.items.filter(i => i.sourceKey === 'failed_devices').map(i => i.id).sort(), [
    'failed_devices:company-1|device-1', 'failed_devices:company-2|device-1'
  ])
})

test('stable aliases and legacy rows remain usable, malformed identities are quarantined', () => {
  const result = buildWorkList({ data: {
    failed_devices: [], urgent_tickets: [{ entity_id: 'ticket-1', status: 'open' },
      { id: { bogus: true }, status: 'open' }, { id: 'a|b', status: 'open' }, { status: 'closed' }],
    overdue_bookings: [{ booking_id: 'booking-1' }],
    lead_followups: [{ lead_id: 'lead-1', stage: 'new' }],
    trials_ending: [{ lodge_id: 'company-1' }]
  } })
  assert.deepEqual(result.items.map(i => i.entityId).sort(), ['booking-1', 'company-1', 'lead-1', 'ticket-1'])
  assert.deepEqual(result.incompleteSources.map(s => [s.key, s.skippedRows]), [['urgent_tickets', 2]])
  assert.equal(result.countsBySource.overdue_bookings, 1)
})
