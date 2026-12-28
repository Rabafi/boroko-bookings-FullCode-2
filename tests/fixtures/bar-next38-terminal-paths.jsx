// Synthetic mounted UI only. No live authority, terminal or drawer is connected.
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { AuthContext, SettingsContext, AccessContext } from '../../src/renderer/src/app-context.jsx'
import HposTerminal from '../../src/renderer/src/components/hospitality-pos/HposTerminal.jsx'
import HposTillOperatorDialog from '../../src/renderer/src/components/hospitality-pos/HposTillOperatorDialog.jsx'
import HposDrawerClose from '../../src/renderer/src/components/hospitality-pos/HposDrawerClose.jsx'

const ids = {
  business: '11111111-1111-4111-8111-111111111111', outlet: '22222222-2222-4222-8222-222222222222',
  actor: '33333333-3333-4333-8333-333333333333', device: '44444444-4444-4444-8444-444444444444',
  authority: '55555555-5555-4555-8555-555555555555', period: '66666666-6666-4666-8666-666666666666'
}
const scope = { business_id: ids.business, outlet_id: ids.outlet, actor_staff_id: ids.actor,
  device_id: ids.device, authority_id: ids.authority, authority_epoch: 1, role: 'manager' }
const page = data => ({ complete: true, scope, data, unavailable: [], pagination: { has_more: false }, snapshot_watermark: 1 })
const bridge = {
  getStatus: async () => ({ authority_mode: 'bar_local', adapter: { authority: { authority_mode: 'bar_local',
    business_id: ids.business, active_outlet_id: ids.outlet, authority_id: ids.authority, authority_epoch: 1 } } }),
  getCatalogueSnapshot: async () => ({ complete: true, scope }),
  query: async name => name === 'drawer.period' ? page({ period: { id: ids.period, status: 'submitted', version: 1,
    business_date: '2026-01-01', opening_float: '100.00', counted_cash: '125.00' },
    expected: { success: true, expected_cash_drawer: '125.00' }, movements: [], counts: [] }) : page([]),
  command: async () => { throw Error('No writes permitted in this fixture') },
  requestApprovalForCommand: async () => { throw Error('No approvals permitted in this fixture') },
  getOpenIntents: async () => [], retryOperation: async () => { throw Error('No retries permitted') },
  getControlRecovery: async () => null, listDrawerRecovery: async () => [],
  setControlRecovery: async () => { throw Error('No writes permitted') }, clearControlRecovery: async () => { throw Error('No writes permitted') }
}
const outlet = { id: ids.outlet, name: 'Fixture Bar', active: true, is_active: true, cash_model: 'personal_bank' }
const item = { id: '77777777-7777-4777-8777-777777777777', name: 'Fixture Lemonade', category: 'Drinks',
  price: 18, tax_rate: 0, unit: 'each', is_available: true, available: true, stock_method: 'non_stock', depletion_qty: 1 }
const pos = {
  getMenuItems: async () => [item], getMenuStockReadiness: async () => ({ success: true, rows: [{ menu_item_id: item.id, readiness: 'non_stock' }] }),
  getModifierGroups: async () => [], getRecipes: async () => [], getStaff: async () => [], getTabs: async () => [],
  getCurrentShift: async () => ({ id: 'shift-fixture', status: 'open' }), getUnconfirmedPosUsage: async () => ({ usage: {}, orderCount: 0 }),
  getHardwareSettings: async () => ({}), getPaymentTerminalSettings: async () => ({}), getPendingComp: async () => null,
  getPendingPosSubmitAttempt: async () => ({ success: true, resolved: false }), getOpenIntents: async () => [], updateCustomerDisplay: async () => {},
  quoteSale: async ({ items }) => {
    const subtotalCents = items.reduce((sum, entry) => sum + entry.quantity * 1800, 0)
    return { complete: true, data: { shift_id: 'shift-fixture', quote_hash: 'a'.repeat(64),
      quoteVersion: 1, taxMode: 'exclusive', taxInclusive: false, default_tax_rate: '0',
      subtotalCents, grossSubtotalCents: subtotalCents, grossDiscountCents: 0, netDiscountCents: 0,
      discountCents: 0, promotionDiscountCents: 0, taxCents: 0, tipCents: 0, totalCents: subtotalCents,
      manualDiscountCents: 0, lines: items.map(entry => ({ menu_item_id: entry.menu_item_id, quantity: entry.quantity })) } }
  },
  createOrder: async () => { throw Error('Synthetic response lost') }
}
const outlets = { getAll: async () => [outlet] }
window.__tillApi = { pos, inventory: {}, outlets }
window.api = { barLocal: bridge, pos, inventory: {}, outlets }
const user = { id: ids.actor, name: 'Fixture staff', role: 'owner', lodge_id: ids.business, localAuthority: true }
const settings = { id: ids.business, lodge_id: ids.business, outlet_id: ids.outlet, device_id: ids.device,
  authority_mode: 'bar_local', hospitality_mode: 'bar_only', currency: 'BWP' }

function OperatorFixture() {
  const [staffId, setStaffId] = useState('')
  const [pin, setPin] = useState('')
  const [active, setActive] = useState(false)
  return active ? <output data-bench-result="operator">Fixture operator active</output> :
    <HposTillOperatorDialog staff={[{ id: 'fixture-b', name: 'Fixture operator', has_pin: true }]}
      activeStaffIds={['fixture-b']} staffId={staffId} pin={pin} busy={false} onStaff={setStaffId} onPin={setPin}
      onConfirm={() => setActive(true)} onClose={() => {}} />
}
function CloseFixture() {
  const [open, setOpen] = useState(false)
  return open ? <HposDrawerClose outletId={ids.outlet} /> :
    <button type="button" onClick={() => setOpen(true)}>Show close preview</button>
}
function Fixture() {
  const mode = new URLSearchParams(location.search).get('mode')
  return <MemoryRouter><AuthContext.Provider value={{ user }}><SettingsContext.Provider value={{ settings }}>
    <AccessContext.Provider value={{ capabilities: {}, allowedOutletIds: null, entitlement: {
      product_id: 'hospitality-pos', commercial_package_key: 'bar_pos', enterprise_addons: [], lodge_id: ids.business } }}>
      {mode === 'operator' ? <OperatorFixture /> : mode === 'close' ? <CloseFixture /> : <HposTerminal />}
    </AccessContext.Provider>
  </SettingsContext.Provider></AuthContext.Provider></MemoryRouter>
}
createRoot(document.getElementById('root')).render(<Fixture />)
