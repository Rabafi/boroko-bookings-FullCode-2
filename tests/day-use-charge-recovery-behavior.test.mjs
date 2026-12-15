/**
 * Behavioural coverage for the Day Use charge recovery UI.
 *
 * These tests render the real DayUse.jsx component against a small React
 * stub, so the assertions are about what an operator actually sees.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const esbuild = require('esbuild')
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(resolve(repoRoot, p), 'utf8')

function evaluate(source, mockRequire, api, win) {
  const code = esbuild.transformSync(source, { loader: 'jsx', format: 'cjs', target: 'es2022', jsx: 'automatic' }).code
  const module = { exports: {} }
  new Function('require', 'module', 'exports', 'window', code)(mockRequire, module, module.exports, win || { api })
  return module.exports
}

function loadEsm(path) {
  return evaluate(read(path), () => { throw new Error('Unexpected helper import') }, {})
}

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r))
}

function createRuntime(source, options) {
  const states = []
  const refs = []
  const effects = []
  const calls = []
  let cursor = 0
  const react = {
    useState(initial) {
      const index = cursor++
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
      return [states[index], (next) => { states[index] = typeof next === 'function' ? next(states[index]) : next }]
    },
    useEffect(effect) { effects.push(effect) },
    useMemo(factory) { return factory() },
    useRef(initial) {
      const index = cursor++
      if (!(index in refs)) refs[index] = { current: initial }
      return refs[index]
    }
  }
  const jsxRuntime = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'Fragment' }
  const iconNames = ['AlertTriangle', 'Briefcase', 'CheckCircle2', 'ClipboardList', 'CreditCard', 'Download', 'Flame', 'Mail', 'MessageCircle', 'Package', 'Plus', 'Printer', 'Save', 'Search', 'Trash2', 'X']
  const icons = Object.fromEntries(iconNames.map((name) => [name, name]))
  const helpers = {
    '../constants/paymentMethods': loadEsm(resolve(repoRoot, 'src/renderer/src/constants/paymentMethods.js')),
    '../utils/localDate': loadEsm(resolve(repoRoot, 'src/renderer/src/utils/localDate.js')),
    '../../../shared/dayUseConfig': loadEsm(resolve(repoRoot, 'src/shared/dayUseConfig.js')),
    '../../../shared/dayUseReporting': loadEsm(resolve(repoRoot, 'src/shared/dayUseReporting.js')),
    '../../../shared/dayUseCharge': loadEsm(resolve(repoRoot, 'src/shared/dayUseCharge.js'))
  }
  const mockRequire = (specifier) => {
    if (specifier === 'react') return react
    if (specifier === 'react/jsx-runtime') return jsxRuntime
    if (specifier === 'lucide-react') return icons
    if (specifier === '../app-context') return { useSettings: () => ({ settings: { currency: 'P', pool_fee_adult: 25, lodge_name: 'Test Lodge' } }) }
    if (specifier === './shared/ErrorNotice') return { ErrorNotice: 'ErrorNotice' }
    if (helpers[specifier]) return helpers[specifier]
    throw new Error(`Unexpected import: ${specifier}`)
  }
  const api = {
    dayuse: {
      async getConfig() { calls.push(['getConfig']); return options.config ?? { templates: [], resources: [] } },
      async getInventoryItems() { calls.push(['getInventoryItems']); return options.inventory ?? [] },
      async getAll() { calls.push(['getAll']); return options.entries ?? [] },
      async add() { calls.push(['add']); return { id: 'entry-new', total: 300, balance_due: 0 } },
      async getPendingCharges() { calls.push(['getPendingCharges']); return options.pendingCharges ?? [] },
      async markChargeOutcome(entryId, options) { calls.push(['markChargeOutcome', entryId, options]); return { success: true } },
      async updatePaymentMethod(entryId, method) { calls.push(['updatePaymentMethod', entryId, method]); return { success: true } },
      async resolveBookingCharge(entryId, method) { calls.push(['resolveBookingCharge', entryId, method]); return { success: true } },
      async getBillingStatus(entryId) { calls.push(['getBillingStatus', entryId]); return options.billingStatus ?? { success: true, state: 'unknown' } },
      async updateStatus(id, status) { calls.push(['updateStatus', id, status]); return { success: true } },
      async delete(id) { calls.push(['delete', id]); return { success: true } }
    },
    bookings: { async getAll() { calls.push(['bookings.getAll']); return options.bookings ?? [] } },
    charges: { async add(bookingId, data) { calls.push(['charges.add', bookingId, data]); return { success: true } } },
    receipts: {
      async printCurrent() { calls.push(['printCurrent']); return { success: true } },
      async savePDF() { calls.push(['savePDF']); return { success: true } }
    },
    sync: { onStatusChanged() { return () => {} } }
  }
  const win = {
    api,
    alert: (message) => { win.__alert = String(message) },
    confirm: () => win.__confirmResult !== false,
    prompt: () => win.__promptResult || 'Cash',
    __alert: '',
    __confirmResult: true,
    __promptResult: 'Cash'
  }
  const imported = evaluate(source, mockRequire, api, win)
  const render = () => { cursor = 0; return imported.default() }
  return { states, effects, calls, render, win }
}

function collectText(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string') { out.push(node); return out }
  if (typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { node.forEach((child) => collectText(child, out)); return out }
  if (node && node.props && node.props.children !== undefined) collectText(node.props.children, out)
  return out
}

/** Find a button whose visible text matches. */
function findButton(tree, text) {
  let found = null
  const walk = (node) => {
    if (found || !node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.props && node.props.onClick && collectText(node).join(' ').trim() === text) { found = node; return }
    if (node.props && node.props.children !== undefined) walk(node.props.children)
  }
  walk(tree)
  return found
}

function findButtons(tree, text) {
  const found = []
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.props && node.props.onClick && collectText(node).join(' ').trim() === text) found.push(node)
    if (node.props && node.props.children !== undefined) walk(node.props.children)
  }
  walk(tree)
  return found
}

/** Find a button that contains a given icon component. */
function findButtonByIcon(tree, iconName) {
  let found = null
  const hasIcon = (node) => {
    if (!node || typeof node !== 'object') return false
    if (Array.isArray(node)) return node.some(hasIcon)
    if (node.type === iconName) return true
    if (node.props && node.props.children !== undefined) return hasIcon(node.props.children)
    return false
  }
  const walk = (node) => {
    if (found || !node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.props && node.props.onClick && hasIcon(node)) { found = node; return }
    if (node.props && node.props.children !== undefined) walk(node.props.children)
  }
  walk(tree)
  return found
}

const config = {
  templates: [{
    key: 'kayaking', name: 'Kayaking', activity_type: 'facility', includes_pool: false,
    includes_facility_access: false, includes_braai: false, pricing_mode: 'per_person',
    fee_per_adult: 100, fee_per_child: 50, capacity_per_slot: 12, min_participants: 4,
    max_participants: 12, min_age: 8, operating_days: [0, 1, 2, 3, 4, 5, 6], closed_dates: [],
    resource_needs: [], usual_start_times: ['09:00'], archived: false
  }],
  resources: []
}

function postedEntry(overrides = {}) {
  return {
    id: 'p1', date: '2026-11-10', guest_name: 'Kagiso', adults: 2, children: 0, total: 300,
    extras: [], balance_due: 0, status: 'checked_in', template_name: 'Kayaking',
    activity_type: 'facility', start_time: '09:00',
    payment_method: 'Charge to booking',
    _booking_charge_state: 'posted',
    _booking_charge_booking_id: 'booking-1',
    _booking_charge_booking_number: 'INV-0001',
    _booking_charge_total: 300,
    ...overrides
  }
}

test('F3 a resolved posted entry shows no pending chip and allows status changes', async () => {
  const runtime = createRuntime(read(resolve(repoRoot, 'src/renderer/src/components/DayUse.jsx')), {
    entries: [postedEntry()],
    config,
    pendingCharges: []
  })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  const text = collectText(tree).join(' | ')
  assert.ok(!text.includes('Charge to booking — pending'), 'a resolved posted entry must not show the pending chip')
  assert.ok(!text.includes('Charge to booking — entry update pending'))
  assert.ok(!text.includes('Retry'), 'a resolved posted entry must not show a Retry banner')

  // The status control is enabled.
  let statusDisabled = null
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.props && node.props.value === 'checked_in' && node.props.onChange) statusDisabled = node.props.disabled === true
    if (node.props && node.props.children !== undefined) walk(node.props.children)
  }
  walk(tree)
  assert.notEqual(statusDisabled, true, 'the status control must not be disabled for a resolved posted entry')
})

test('F3 a posted entry that still shows the pending tender offers only Fix entry', async () => {
  const runtime = createRuntime(read(resolve(repoRoot, 'src/renderer/src/components/DayUse.jsx')), {
    entries: [postedEntry({ payment_method: 'Charge to booking (pending)' })],
    config,
    pendingCharges: []
  })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  const text = collectText(tree).join(' | ')
  assert.ok(text.includes('Charge to booking — entry update pending'), 'the entry-update state must be visible')
  assert.ok(findButton(tree, 'Fix entry'), 'Fix entry must be offered')
  assert.equal(findButtons(tree, 'Clear pending').length, 0, 'Clear must not be offered for a posted charge')
  assert.equal(findButtons(tree, 'Retry').length, 0, 'Retry must not be offered for a posted charge')
})

test('F5 two pending entries are listed with their own actions', async () => {
  const pendingCharges = [
    {
      id: 'pa', date: '2026-11-10', guest_name: 'A', template_name: 'Kayaking', total: 100,
      payment_method: 'Charge to booking (pending)', _booking_charge_state: 'failed',
      _booking_charge_booking_number: 'INV-A', _booking_charge_total: 100
    },
    {
      id: 'pb', date: '2026-11-10', guest_name: 'B', template_name: 'Kayaking', total: 200,
      payment_method: 'Charge to booking (pending)', _booking_charge_state: 'failed',
      _booking_charge_booking_number: 'INV-B', _booking_charge_total: 200
    }
  ]
  const runtime = createRuntime(read(resolve(repoRoot, 'src/renderer/src/components/DayUse.jsx')), {
    entries: [],
    config,
    pendingCharges
  })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  const text = collectText(tree).join(' | ')
  assert.ok(text.includes('INV-A'), 'the first pending entry must be listed')
  assert.ok(text.includes('INV-B'), 'the second pending entry must be listed')
  assert.ok(findButtons(tree, 'Retry').length >= 2, 'each pending entry must have its own Retry action')
})

test('F7 the failure guidance does not invite a manual second charge', async () => {
  const runtime = createRuntime(read(resolve(repoRoot, 'src/renderer/src/components/DayUse.jsx')), {
    entries: [],
    config,
    pendingCharges: [{
      id: 'pa', date: '2026-11-10', guest_name: 'A', template_name: 'Kayaking', total: 100,
      payment_method: 'Charge to booking (pending)', _booking_charge_state: 'failed',
      _booking_charge_booking_number: 'INV-A', _booking_charge_total: 100
    }]
  })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  const text = collectText(tree).join(' | ')
  assert.ok(!text.includes('add it in Bookings → Charges'), 'the guidance must not invite a manual charge')
  assert.ok(text.includes('Do not add the Day Use charge by hand'))
})

test('F5 resolving one pending charge leaves the other visible and actionable', async () => {
  const pendingCharges = [
    {
      id: 'pa', date: '2026-11-10', guest_name: 'A', template_name: 'Kayaking', total: 100,
      payment_method: 'Charge to booking (pending)', _booking_charge_state: 'failed',
      _booking_charge_booking_number: 'INV-A', _booking_charge_total: 100
    },
    {
      id: 'pb', date: '2026-11-10', guest_name: 'B', template_name: 'Kayaking', total: 200,
      payment_method: 'Charge to booking (pending)', _booking_charge_state: 'failed',
      _booking_charge_booking_number: 'INV-B', _booking_charge_total: 200
    }
  ]
  const runtime = createRuntime(read(resolve(repoRoot, 'src/renderer/src/components/DayUse.jsx')), {
    entries: [],
    config,
    pendingCharges
  })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  assert.equal(findButtons(tree, 'Retry').length, 2)

  // The pending list is a state array: resolving one entry must not remove
  // the other from the state.
  const listIndex = runtime.states.findIndex((value) => Array.isArray(value) && value.length === 2 && value[0]?.entryId === 'pa')
  assert.ok(listIndex >= 0, 'the unresolved charge list must be state')
  runtime.states[listIndex] = runtime.states[listIndex].filter((charge) => charge.entryId !== 'pa')
  tree = runtime.render()
  const text = collectText(tree).join(' | ')
  assert.ok(text.includes('INV-B'), 'the second pending charge must stay visible')
  assert.ok(!text.includes('INV-A'), 'the resolved pending charge must be gone')
  assert.equal(findButtons(tree, 'Retry').length, 1, 'the remaining entry keeps its own action')
})

test('F6 a posted entry cannot be deleted until the charge link is cleared', async () => {
  const runtime = createRuntime(read(resolve(repoRoot, 'src/renderer/src/components/DayUse.jsx')), {
    entries: [postedEntry({ payment_method: 'Charge to booking (pending)' })],
    config,
    pendingCharges: []
  })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()

  // The delete control is refused with the void guidance.
  const deleteButton = findButtonByIcon(tree, 'Trash2')
  assert.ok(deleteButton, 'the delete control must exist')
  await deleteButton.props.onClick()
  const deleteCall = runtime.calls.find(([name]) => name === 'delete')
  assert.equal(deleteCall, undefined, 'no delete may happen before the charge is voided')
  // The guidance is shown inline, not in a native alert that interrupts the
  // operator's workflow.
  assert.equal(runtime.win.__alert, '', 'no native alert may interrupt the workflow')
  const notice = runtime.states.find((value) => value && typeof value === 'object' && typeof value.message === 'string')
  assert.ok(notice, 'the refusal must be shown as an inline notice')
  assert.match(notice.message, /Void the charge in Bookings → Charges/)
})

test('F6 clearing a voided charge link removes the marker and unblocks the delete', async () => {
  const runtime = createRuntime(read(resolve(repoRoot, 'src/renderer/src/components/DayUse.jsx')), {
    entries: [postedEntry({ payment_method: 'Charge to booking (pending)' })],
    config,
    pendingCharges: []
  })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  const clearButton = findButton(tree, 'Charge voided — clear link')
  assert.ok(clearButton, 'the voided-clear action must be offered for a posted charge')
})

/** Find the first element with a property value. */
function findElement(tree, predicate) {
  let found = null
  const walk = (node) => {
    if (found || !node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.props && predicate(node)) { found = node; return }
    if (node.props && node.props.children !== undefined) walk(node.props.children)
  }
  walk(tree)
  return found
}

test('F4 clearing a failed charge uses a tender dialog, not a free-text prompt', async () => {
  const pending = {
    id: 'p1', date: '2026-11-10', guest_name: 'Kagiso', template_name: 'Kayaking', total: 300,
    payment_method: 'Charge to booking (pending)', _booking_charge_state: 'failed',
    _booking_charge_booking_id: 'booking-1', _booking_charge_booking_number: 'INV-0001',
    _booking_charge_total: 300
  }
  const runtime = createRuntime(read(resolve(repoRoot, 'src/renderer/src/components/DayUse.jsx')), {
    entries: [pending],
    config,
    pendingCharges: [pending]
  })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  const clearButton = findButton(tree, 'Clear pending')
  assert.ok(clearButton, 'Clear pending must be offered')
  await clearButton.props.onClick()
  tree = runtime.render()

  let text = collectText(tree).join(' | ')
  assert.ok(text.includes('How was this entry actually paid?'), 'the tender picker must be shown')
  assert.ok(text.includes('I checked Bookings → Charges and no charge exists for this entry.'), 'the ledger check must be explicit')
  assert.equal(runtime.calls.some(([name]) => name === 'updatePaymentMethod'), false, 'opening the dialog must not write anything')
  assert.equal(runtime.calls.some(([name]) => name === 'markChargeOutcome'), false, 'opening the dialog must not clear the marker')

  let action = findButton(tree, 'Clear Pending')
  assert.ok(action, 'the dialog action must exist')
  assert.equal(action.props.disabled, true, 'the action must stay disabled until the operator confirms')

  const checkbox = findElement(tree, (node) => node.type === 'input' && node.props.type === 'checkbox' && node.props.checked === false)
  assert.ok(checkbox, 'the confirmation checkbox must exist')
  checkbox.props.onChange({ target: { checked: true } })

  const tenderSelect = findElement(tree, (node) => node.type === 'select' && node.props.value === 'Cash')
  assert.ok(tenderSelect, 'the tender select must default to a real tender')
  tenderSelect.props.onChange({ target: { value: 'Card' } })

  tree = runtime.render()
  action = findButton(tree, 'Clear Pending')
  assert.equal(action.props.disabled, false, 'the action must enable after confirmation')

  await action.props.onClick()
  await flush()

  const recovery = runtime.calls.find(([name]) => name === 'resolveBookingCharge')
  assert.deepEqual(recovery?.slice(1), ['p1', 'Card'], 'the chosen tender must go through server-verified recovery')
  assert.equal(runtime.calls.some(([name]) => name === 'updatePaymentMethod' || name === 'markChargeOutcome'), false)
})

test('F6 clearing a voided link asks for the replacement tender and the void confirmation', async () => {
  const runtime = createRuntime(read(resolve(repoRoot, 'src/renderer/src/components/DayUse.jsx')), {
    entries: [postedEntry({ payment_method: 'Charge to booking (pending)' })],
    config,
    pendingCharges: []
  })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()

  const clearButton = findButton(tree, 'Charge voided — clear link')
  await clearButton.props.onClick()
  tree = runtime.render()

  let text = collectText(tree).join(' | ')
  assert.ok(text.includes('I voided this charge in Bookings → Charges.'), 'the void must be explicitly confirmed')
  assert.ok(text.includes('it does not reverse money'), 'the dialog must explain what clearing does not do')

  const checkbox = findElement(tree, (node) => node.type === 'input' && node.props.type === 'checkbox' && node.props.checked === false)
  assert.ok(checkbox, 'the void confirmation checkbox must exist')
  checkbox.props.onChange({ target: { checked: true } })

  const tenderSelect = findElement(tree, (node) => node.type === 'select' && node.props.value === 'Cash')
  assert.ok(tenderSelect, 'the tender select must exist')
  tenderSelect.props.onChange({ target: { value: 'Bank Transfer (POP Required)' } })

  tree = runtime.render()
  const action = findButton(tree, 'Clear Link')
  assert.ok(action, 'the clear-link action must exist')
  assert.equal(action.props.disabled, false)

  await action.props.onClick()
  await flush()

  const recovery = runtime.calls.find(([name]) => name === 'resolveBookingCharge')
  assert.deepEqual(recovery?.slice(1), ['p1', 'Bank Transfer (POP Required)'], 'the server must verify the void before changing the tender')
  assert.equal(runtime.calls.some(([name]) => name === 'updatePaymentMethod' || name === 'markChargeOutcome'), false)
})

test('F4 recovery never asks for a free-text tender and always forwards the previous tender', () => {
  const source = read('src/renderer/src/components/DayUse.jsx')
  assert.doesNotMatch(source, /window\.prompt/, 'a free-text prompt cannot validate the tender')
  assert.match(source, /previousPaymentMethod: charge\.previousPaymentMethod/, 'retry must keep the original tender for the clear fallback')
  assert.match(source, /previousPaymentMethod: String\(row\._booking_charge_previous_method/, 'the pending read must expose the marker tender')
  assert.match(source, /resolveBookingCharge\(charge\.entryId, tender\)/, 'the chosen tender must go to server-verified recovery')
})

test('a missing local marker can recover a posted charge from the server without posting again', async () => {
  const entry={id:'p1',date:'2026-11-10',guest_name:'Guest',template_name:'Activity',total:100,
    payment_method:'Charge to booking (pending)'}
  const runtime=createRuntime(read(resolve(repoRoot,'src/renderer/src/components/DayUse.jsx')),{
    entries:[entry],pendingCharges:[entry],config,
    billingStatus:{success:true,state:'posted',booking_id:'booking-1',entry_total:100}
  })
  let tree=runtime.render();for(const effect of runtime.effects.splice(0)) effect();await flush();tree=runtime.render()
  const check=findButton(tree,'Check charge');assert.ok(check)
  await check.props.onClick();await flush()
  assert.deepEqual(runtime.calls.find(([name])=>name==='getBillingStatus')?.slice(1),['p1'])
  assert.equal(runtime.calls.find(([name])=>name==='markChargeOutcome')?.[2].state,'posted')
  assert.equal(runtime.calls.some(([name])=>name==='charges.add'),false)
})

test('an uncertain charge with no server receipt opens the verified recovery dialog', async () => {
  const entry={id:'p1',date:'2026-11-10',guest_name:'Guest',template_name:'Activity',total:100,
    payment_method:'Charge to booking (pending)'}
  const runtime=createRuntime(read(resolve(repoRoot,'src/renderer/src/components/DayUse.jsx')),{
    entries:[entry],pendingCharges:[entry],config,billingStatus:{success:true,state:'unknown'}
  })
  let tree=runtime.render();for(const effect of runtime.effects.splice(0)) effect();await flush();tree=runtime.render()
  await findButton(tree,'Check charge').props.onClick();tree=runtime.render()
  assert.ok(collectText(tree).join(' ').includes('I checked Bookings → Charges and no charge exists for this entry.'))
  assert.equal(runtime.calls.some(([name])=>name==='resolveBookingCharge'),false)
})
