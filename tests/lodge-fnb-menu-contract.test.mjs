import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')

test('Lodge item creation sends the availability, outlet and stable operation fields expected by POS', async () => {
  const [form, pos] = await Promise.all([
    read('../src/renderer/src/components/fnb/FnbAddItem.jsx'),
    read('../src/main/domains/pos.js')
  ])
  assert.match(form, /is_available: method === 'recipe' \? false : available/)
  assert.match(form, /outlet_id: outletId/)
  assert.match(form, /operation_key: operationKey\.current/)
  assert.match(pos, /is_available: data\.is_available !== false/)
  assert.match(pos, /operation_key: operationKey/)
  assert.match(pos, /item\.operation_key = operationKey \|\| queueId/)
})

test('A lost save response is retried with the same operation identity instead of creating a second item', async () => {
  const [form, pos] = await Promise.all([
    read('../src/renderer/src/components/fnb/FnbAddItem.jsx'),
    read('../src/main/domains/pos.js')
  ])
  assert.match(form, /const operationKey = useRef\(newOperationKey\(\)\)/)
  assert.match(form, /submittedPayload\.current = payload/)
  assert.match(form, /const retryPublication = async/)
  assert.match(form, /await submit\(payload\)/)
  assert.match(form, /Retry till update/)
  assert.match(pos, /Menu item was saved, but catalog publication failed:/)
})

test('The create RPC dedupes a stable operation key server-side and fails closed on a changed payload', async () => {
  const sql = await read('../supabase/migrations/20261202120000_lodge_fnb_menu_operation_identity.sql')
  assert.match(sql, /v_operation_key text := nullif\(btrim\(coalesce\(payload->>'operation_key'/)
  assert.match(sql, /pg_advisory_xact_lock\(hashtextextended\('pos-menu-create:'/)
  assert.match(sql, /from public\.restaurant_catalog_operations/)
  assert.match(sql, /payload_hash is distinct from v_payload_hash/)
  assert.match(sql, /raise exception 'Menu save operation key was already used with a different payload' using errcode = '23505'/)
  assert.match(sql, /return v_existing\.result \|\| jsonb_build_object\('replayed', true\)/)
  assert.match(sql, /insert into public\.restaurant_catalog_operations/)
})

test('A narrow availability update preserves unrelated barcode and stock fields', async () => {
  const [sql, pos] = await Promise.all([
    read('../supabase/migrations/20261202120000_lodge_fnb_menu_operation_identity.sql'),
    read('../src/main/domains/pos.js')
  ])
  assert.match(sql, /barcode = case when payload \? 'barcode' then payload->>'barcode' else barcode end/)
  assert.match(sql, /when payload \? 'depletion_qty' then coalesce\(nullif\(payload->>'depletion_qty', ''\)::numeric, 1\)/)
  assert.match(sql, /else depletion_qty/)
  assert.match(sql, /digest\(\(payload - 'id' - 'operation_key' - 'idempotency_key'\)::text, 'sha256'\)/)
  assert.match(pos, /if \(data\?\.partial === true\)/)
  assert.match(pos, /payload: \{ is_available: data\.is_available === true \}/)
  assert.match(pos, /Availability changes need a connection/)
})

test('Lodge Menu shows Ready to sell separately from Available and explains why an item is not ready', async () => {
  const menu = await read('../src/renderer/src/components/fnb/FnbMenuAvailability.jsx')
  assert.match(menu, /!row\?\.outlet_id \|\| row\.outlet_id === outletId/)
  assert.match(menu, /Ready to sell/)
  assert.match(menu, /Recipe needed/)
  assert.match(menu, /Link a stock item or recipe/)
  assert.match(menu, /Waiting to sync/)
  assert.match(menu, /Marked unavailable/)
  assert.match(menu, /getMenuStockReadiness/)
  assert.match(menu, /Stock status needs a refresh/)
})

test('Lodge Menu supports search, paging, edit, availability and recipe costing without a silent cutoff', async () => {
  const [menu, editor] = await Promise.all([
    read('../src/renderer/src/components/fnb/FnbMenuAvailability.jsx'),
    read('../src/renderer/src/components/fnb/FnbRecipeEditor.jsx')
  ])
  assert.match(menu, /const PAGE_SIZE = 25/)
  assert.match(menu, /Search this outlet/)
  assert.match(menu, /edit=\$\{encodeURIComponent\(id\)\}/)
  assert.match(menu, /partial: true, is_available: next/)
  assert.match(menu, /portion cost/)
  assert.match(editor, /Yield \(portions\)/)
  assert.match(editor, /Waste %/)
  assert.match(editor, /Portion cost:/)
  assert.match(editor, /Historical sale costs stay recorded/)
  assert.match(editor, /saveRecipe/)
})

test('The Lodge till opens on the sale surface and routes management work to Food & Beverage', async () => {
  const pos = await read('../src/renderer/src/components/POS.jsx')
  assert.match(pos, /\.\.\.\(lodgeMode \? \[\] : \[/)
  assert.match(pos, /Kitchen tickets/)
  assert.match(pos, /Tables &amp; open bills/)
  assert.match(pos, /Menu setup/)
  assert.match(pos, /Cash-up &amp; sales/)
  assert.match(pos, /F&amp;B home/)
})

test('The daily Lodge navigation keeps the optional catalogue off Today but leaves the setup route reachable', async () => {
  const hub = await read('../src/renderer/src/components/LodgeFoodBeverageHub.jsx')
  assert.match(hub, /const DAILY_WORKSPACE_IDS = Object\.freeze\(\['today', 'floor', 'kitchen', 'menu'\]\)/)
  assert.match(hub, /withOutlet\('\/food-beverage\/more', outletId\)/)
  assert.match(hub, /editItemId=\{searchParams\.get\('edit'\)\}/)
})
