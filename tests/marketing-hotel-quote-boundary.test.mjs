import test from 'node:test'
import assert from 'node:assert/strict'
import handler from '../marketing-site/netlify/functions/quote-download.js'

test('old Hotel quote tokens cannot download prices; other products still can', async () => {
  const oldFetch = globalThis.fetch, oldNetlify = globalThis.Netlify
  globalThis.Netlify = { env: { get: () => 'test' } }
  let product = 'hotel'
  globalThis.fetch = async () => new Response(JSON.stringify({ success: true, product_id: product, quote_payload: { product_id: product, lines: [] } }), { status: 200, headers: { 'content-type': 'application/json' } })
  try {
    const url = 'https://example.test/api/quote-download?token=' + 'x'.repeat(40)
    assert.equal((await handler(new Request(url))).status, 404)
    product = 'lodge-camp'
    assert.equal((await handler(new Request(url))).status, 200)
  } finally { globalThis.fetch = oldFetch; globalThis.Netlify = oldNetlify }
})
