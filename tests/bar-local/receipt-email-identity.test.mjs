import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { registerBarLocalIpc } from '../../src/main/bar-local/electronRuntime.js'
import { createLocalBarReceiptEmailConfigStore } from '../../src/main/bar-local/receiptEmailConfig.js'

test('receipt settings bind to the authenticated canonical owner and reject conflicting or unprivileged identities', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bar-receipt-identity-'))
  const storage = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() }
  const handlers = new Map()
  const runtime = registerBarLocalIpc({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    app: { getPath: () => dir, once() {} }, safeStorage: storage, buildProductId: 'hospitality-pos' })
  t.after(() => { runtime.close(); rmSync(dir, { recursive: true, force: true }) })
  const business = '6b03e0c1-9654-4dd5-a32c-84a2cb712df1'
  const owner = '23a743f8-113f-467e-996b-42db36769e45'
  let status = { authority_mode: 'bar_local', session_active: true, session: { business_id: business,
    staff: { staff_id: owner, role: 'owner', capabilities: ['settings.manage'] } } }
  runtime.servingStatus = () => status
  const call = (name, ...args) => handlers.get(`barLocal:${name}`)({}, ...args)
  assert.equal((await call('receiptEmailConfigStatus')).status, 'unset')
  const saved = await call('saveReceiptEmailConfig', { host: 'smtp.example.test', port: 587, user: 'bar',
    password: 'fixture-password', from: 'bar@example.test' })
  assert.equal(saved.success, true)
  assert.equal(createLocalBarReceiptEmailConfigStore({ userDataPath: dir, safeStorage: storage }).get(business).updated_by, owner)
  assert.equal(Object.hasOwn(await call('receiptEmailConfigStatus'), 'pass'), false)
  status.session.staff = { staff_id: owner, id: business, role: 'owner', capabilities: ['settings.manage'] }
  await assert.rejects(call('receiptEmailConfigStatus'), { code: 'AUTH_INVALID' })
  assert.equal((await call('receiptEmailStatus')).status, 'unavailable')
  status.session.staff = { staff_id: owner, role: 'cashier', capabilities: ['settings.manage'] }
  await assert.rejects(call('receiptEmailConfigStatus'), { code: 'CAPABILITY_DENIED' })
  status = { ...status, session_active: false }
  await assert.rejects(call('saveReceiptEmailConfig', {}), { code: 'AUTH_INVALID' })
})
