import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

// F42 attempted-egress matrix, SMTP/Main-process rows. The service-side
// rows (licence, reporting, encrypted recovery) are counted against a fake
// external destination in services/bar-local/tests/reporting-scenarios.test.mjs.
// Here we prove the Main-process mirror fails closed for every policy that
// is not 'full', and pin by source order that the SMTP transporter gate
// throws before any transporter is created (so no SMTP connection is ever
// attempted on a denied policy). Installed-build capture stays external.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { barNetworkPolicy, assertExternalNetworkAllowed, registerLocalBarModeDetector } = await import('../src/main/barNetworkPolicy.js')

const saved = process.env.BAR_LOCAL_NETWORK_POLICY
test.after(() => {
  if (saved === undefined) delete process.env.BAR_LOCAL_NETWORK_POLICY
  else process.env.BAR_LOCAL_NETWORK_POLICY = saved
})

const cases = [
  ['offline', 'offline'],
  ['licence_only', 'licence_only'],
  ['reporting_only', 'reporting_only'],
  ['full', 'full'],
  [undefined, 'offline'],
  ['', 'offline'],
  ['FULL', 'offline'],
  ['everything', 'offline']
]

for (const [raw, expected] of cases) {
  test(`network policy mirror: ${JSON.stringify(raw)} -> ${expected}`, () => {
    if (raw === undefined) delete process.env.BAR_LOCAL_NETWORK_POLICY
    else process.env.BAR_LOCAL_NETWORK_POLICY = raw
    assert.equal(barNetworkPolicy(), expected)
    if (expected === 'full') {
      // §2 purpose contract: nonsync egress under full is allowed only when
      // the workspace is proven NOT a local Bar; unknown workspace fails closed.
      const unregister = registerLocalBarModeDetector(() => false)
      try {
        assert.doesNotThrow(() => assertExternalNetworkAllowed())
        assert.doesNotThrow(() => assertExternalNetworkAllowed('nonsync'))
        assert.doesNotThrow(() => assertExternalNetworkAllowed('sync'))
      } finally { unregister() }
      assert.throws(
        () => assertExternalNetworkAllowed('nonsync'),
        (error) => error && error.code === 'NETWORK_POLICY',
        'unknown workspace must fail closed for nonsync egress'
      )
    } else {
      assert.throws(
        () => assertExternalNetworkAllowed(),
        (error) => error && error.code === 'NETWORK_POLICY',
        'denied policies must throw NETWORK_POLICY before any send is attempted'
      )
    }
  })
}

test('local Bar under full: nonsync (SMTP) blocked, sync purposes still allowed', () => {
  process.env.BAR_LOCAL_NETWORK_POLICY = 'full'
  const unregister = registerLocalBarModeDetector(() => true)
  try {
    assert.throws(
      () => assertExternalNetworkAllowed('nonsync'),
      (error) => error && error.code === 'NETWORK_POLICY',
      'local Bar must never send non-sync traffic, even under full'
    )
    assert.doesNotThrow(() => assertExternalNetworkAllowed('sync'))
  } finally { unregister() }
})

test('licence_only permits the licence purpose but never recovery sync or nonsync', () => {
  process.env.BAR_LOCAL_NETWORK_POLICY = 'licence_only'
  assert.doesNotThrow(() => assertExternalNetworkAllowed('licence'))
  assert.throws(
    () => assertExternalNetworkAllowed('sync'),
    (error) => error && error.code === 'NETWORK_POLICY',
    'encrypted-recovery sync stays full-only under licence_only'
  )
  assert.throws(
    () => assertExternalNetworkAllowed('nonsync'),
    (error) => error && error.code === 'NETWORK_POLICY',
    'nonsync stays refused under licence_only'
  )
})

test('SMTP transporter asserts the full-policy gate before creating a transporter', () => {
  const source = readFileSync(path.join(root, 'src/main/emailNotifications.js'), 'utf8')
  const gate = source.indexOf("assertExternalNetworkAllowed('nonsync')")
  const create = source.indexOf('nodemailer.createTransport(')
  assert.ok(gate > -1 && create > gate, 'createTransporter must assert the network gate before nodemailer.createTransport')
  const send = source.indexOf('export async function sendReceiptEmail')
  const transporterUse = source.indexOf('createTransporter(config)', send)
  assert.ok(send > -1 && transporterUse > send, 'sendReceiptEmail must send through the gated createTransporter')
})

test('service config and purpose transports recognize licence_only for the licence purpose only', () => {
  const config = readFileSync(path.join(root, 'services/bar-local/src/config.ts'), 'utf8')
  assert.match(config, /export type NetworkPolicy = 'offline' \| 'licence_only' \| 'reporting_only' \| 'full'/)
  const admin = readFileSync(path.join(root, 'services/bar-local/src/admin.ts'), 'utf8')
  assert.match(admin, /licence: \{ policies: \['licence_only', 'full'\], actions: \['sync_entitlement_grant'\] \}/)
  assert.match(admin, /encrypted_recovery: \{\s*policies: \['full'\]/)
  const coordinator = readFileSync(path.join(root, 'src/main/bar-local/entitlementDelivery.js'), 'utf8')
  assert.match(coordinator, /policy !== 'full' && policy !== 'licence_only'/)
})

test('Main Bar client network policy defaults closed until the service handshake proves it', () => {
  const source = readFileSync(path.join(root, 'src/main/bar-local/client.js'), 'utf8')
  assert.match(source, /this\.networkPolicy = 'offline'/)
})
