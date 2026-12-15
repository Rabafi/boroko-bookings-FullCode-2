// Follow-up probe (§1 completion): full-tuple reuse guards + 0267 wiring.
// Reconstructed from the two reported scenarios; synthetic only (fake fetch).
// Run from repo root: node docs/engineering/bar-local-first/handoff-2026-12-14/followup-terminal-probe.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const repo = process.cwd()
const modern = await import(pathToFileURL(path.join(repo, 'src/main/hardware/posHardwareAdapter.js')))
const modernJournal = await import(pathToFileURL(path.join(repo, 'src/main/hardware/terminalDispatchJournal.js')))
const legacy = await import(pathToFileURL(path.join(repo, 'legacy-pos/src/main/hardware/posHardwareAdapter.js')))
const legacyJournal = await import(pathToFileURL(path.join(repo, 'legacy-pos/src/main/hardware/terminalDispatchJournal.js')))

const settings = {
  payment_terminal_mode: 'local_bridge',
  payment_terminal_provider: 'Synthetic',
  payment_terminal_bridge_url: 'http://127.0.0.1:9876/no-network',
  payment_terminal_timeout_ms: 1000
}

function qualified(overrides = {}) {
  return {
    amount: 20,
    currency: 'BWP',
    request_id: randomUUID(),
    fingerprint: 'v3:original-fingerprint',
    checkout_id: randomUUID(),
    planned_operation_id: randomUUID(),
    quote_hash: 'a'.repeat(64),
    tip_amount: '0.00',
    shift_id: randomUUID(),
    operator_id: randomUUID(),
    outlet_id: randomUUID(),
    device_id: randomUUID(),
    business_id: randomUUID(),
    authority_id: randomUUID(),
    authority_epoch: 3,
    binding_kind: 'sale',
    ...overrides
  }
}

async function scenario(adapter, journal, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `followup-${label}-`))
  journal.setTerminalDispatchJournalPath(path.join(dir, 'journal.jsonl'))
  let sends = 0
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    sends += 1
    const body = JSON.parse(init.body)
    return new Response(JSON.stringify({
      approved: true, auth_code: 'AUTH-PROBE', amount: 20, currency: 'BWP', request_id: body.request_id
    }))
  }
  try {
    // (a) repeat request A with changed fingerprint/operator/quote
    const a = qualified()
    const first = await adapter.sendPaymentTerminalTotal(settings, a)
    const sendsAfterFirst = sends
    const repeatChanged = await adapter.sendPaymentTerminalTotal(settings, {
      ...a,
      fingerprint: 'v3:changed-fingerprint',
      operator_id: randomUUID(),
      quote_hash: 'b'.repeat(64)
    })
    const aResult = {
      firstApproved: first?.approved === true,
      sendsAfterFirst,
      repeatRecovered: repeatChanged?.recovered === true,
      repeatSuccess: repeatChanged?.success === true,
      repeatApprovalExposed: repeatChanged?.approval_code || null,
      repeatUnresolved: repeatChanged?.unresolved === true,
      sendsTotal: sends
    }
    // (b) request B, same checkout + planned operation, new request id
    const beforeB = sends
    const b = await adapter.sendPaymentTerminalTotal(settings, {
      ...a,
      request_id: randomUUID()
    })
    return {
      scenarioA_changedTupleRepeat: aResult,
      scenarioB_sameCheckoutNewRequest: {
        dispatchedAgain: sends > beforeB,
        sendsForB: sends - beforeB,
        bApproved: b?.approved === true,
        bUnresolved: b?.unresolved === true,
        totalProviderSends: sends
      }
    }
  } finally {
    globalThis.fetch = originalFetch
    journal.setTerminalDispatchJournalPath(null)
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const modernOut = await scenario(modern, modernJournal, 'modern')
const legacyOut = await scenario(legacy, legacyJournal, 'legacy')
console.log(JSON.stringify({ modern: modernOut, legacy: legacyOut }, null, 2))
