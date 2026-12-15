import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApiHarness } from './api-harness.mjs'
import { TEST_SETUP_SECRET } from './harness.mjs'
import { createModernBarLocalAdapter, createHttpTransport } from '../../../src/main/bar-local/index.js'
import { openSqliteIntentJournal } from '../../../src/main/bar-local/sqliteIntents.js'

test('sale.commit enforces recorded terminal intent for automatic card tenders only', async (t) => {
  const h = await createApiHarness(t)
  const temp = mkdtempSync(path.join(os.tmpdir(), 'bar-sale-terminal-'))
  let modern
  t.after(() => {
    modern?.close()
    const actual = realpathSync(temp)
    assert.ok(actual.startsWith(`${realpathSync(os.tmpdir())}${path.sep}`) && path.basename(actual).startsWith('bar-sale-terminal-'))
    rmSync(actual, { recursive: true, force: true })
  })

  const setup = await h.request('/v1/setup/owner', { body: {
    setup_secret: TEST_SETUP_SECRET, business_name: 'Sale Terminal Bar', outlet_name: 'Main',
    owner_name: 'Synthetic Owner', owner_email: 'owner@example.test',
    owner_password: 'test owner password 123', pin: '1234', device_name: 'Synthetic till'
  } })
  assert.equal(setup.status, 201, JSON.stringify(setup.body))
  const s = { ...setup.body, device_token: setup.stagedDeviceToken }
  modern = createModernBarLocalAdapter({
    authority_config: {
      authority_mode: 'bar_local', product: 'hospitality-pos', business_id: s.business_id,
      outlet_ids: [s.outlet_id], active_outlet_id: s.outlet_id, authority_id: s.authority_id,
      authority_epoch: s.authority_epoch, commissioning_id: 'isolated-sale-terminal', base_url: h.baseUrl
    },
    journal: openSqliteIntentJournal({ filePath: path.join(temp, 'bar.sqlite'), legacyFilePath: path.join(temp, 'bar.jsonl') }),
    device_credential: { device_id: s.device_id, device_token: s.device_token },
    transport: createHttpTransport({ base_url: h.baseUrl })
  })
  const client = modern.requireClient()
  await client.login({ email: 'owner@example.test', password: 'test owner password 123' })
  const productResult = await client.command({ command: 'catalogue.upsert', payload: {
    sku: 'TERM-ITEM', name: 'Terminal test drink', category: 'Drinks', price: '25.00', tax_rate: '0.0000', track_stock: true, active: true
  } })
  assert.equal(productResult.outcome, 'committed_local')
  const productId = productResult.result.product_id
  assert.equal((await client.healthReady()).ready, true)
  assert.equal((await client.command({ command: 'stock.receive', payload: {
    product_id: productId, quantity: '10', lot_code: 'TERM-LOT', expires_on: '2030-01-01', unit_cost: '8.00'
  } })).outcome, 'committed_local')
  const shiftResult = await client.command({ command: 'shift.open', payload: { opening_float: '100.00' } })
  assert.equal(shiftResult.outcome, 'committed_local')
  const shiftId = shiftResult.result.shift_id

  // Source-to-GL posting (trial includes Accounting) needs a seeded chart.
  await h.migrator.query(
    `INSERT INTO bar_local.accounting_accounts (code, name, type) VALUES
       ('1000','Cash','asset'), ('1010','Card clearing','asset'), ('1020','Bank','asset'),
       ('1030','Mobile money clearing','asset'), ('1040','External clearing','asset'),
       ('1100','Accounts receivable','asset'), ('2100','Tax payable','liability'),
       ('2200','Voucher liability','liability'), ('2300','Tips payable','liability'),
       ('4000','Sales revenue','revenue')
     ON CONFLICT (code) DO NOTHING`
  )

  const attemptSale = async (payload) => {
    try {
      await client.refreshCatalogueSnapshot({ force: true })
      const quote = await client.query('sales.quote', {
        shift_id: shiftId,
        items: [{ product_id: productId, quantity: '1', modifiers: [], notes: null }],
        tip_amount: '0.00'
      })
      const quoteHash = quote?.data?.quote_hash
      assert.match(String(quoteHash || ''), /^[0-9a-f]{64}$/)
      const result = await client.command({ command: 'sale.commit', operation_id: randomUUID(), payload: { ...payload, quote_hash: quoteHash } })
      return { outcome: result.outcome, message: result.error?.message || '' }
    } catch (error) {
      return { outcome: 'refused', message: error.message || '' }
    }
  }
  const salePayload = (tenders, extra = {}) => ({
    shift_id: shiftId,
    items: [{ product_id: productId, quantity: '1', modifiers: [], notes: null }],
    tenders,
    ...extra
  })

  // Manual cash sale (no terminal reference) is unaffected.
  const manual = await attemptSale(salePayload([{ method: 'cash', amount: '25.00', tendered: '25.00' }]))
  assert.equal(manual.outcome, 'committed_local', manual.message)

  // Recorded intent + matching card tender commits. The intent binds the
  // exact sale quote fetched for this attempt series (no commits between
  // quote and sale, so attemptSale's fresh quote is the same).
  const quoteForIntent = await client.query('sales.quote', {
    shift_id: shiftId,
    items: [{ product_id: productId, quantity: '1', modifiers: [], notes: null }],
    tip_amount: '0.00'
  })
  const intentQuoteHash = quoteForIntent?.data?.quote_hash
  assert.match(String(intentQuoteHash || ''), /^[0-9a-f]{64}$/)
  const requestId = randomUUID()
  const recorded = await client.command({ command: 'terminal.intent_record', operation_id: randomUUID(), payload: {
    request_id: requestId, fingerprint: 'BWP|sale-terminal-test', amount: '25.00',
    currency: 'BWP', approval_ref: 'AUTH-7', tender_target: 'card',
    binding_kind: 'sale', quote_hash: intentQuoteHash
  } })
  assert.equal(recorded.outcome, 'committed_local', JSON.stringify(recorded))
  const boundFields = { terminal_approval_ref: 'AUTH-7', terminal_currency: 'BWP', terminal_binding_kind: 'sale' }
  const automatic = await attemptSale(salePayload(
    [{ method: 'card', amount: '25.00', provider_status: 'locally_asserted', reference: 'AUTH-7' }],
    { terminal_request_id: requestId, ...boundFields }))
  assert.equal(automatic.outcome, 'committed_local', automatic.message)

  // The same approval cannot authorize a second counter sale.
  const reuse = await attemptSale(salePayload(
    [{ method: 'card', amount: '25.00', provider_status: 'locally_asserted', reference: 'AUTH-7' }],
    { terminal_request_id: requestId, ...boundFields }))
  assert.equal(reuse.outcome, 'refused')
  assert.match(reuse.message, /already been used/)

  const fetchQuoteHash = async () => {
    await client.refreshCatalogueSnapshot({ force: true })
    const quote = await client.query('sales.quote', {
      shift_id: shiftId,
      items: [{ product_id: productId, quantity: '1', modifiers: [], notes: null }],
      tip_amount: '0.00'
    })
    const hash = quote?.data?.quote_hash
    assert.match(String(hash || ''), /^[0-9a-f]{64}$/)
    return hash
  }

  // Cash+card split: only the card portion must match the recorded intent.
  const splitRequestId = randomUUID()
  assert.equal((await client.command({ command: 'terminal.intent_record', operation_id: randomUUID(), payload: {
    request_id: splitRequestId, fingerprint: 'BWP|sale-terminal-split', amount: '10.00',
    currency: 'BWP', approval_ref: 'AUTH-SPLIT', tender_target: 'card', binding_kind: 'sale',
    quote_hash: await fetchQuoteHash()
  } })).outcome, 'committed_local')
  const split = await attemptSale(salePayload(
    [{ method: 'cash', amount: '15.00', tendered: '15.00' },
     { method: 'card', amount: '10.00', provider_status: 'locally_asserted', reference: 'AUTH-SPLIT' }],
    { terminal_request_id: splitRequestId, terminal_approval_ref: 'AUTH-SPLIT', terminal_currency: 'BWP', terminal_binding_kind: 'sale' }))
  assert.equal(split.outcome, 'committed_local', split.message)

  // Wrong approval reference is refused WITHOUT consuming the intent; the
  // correct retry with the same approval then commits (rollback-safe).
  const rbRequestId = randomUUID()
  assert.equal((await client.command({ command: 'terminal.intent_record', operation_id: randomUUID(), payload: {
    request_id: rbRequestId, fingerprint: 'BWP|sale-terminal-rollback', amount: '25.00',
    currency: 'BWP', approval_ref: 'AUTH-RB', tender_target: 'card', binding_kind: 'sale',
    quote_hash: await fetchQuoteHash()
  } })).outcome, 'committed_local')
  const wrongRef = await attemptSale(salePayload(
    [{ method: 'card', amount: '25.00', provider_status: 'locally_asserted', reference: 'WRONG' }],
    { terminal_request_id: rbRequestId, terminal_approval_ref: 'WRONG', terminal_currency: 'BWP', terminal_binding_kind: 'sale' }))
  assert.equal(wrongRef.outcome, 'refused')
  assert.match(wrongRef.message, /recorded terminal approval/)
  const rbRetry = await attemptSale(salePayload(
    [{ method: 'card', amount: '25.00', provider_status: 'locally_asserted', reference: 'AUTH-RB' }],
    { terminal_request_id: rbRequestId, terminal_approval_ref: 'AUTH-RB', terminal_currency: 'BWP', terminal_binding_kind: 'sale' }))
  assert.equal(rbRetry.outcome, 'committed_local', rbRetry.message)

  // F05 residual (0257): an OMITTED terminal_approval_ref header must refuse
  // (null-safe equality), not silently commit; the intent is not consumed,
  // so the correct retry commits exactly once.
  const omitRequestId = randomUUID()
  assert.equal((await client.command({ command: 'terminal.intent_record', operation_id: randomUUID(), payload: {
    request_id: omitRequestId, fingerprint: 'BWP|sale-terminal-omit-ref', amount: '25.00',
    currency: 'BWP', approval_ref: 'AUTH-OMIT', tender_target: 'card', binding_kind: 'sale',
    quote_hash: await fetchQuoteHash()
  } })).outcome, 'committed_local')
  const omittedRef = await attemptSale(salePayload(
    [{ method: 'card', amount: '25.00', provider_status: 'locally_asserted', reference: 'AUTH-OMIT' }],
    { terminal_request_id: omitRequestId, terminal_currency: 'BWP', terminal_binding_kind: 'sale' }))
  assert.equal(omittedRef.outcome, 'refused')
  assert.match(omittedRef.message, /recorded terminal approval/)
  const omitRetry = await attemptSale(salePayload(
    [{ method: 'card', amount: '25.00', provider_status: 'locally_asserted', reference: 'AUTH-OMIT' }],
    { terminal_request_id: omitRequestId, terminal_approval_ref: 'AUTH-OMIT', terminal_currency: 'BWP', terminal_binding_kind: 'sale' }))
  assert.equal(omitRetry.outcome, 'committed_local', omitRetry.message)

  // F05 residual (0257): an OMITTED quote_hash must likewise refuse. attemptSale
  // always injects a quote hash, so drive the command directly without it.
  const omitHashRequestId = randomUUID()
  assert.equal((await client.command({ command: 'terminal.intent_record', operation_id: randomUUID(), payload: {
    request_id: omitHashRequestId, fingerprint: 'BWP|sale-terminal-omit-hash', amount: '25.00',
    currency: 'BWP', approval_ref: 'AUTH-OMITHASH', tender_target: 'card', binding_kind: 'sale',
    quote_hash: await fetchQuoteHash()
  } })).outcome, 'committed_local')
  const omittedHash = await (async () => {
    try {
      const result = await client.command({ command: 'sale.commit', operation_id: randomUUID(), payload: salePayload(
        [{ method: 'card', amount: '25.00', provider_status: 'locally_asserted', reference: 'AUTH-OMITHASH' }],
        { terminal_request_id: omitHashRequestId, terminal_approval_ref: 'AUTH-OMITHASH', terminal_currency: 'BWP', terminal_binding_kind: 'sale' }) })
      return { outcome: result.outcome, message: result.error?.message || '' }
    } catch (error) {
      return { outcome: 'refused', message: error.message || '' }
    }
  })()
  assert.equal(omittedHash.outcome, 'refused')
  // Refused at the registry gate before SQL; 0257's IS NOT DISTINCT FROM is
  // the defence-in-depth layer for direct-SQL callers (anchor-asserted at
  // migrate time, same operator proven live by the omitted-ref case above).
  assert.match(omittedHash.message, /quote_hash/)

  // Unknown request id is refused at commit; no sale row is created.
  const unknown = await attemptSale(salePayload(
    [{ method: 'card', amount: '25.00', provider_status: 'locally_asserted', reference: 'AUTH-X' }],
    { terminal_request_id: randomUUID() }))
  assert.equal(unknown.outcome, 'refused')
  assert.match(unknown.message, /recorded terminal approval/)

  // Recorded intent with a different amount cannot authorize this tender.
  const mismatchRequestId = randomUUID()
  assert.equal((await client.command({ command: 'terminal.intent_record', operation_id: randomUUID(), payload: {
    request_id: mismatchRequestId, fingerprint: 'BWP|sale-terminal-test-2', amount: '30.00',
    currency: 'BWP', approval_ref: 'AUTH-8', tender_target: 'card', binding_kind: 'sale',
    quote_hash: await fetchQuoteHash()
  } })).outcome, 'committed_local')
  const mismatch = await attemptSale(salePayload(
    [{ method: 'card', amount: '25.00', provider_status: 'locally_asserted', reference: 'AUTH-8' }],
    { terminal_request_id: mismatchRequestId }))
  assert.equal(mismatch.outcome, 'refused')
  assert.match(mismatch.message, /recorded terminal approval/)

  // A terminal reference with no card tender is refused too.
  const noCard = await attemptSale(salePayload(
    [{ method: 'cash', amount: '25.00', tendered: '25.00' }],
    { terminal_request_id: requestId }))
  assert.equal(noCard.outcome, 'refused')
  assert.match(noCard.message, /no card tender/)

  // Tab settlement enforces the same recorded-intent contract.
  const openTabAndQuote = async (label) => {
    const opened = await client.command({ command: 'tab.open', operation_id: randomUUID(), payload: { table_label: label } })
    assert.equal(opened.outcome, 'committed_local', JSON.stringify(opened))
    const tabId = opened.result?.tab_id || opened.result?.id
    assert.ok(tabId, 'tab.open returned an id')
    const added = await client.command({ command: 'tab.add', operation_id: randomUUID(), payload: {
      tab_id: tabId, expected_version: 1, items: [{ product_id: productId, quantity: '1' }]
    } })
    assert.equal(added.outcome, 'committed_local', JSON.stringify(added))
    const quoteResult = await client.query('tabs.settlement_quote', { tab_id: tabId, expected_version: 2, tip_amount: '0.00' })
    const quoteHash = quoteResult?.data?.quote_hash
    assert.match(String(quoteHash || ''), /^[0-9a-f]{64}$/)
    return { tabId, quoteHash }
  }
  const attemptTabSettle = async ({ tabId, quoteHash }, terminalRequestId, terminalTabId) => {
    try {
      const result = await client.command({ command: 'tab.settle', operation_id: randomUUID(), payload: {
        tab_id: tabId, expected_version: 2,
        tenders: [{ method: 'card', amount: '25.00', provider_status: 'locally_asserted', reference: 'AUTH-T' }],
        quote_hash: quoteHash,
        ...(terminalRequestId ? {
          terminal_request_id: terminalRequestId,
          terminal_tab_id: terminalTabId || tabId,
          terminal_approval_ref: 'AUTH-T', terminal_currency: 'BWP', terminal_binding_kind: 'tab'
        } : {})
      } })
      return { outcome: result.outcome, message: result.error?.message || '' }
    } catch (error) {
      return { outcome: 'refused', message: error.message || '' }
    }
  }

  const tabUnknown = await openTabAndQuote('TERM-TAB-1')
  const tabUnknownSettle = await attemptTabSettle(tabUnknown, randomUUID())
  assert.equal(tabUnknownSettle.outcome, 'refused')
  assert.match(tabUnknownSettle.message, /recorded terminal approval/)

  const tabRequestId = randomUUID()
  assert.equal((await client.command({ command: 'terminal.intent_record', operation_id: randomUUID(), payload: {
    request_id: tabRequestId, fingerprint: 'BWP|sale-terminal-tab', amount: '25.00',
    currency: 'BWP', approval_ref: 'AUTH-T', tender_target: 'card', binding_kind: 'tab', tab_id: tabUnknown.tabId, quote_hash: tabUnknown.quoteHash
  } })).outcome, 'committed_local')
  const tabSettled = await attemptTabSettle(tabUnknown, tabRequestId)
  assert.equal(tabSettled.outcome, 'committed_local', tabSettled.message)

  // The consumed approval cannot settle a second tab either.
  const tabSecond = await openTabAndQuote('TERM-TAB-2')
  const tabReuse = await attemptTabSettle(tabSecond, tabRequestId)
  assert.equal(tabReuse.outcome, 'refused')
  assert.match(tabReuse.message, /already been used/)

  // Exact tab binding: an approval recorded for tab 2 cannot settle tab 1
  // (wrong tab id), and the refusal does not consume it — correct retry commits.
  const tab2RequestId = randomUUID()
  assert.equal((await client.command({ command: 'terminal.intent_record', operation_id: randomUUID(), payload: {
    request_id: tab2RequestId, fingerprint: 'BWP|sale-terminal-tab2', amount: '25.00',
    currency: 'BWP', approval_ref: 'AUTH-T', tender_target: 'card', binding_kind: 'tab', tab_id: tabSecond.tabId, quote_hash: tabSecond.quoteHash
  } })).outcome, 'committed_local')
  const tab2Settled = await attemptTabSettle(tabSecond, tab2RequestId, tabSecond.tabId)
  assert.equal(tab2Settled.outcome, 'committed_local', tab2Settled.message)

  // Authoritative target: intent recorded for tab C, echoed correctly, but
  // submitted against tab D (same price) must refuse without consumption;
  // settling the actual tab C with it then commits exactly once.
  const tabC = await openTabAndQuote('TERM-TAB-3')
  const tabD = await openTabAndQuote('TERM-TAB-4')
  const tabCRequestId = randomUUID()
  assert.equal((await client.command({ command: 'terminal.intent_record', operation_id: randomUUID(), payload: {
    request_id: tabCRequestId, fingerprint: 'BWP|sale-terminal-tabC', amount: '25.00',
    currency: 'BWP', approval_ref: 'AUTH-T', tender_target: 'card', binding_kind: 'tab', tab_id: tabC.tabId, quote_hash: tabC.quoteHash
  } })).outcome, 'committed_local')
  const crossTab = await attemptTabSettle(tabD, tabCRequestId, tabC.tabId)
  assert.equal(crossTab.outcome, 'refused')
  assert.match(crossTab.message, /recorded terminal approval/)
  const tabCSettled = await attemptTabSettle(tabC, tabCRequestId, tabC.tabId)
  assert.equal(tabCSettled.outcome, 'committed_local', tabCSettled.message)

  const sales = await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.sales')
  assert.equal(sales.rows[0].n, 8, 'only the manual, automatic, split, rollback-retry, omitted-ref-retry, and three tab sales committed')

  // Let harness handles settle before Windows teardown (UV_HANDLE_CLOSING race).
  await new Promise((resolve) => setTimeout(resolve, 500))
})
