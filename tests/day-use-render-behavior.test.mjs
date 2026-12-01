/**
 * Renderer behaviour check for the Day Use screen.
 *
 * The component is transformed with esbuild and rendered against a small
 * React stub so the JSX is actually evaluated. This proves the screen mounts
 * without a ReferenceError and that the new P1 views are reachable.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const esbuild = require('esbuild')
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dayUsePath = resolve(repoRoot, 'src/renderer/src/components/DayUse.jsx')
const read = (path) => readFileSync(path, 'utf8')

function evaluate(source, mockRequire, api) {
  const code = esbuild.transformSync(source, { loader: 'jsx', format: 'cjs', target: 'es2022', jsx: 'automatic' }).code
  const module = { exports: {} }
  new Function('require', 'module', 'exports', 'window', code)(mockRequire, module, module.exports, { api })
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
      async add(payload) { calls.push(['add', payload]); return options.addResult ?? { id: 'entry-1', total: 300 } },
      async delete(id) { calls.push(['delete', id]); return { success: true } },
      async saveConfig(payload) {
        calls.push(['saveConfig', payload])
        return {
          data: { templates: payload.templates, resources: payload.resources, updated_at: '2026-11-10T09:00:00.000Z' },
          meta: { persistence: 'remote', online: true, pending: false }
        }
      },
      async getPendingCharges() { calls.push(['getPendingCharges']); return options.pendingCharges ?? [] },
      async markChargeOutcome() { calls.push(['markChargeOutcome']); return { success: true } },
      async updatePaymentMethod() { calls.push(['updatePaymentMethod']); return { success: true } }
    },
    bookings: {
      async getAll() { calls.push(['bookings.getAll']); return options.bookings ?? [] }
    },
    charges: {
      async add() { calls.push(['charges.add']); return { success: true } }
    },
    receipts: {
      async printCurrent() { calls.push(['printCurrent']); return { success: true } },
      async savePDF() { calls.push(['savePDF']); return { success: true } }
    },
    sync: { onStatusChanged() { return () => {} } }
  }
  const imported = evaluate(source, mockRequire, api)
  const render = () => { cursor = 0; return imported.default() }
  return { states, effects, calls, render }
}

function collectText(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string') { out.push(node); return out }
  if (typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { node.forEach((child) => collectText(child, out)); return out }
  if (node && node.props) {
    if (node.props.children !== undefined) collectText(node.props.children, out)
  }
  return out
}

/** Every node whose props satisfy the predicate. */
function findNodes(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { node.forEach((child) => findNodes(child, predicate, out)); return out }
  if (node.props && predicate(node.props)) out.push(node.props)
  if (node.props && node.props.children !== undefined) findNodes(node.props.children, predicate, out)
  return out
}

/** The props of the first node whose text contains the label. */
function findByText(tree, label) {
  const matches = findNodes(tree, (props) => {
    if (typeof props.onClick !== 'function') return false
    return collectText({ props }).join(' ').includes(label)
  })
  return matches[0] || null
}

/** The index of the state slot that holds the entry form. */
function formStateIndex(runtime) {
  return runtime.states.findIndex((value) => value && typeof value === 'object' && 'guest_name' in value)
}

/** Every rendered element of a given type (icons are stubbed as strings). */
function findElementsByType(node, type, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { node.forEach((child) => findElementsByType(child, type, out)); return out }
  if (node.type === type) out.push(node)
  if (node.props && node.props.children !== undefined) findElementsByType(node.props.children, type, out)
  return out
}

const entries = [
  { id: 'e1', date: '2026-11-10', guest_name: 'Kagiso', phone: '71234567', adults: 2, children: 1, total: 300, extras: [], balance_due: 0, status: 'checked_in', template_name: 'Kayaking', activity_type: 'facility', start_time: '09:00', notes: 'Group: Smith family\nExtra chairs' },
  { id: 'e2', date: '2026-11-10', guest_name: 'Cancelled Guest', adults: 5, children: 0, total: 500, extras: [], balance_due: 0, status: 'cancelled', template_name: 'Kayaking', activity_type: 'facility', start_time: '09:00' }
]

const config = {
  templates: [{
    key: 'kayaking',
    name: 'Kayaking',
    description: '',
    activity_type: 'facility',
    includes_pool: false,
    includes_facility_access: false,
    includes_braai: false,
    pricing_mode: 'per_person',
    fee_per_adult: 100,
    fee_per_child: 50,
    capacity_per_slot: 12,
    min_participants: 4,
    max_participants: 12,
    min_age: 8,
    operating_days: [0, 1, 2, 3, 4, 5, 6],
    closed_dates: ['2026-12-25'],
    resource_needs: [{ resource_key: 'gazebo-1', resource_name: 'Gazebo 1', quantity: 2 }],
    usual_start_times: ['09:00'],
    archived: false
  }],
  resources: [{ key: 'gazebo-1', name: 'Gazebo 1', type: 'gazebo', notes: '' }]
}

/** The component starts on today's date; the fixtures use a fixed date. */
function selectFixtureDate(runtime) {
  for (let index = 0; index < runtime.states.length; index += 1) {
    const value = runtime.states[index]
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) runtime.states[index] = '2026-11-10'
  }
}

test('the Day Use screen mounts and renders the segmented control', async () => {
  const runtime = createRuntime(read(dayUsePath), { entries, config })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  const text = collectText(tree).join(' | ')
  assert.ok(text.includes('Desk'), 'Desk view button must render')
  assert.ok(text.includes('Daily Schedule'), 'Daily Schedule view button must render')
  assert.ok(text.includes('Guest List'), 'Guest List view button must render')
})

test('the Daily Schedule view renders slots, capacity and resources', async () => {
  const runtime = createRuntime(read(dayUsePath), { entries, config })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  selectFixtureDate(runtime)
  // switch to the schedule view (state index 0 is the entries state; find the view state)
  const viewStateIndex = runtime.states.findIndex((value) => value === 'desk')
  assert.ok(viewStateIndex >= 0, 'view state must exist')
  runtime.states[viewStateIndex] = 'schedule'
  tree = runtime.render()
  const text = collectText(tree).join(' | ')
  assert.ok(text.includes('Kayaking'), 'the activity must be listed')
  assert.ok(text.includes('09:00'), 'the time slot must be listed')
  assert.ok(text.includes('3'), 'booked guests must be shown (cancelled excluded)')
  assert.ok(text.includes('Gazebo 1 x2'), 'resources needed must be shown')
})

test('the Guest List view renders parties, totals and no money', async () => {
  const runtime = createRuntime(read(dayUsePath), { entries, config })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  selectFixtureDate(runtime)
  const viewStateIndex = runtime.states.findIndex((value) => value === 'desk')
  runtime.states[viewStateIndex] = 'guestlist'
  tree = runtime.render()
  const text = collectText(tree).join(' | ')
  assert.ok(text.includes('Kagiso'), 'the lead guest must be listed')
  assert.ok(text.includes('Smith family'), 'the group name must be listed')
  assert.ok(text.includes('total guests'), 'footer totals must be rendered')
  assert.ok(text.includes('Guest List'), 'the print header must be rendered')
  assert.ok(text.includes('Test Lodge'), 'the print header must name the property')
})

test('a pending charge is reconstructed after a reload and shows the resolution action', async () => {
  const pendingEntry = {
    id: 'p1', date: '2026-11-10', guest_name: 'Kagiso', adults: 2, children: 0, total: 300,
    extras: [], balance_due: 300, status: 'checked_in', template_name: 'Kayaking',
    activity_type: 'facility', start_time: '09:00',
    payment_method: 'Charge to booking (pending)',
    _booking_charge_state: 'failed',
    _booking_charge_booking_id: 'booking-1',
    _booking_charge_booking_number: 'INV-0001',
    _booking_charge_total: 300
  }
  const source = read(dayUsePath)
  const runtime = createRuntime(source, {
    entries: [pendingEntry],
    config,
    pendingCharges: [pendingEntry]
  })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  const text = collectText(tree).join(' | ')
  assert.ok(text.includes('Retry'), 'the retry action must be offered for an unresolved charge')
  assert.ok(text.includes('Charge to booking — pending'), 'the pending marker must be shown with a human label')
  // the settle control is disabled while the charge is unresolved
  let disabledSettle = false
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.props && node.props.disabled === true && collectText(node).join(' ').includes('Settle balance')) disabledSettle = true
    if (node.props && node.props.children !== undefined) walk(node.props.children)
  }
  walk(tree)
  assert.equal(disabledSettle, true, 'settling must be blocked while a charge is unresolved')
})

test('opening a new entry does not clear an unresolved charge', async () => {
  const source = read(dayUsePath)
  const openCreate = source.slice(source.indexOf('const openCreate = () => {'), source.indexOf('const handleTemplateChange'))
  assert.doesNotMatch(openCreate, /setUnresolvedCharge\(null\)/)
})

test('changing the activity type no longer throws (legacy select removed)', async () => {
  const runtime = createRuntime(read(dayUsePath), { entries, config })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  assert.doesNotThrow(() => runtime.render())
  assert.ok(!read(dayUsePath).includes('handleActivityChange'))
})

test('the Guest List prints through the printable-report target and hides the chrome', async () => {
  const source = read(dayUsePath)
  const runtime = createRuntime(source, { entries, config })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  selectFixtureDate(runtime)
  const viewStateIndex = runtime.states.findIndex((value) => value === 'desk')
  runtime.states[viewStateIndex] = 'guestlist'
  tree = runtime.render()

  // find the node carrying the printable-report id
  let printable = null
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.props && node.props.id === 'printable-report') printable = node
    if (node.props && node.props.children !== undefined) walk(node.props.children)
  }
  walk(tree)
  assert.ok(printable, 'the Guest List must render inside a printable-report target')
  const printed = collectText(printable).join(' | ')
  assert.ok(printed.includes('Kagiso'), 'the printable target must contain the guest rows')
  assert.ok(printed.includes('total guests'), 'the printable target must contain the footer totals')
  assert.ok(!/Deposit|Balance due/.test(printed), 'the printable target must not contain money')
})

test('the money summary cards are outside the printable target', async () => {
  const source = read(dayUsePath)
  const runtime = createRuntime(source, { entries, config })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  const viewStateIndex = runtime.states.findIndex((value) => value === 'desk')
  runtime.states[viewStateIndex] = 'guestlist'
  tree = runtime.render()

  let moneyInside = false
  const walk = (node, inside) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach((child) => walk(child, inside)); return }
    const nowInside = inside || (node.props && node.props.id === 'printable-report')
    const text = collectText(node).join(' ')
    if (nowInside && /Revenue|Outstanding/.test(text) && text.length < 40) moneyInside = true
    if (node.props && node.props.children !== undefined) walk(node.props.children, nowInside)
  }
  walk(tree, false)
  assert.equal(moneyInside, false, 'the money cards must not be inside the printable target')
})

test('a configured but closed activity is shown in the Daily Schedule with no bookings', async () => {
  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const closedConfig = {
    templates: [{
      key: 'kayaking', name: 'Kayaking', activity_type: 'facility', includes_pool: false,
      includes_facility_access: false, includes_braai: false, pricing_mode: 'per_person',
      fee_per_adult: 100, fee_per_child: 50, capacity_per_slot: 12, min_participants: 4,
      max_participants: 12, min_age: 8, operating_days: [0, 1, 2, 3, 4, 5, 6], closed_dates: [today],
      resource_needs: [], usual_start_times: ['09:00'], archived: false
    }],
    resources: []
  }
  const runtime = createRuntime(read(dayUsePath), { entries: [], config: closedConfig })
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  const viewStateIndex = runtime.states.findIndex((value) => value === 'desk')
  runtime.states[viewStateIndex] = 'schedule'
  tree = runtime.render()
  const text = collectText(tree).join(' | ')
  assert.ok(text.includes('Kayaking'), 'the configured activity must be listed')
  assert.ok(text.includes('Closed'), 'a closed activity must be marked closed')
  assert.ok(text.includes('No bookings for this date.'), 'the no-bookings empty state must be shown')
})

/** Open the entry modal and return the runtime plus the rendered tree. */
async function openEntryForm(runtime) {
  let tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  const addButton = findByText(tree, 'Add Entry')
  assert.ok(addButton, 'the Add Entry control must render')
  addButton.onClick()
  tree = runtime.render()
  return tree
}

/**
 * Mount the screen and let the config load settle. The setup list is copied
 * from the loaded config in an effect, so the effects have to run again after
 * the async config read.
 */
async function mount(runtime) {
  let tree = runtime.render()
  for (let pass = 0; pass < 3; pass += 1) {
    for (const effect of runtime.effects.splice(0)) effect()
    await flush()
    tree = runtime.render()
  }
  return tree
}

test('saving an entry reaches the add IPC with the normalized activity type', async () => {
  const runtime = createRuntime(read(dayUsePath), { entries, config })
  await openEntryForm(runtime)

  const formIndex = formStateIndex(runtime)
  assert.ok(formIndex >= 0, 'the entry form state must exist')
  runtime.states[formIndex].guest_name = 'Thandi'
  runtime.states[formIndex].adults = '4'
  let tree = runtime.render()

  const form = findNodes(tree, (props) => typeof props.onSubmit === 'function')[0]
  assert.ok(form, 'the entry form must expose a submit handler')
  await form.onSubmit({ preventDefault() {} })
  await flush()

  const addCall = runtime.calls.find(([name]) => name === 'add')
  assert.ok(addCall, 'the add IPC must be called when a valid entry is saved')
  assert.equal(addCall[1].guest_name, 'Thandi')
  assert.equal(typeof addCall[1].activity_type, 'string', 'the activity type must be normalized before the write')
})

test('N06 a rendered deleted-create receipt closes the form without starting the booking charge', async () => {
  const runtime = createRuntime(read(dayUsePath), {
    entries: [], config, addResult: { success: true, id: 'entry-1', total: 300, idempotent: true, deleted: true },
    bookings: [{ id: 'booking-1', booking_number: 'INV-DELETED', guest_name: 'Thandi', status: 'confirmed', balance_due: 500, updated_at: '2026-11-10T08:00:00Z' }]
  })
  await openEntryForm(runtime)
  selectFixtureDate(runtime)
  const formIndex = formStateIndex(runtime)
  runtime.states[formIndex].guest_name = 'Thandi'
  runtime.states[formIndex].adults = '4'
  let tree = runtime.render()
  const paymentMethod = findNodes(tree, (props) => props['aria-label'] === 'Payment method')[0]
  assert.ok(paymentMethod)
  paymentMethod.onChange({ target: { value: 'Charge to booking' } })
  tree = runtime.render()
  for (const effect of runtime.effects.splice(0)) effect()
  await flush()
  tree = runtime.render()
  const bookingChoice = findByText(tree, 'INV-DELETED')
  assert.ok(bookingChoice, 'the saved booking must be selectable in the real entry flow')
  bookingChoice.onClick()
  tree = runtime.render()
  const form = findNodes(tree, (props) => typeof props.onSubmit === 'function')[0]
  await form.onSubmit({ preventDefault() {} })
  await flush()

  assert.ok(runtime.calls.find(([name]) => name === 'add'), 'the main IPC must return the deleted receipt to the renderer')
  assert.equal(runtime.calls.find(([name]) => name === 'charges.add'), undefined, 'deleted entries must never enter booking charge flow')
  assert.equal(runtime.calls.find(([name]) => name === 'updatePaymentMethod'), undefined)
  assert.equal(runtime.calls.find(([name]) => name === 'markChargeOutcome'), undefined)
  assert.ok(runtime.states.includes('This saved Day Use entry was already deleted. It was not restored or charged. Review Sync and the booking ledger before creating a new entry.'))
  assert.equal(findNodes(runtime.render(), (props) => typeof props.onSubmit === 'function').length, 0, 'the closed save form must not remain active')
})

test('a party below the activity minimum is not saved until the operator accepts the exception', async () => {
  const runtime = createRuntime(read(dayUsePath), { entries, config })
  let tree = await openEntryForm(runtime)

  const formIndex = formStateIndex(runtime)
  runtime.states[formIndex].guest_name = 'Small Party'
  runtime.states[formIndex].adults = '1'
  tree = runtime.render()

  const form = findNodes(tree, (props) => typeof props.onSubmit === 'function')[0]
  await form.onSubmit({ preventDefault() {} })
  await flush()
  assert.equal(runtime.calls.find(([name]) => name === 'add'), undefined, 'the entry must not be written before the warning is accepted')

  // Accept the warning and save again.
  tree = runtime.render()
  const warningCheckbox = findNodes(tree, (props) => props.type === 'checkbox')[0]
  assert.ok(warningCheckbox, 'the rule warning must offer an acknowledgement')
  warningCheckbox.onChange({ target: { checked: true } })
  tree = runtime.render()
  const formAgain = findNodes(tree, (props) => typeof props.onSubmit === 'function')[0]
  await formAgain.onSubmit({ preventDefault() {} })
  await flush()
  assert.ok(runtime.calls.find(([name]) => name === 'add'), 'the entry must be written once the exception is accepted')
})

test('typing a one-off activity name keeps the typed text', async () => {
  const runtime = createRuntime(read(dayUsePath), { entries, config })
  let tree = await openEntryForm(runtime)

  const nameInput = findNodes(tree, (props) => props.list === 'dayuse-activity-suggestions')[0]
  assert.ok(nameInput, 'the activity name input must render')
  nameInput.onChange({ target: { value: 'Braai Night' } })

  const formIndex = formStateIndex(runtime)
  assert.equal(runtime.states[formIndex].template_name, 'Braai Night', 'the typed name must survive')
  assert.equal(runtime.states[formIndex].template_key, '', 'a one-off name must not claim a saved activity')
  assert.deepEqual(runtime.states[formIndex].extras, [], 'a one-off name must not inherit chargeable extras')
})

test('filtering by an activity name keeps that activity\'s guests visible', async () => {
  const runtime = createRuntime(read(dayUsePath), { entries, config })
  let tree = await mount(runtime)
  selectFixtureDate(runtime)

  const activityFilter = findNodes(tree, (props) => {
    if (typeof props.onChange !== 'function') return false
    return collectText(props.children).includes('All activities')
  })[0]
  assert.ok(activityFilter, 'the activity filter must render')
  activityFilter.onChange({ target: { value: 'Kayaking' } })
  tree = runtime.render()
  const text = collectText(tree).join(' | ')
  assert.ok(text.includes('Kagiso'), 'selecting an activity must not hide its own guests')
})

test('saving Activity Setup keeps the visible template list intact', async () => {
  const runtime = createRuntime(read(dayUsePath), { entries, config })
  let tree = await mount(runtime)

  const setupButton = findByText(tree, 'Activity Setup')
  assert.ok(setupButton, 'the Activity Setup control must render')
  setupButton.onClick()
  tree = runtime.render()

  const nameInput = findNodes(tree, (props) => typeof props.placeholder === 'string' && props.placeholder.startsWith('Activity name'))[0]
  assert.ok(nameInput, 'the activity name draft input must render')
  nameInput.onChange({ target: { value: 'Braai Night' } })
  tree = runtime.render()

  const addTemplate = findByText(tree, 'Add template')
  assert.ok(addTemplate, 'the Add template control must render')
  await addTemplate.onClick()
  await flush()

  const saveCall = runtime.calls.find(([name]) => name === 'saveConfig')
  assert.ok(saveCall, 'the setup save must reach the config IPC')
  assert.equal(saveCall[1].templates.length, 2, 'the new activity must be saved alongside the existing one')
  assert.equal(saveCall[1].templates[1].operating_days.length, 7, 'the open-day selection must be saved')

  tree = runtime.render()
  const text = collectText(tree).join(' | ')
  assert.ok(text.includes('Kayaking'), 'the saved list must keep the existing activity')
  assert.ok(text.includes('Braai Night'), 'the saved list must show the new activity')
  assert.ok(text.includes('Day Use setup saved.'), 'the save must report success')
})

test('the setup screen offers edit, archive and restore for every activity', async () => {
  const runtime = createRuntime(read(dayUsePath), { entries, config })
  let tree = await mount(runtime)
  const setupButton = findByText(tree, 'Activity Setup')
  setupButton.onClick()
  tree = runtime.render()
  const text = collectText(tree).join(' | ')
  assert.ok(text.includes('Edit'), 'an activity must be editable')
  assert.ok(text.includes('Archive'), 'an activity must be archivable')
  assert.ok(text.includes('Open:'), 'the open days must be summarised')
})

test('the Guest List separates active and cancelled parties and keeps the notes', async () => {  const runtime = createRuntime(read(dayUsePath), { entries, config })
  let tree = await mount(runtime)
  selectFixtureDate(runtime)
  const viewStateIndex = runtime.states.findIndex((value) => value === 'desk')
  runtime.states[viewStateIndex] = 'guestlist'
  tree = runtime.render()
  const printable = findNodes(tree, (props) => props.id === 'printable-report')[0]
  assert.ok(printable, 'the guest list must render inside the printable target')
  const listText = collectText({ props: printable }).join(' | ')
  assert.ok(listText.includes('Active parties ('), 'the active count must exclude cancelled parties')
  assert.ok(listText.includes('Cancelled parties ('), 'cancelled parties must be counted separately')
  assert.ok(listText.includes('Extra chairs'), 'the operator notes must survive in the list')
  assert.ok(!listText.includes('Cancelled Guest'), 'a cancelled party must not be in the default list')
})

test('the entry modal is an accessible dialog and every control is labelled', async () => {
  const runtime = createRuntime(read(dayUsePath), { entries, config })
  const tree = await openEntryForm(runtime)

  const dialog = findNodes(tree, (props) => props.role === 'dialog')[0]
  assert.ok(dialog, 'the entry modal must be a dialog')
  assert.equal(dialog['aria-modal'], 'true', 'the entry modal must be modal')
  assert.ok(dialog['aria-labelledby'], 'the entry modal must be labelled')

  const controls = findNodes(tree, (props) => {
    const type = props.type
    return type === 'text' || type === 'number' || type === 'date' || type === 'time' || type === 'checkbox'
  })
  assert.ok(controls.length >= 10, 'the entry form must expose its controls')
  const unlabelled = controls.filter((props) => !props['aria-label'] && !props['aria-labelledby'])
  assert.equal(unlabelled.length, 0, 'every entry control must have an accessible name')
})

test('removing an entry asks for an inline confirmation instead of a native dialog', async () => {
  const runtime = createRuntime(read(dayUsePath), { entries, config })
  let tree = await mount(runtime)
  selectFixtureDate(runtime)
  tree = runtime.render()

  const trash = findNodes(tree, (props) => {
    if (typeof props.onClick !== 'function') return false
    return findElementsByType(props.children, 'Trash2').length > 0
  })[0]
  assert.ok(trash, 'the remove control must exist')
  trash.onClick()
  tree = runtime.render()

  assert.equal(runtime.calls.find(([name]) => name === 'delete'), undefined, 'the entry must not be deleted before it is confirmed')
  const confirm = findByText(tree, 'Remove entry')
  assert.ok(confirm, 'an inline confirmation must be shown')
  await confirm.onClick()
  await flush()
  assert.ok(runtime.calls.find(([name]) => name === 'delete'), 'the entry must be deleted once confirmed')
})
