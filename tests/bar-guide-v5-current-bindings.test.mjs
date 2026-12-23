import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (file) => readFileSync(file, 'utf8')
const purchasing = read('src/renderer/src/components/restaurant/RestaurantPurchasing.jsx')
const proof = read('src/renderer/src/components/hospitality-pos/HposCashupProofs.jsx')
const manual = read('docs/bar-manual/manuscript.md').split('## Local Bar · owner recovery guidance').at(-1)

test('current receipt guidance separates local partial lines from cloud order confirmation', () => {
  const start = purchasing.indexOf('async function receiveOrder(')
  const end = purchasing.indexOf('\n  async function ', start + 1)
  assert.ok(start >= 0 && end > start)
  const action = purchasing.slice(start, end)
  const cloud = action.indexOf('window.api.pos.receivePurchaseOrder(orderId, stockLocationId)')
  assert.ok(cloud > 0)
  const local = action.slice(0, cloud)
  assert.match(local, /if \(localAuthority\)/)
  assert.match(local, /receivingOrder\.items\.map/)
  assert.match(local, /receiptForm\.lines\[item\.id\]/)
  assert.match(local, /localPurchasingApi\.receivePurchaseOrder\([\s\S]*supplier_reference: receiptForm\.supplier_reference,[\s\S]*lines/)
  assert.match(local, /outcome !== 'committed_local'/)
  assert.match(purchasing, /Quantity received/)
  assert.match(purchasing, /Receiving stock location/)
  for (const phrase of ['partial delivery can be recorded separately', 'cloud-connected purchasing workflow', 'select the receiving stock location', 'records the order quantities']) assert.ok(manual.includes(phrase), phrase)
})

test('current proof guidance reflects scoped local and cloud limits and viewing actions', () => {
  assert.match(proof, /const MAX_PROOF_BYTES = 8 \* 1024 \* 1024/)
  assert.match(proof, /const MAX_LOCAL_PROOF_BYTES = 600 \* 1024/)
  assert.match(proof, /localAuthority \? MAX_LOCAL_PROOF_BYTES : MAX_PROOF_BYTES/)
  assert.match(proof, /new Set\(\['application\/pdf', 'image\/jpeg', 'image\/png'\]\)/)
  assert.match(proof, /canUpload &&/)
  assert.match(proof, /Attach proof/)
  assert.match(proof, /'Opening…' : 'View'/)
  assert.match(proof, /cashup\.proof_content/)
  assert.match(proof, /createCashupProofSignedUrl/)
  for (const phrase of ['submitted cash-up', 'Attach proof', 'PDF, JPG or PNG', 'local Bar limit is 600 KB', 'cloud limit is 8 MB', 'Choose View']) assert.ok(manual.includes(phrase), phrase)
})
