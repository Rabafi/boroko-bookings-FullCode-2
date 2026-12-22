import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const file = (name) => readFile(new URL(`../../src/renderer/src/components/hospitality-pos/${name}`, import.meta.url), 'utf8')

test('owner recovery keeps advanced controls collapsed and routes next steps to existing guarded operations', async () => {
  const panel = await file('BarRecoveryPanel.tsx')
  assert.match(panel, /<details className="bar-recovery-details" id="bar-recovery-owner-tools">/)
  assert.match(panel, /id="bar-recovery-primary-action"/)
  assert.match(panel, /\['reconnect_drive', 'review_space'\]\.includes\(protection.nextAction.kind\)/)
  assert.match(panel, /openAudit\('base', trigger\)/)
  assert.match(panel, /validateAuditReason\(auditReason\)\.ok/)
  assert.match(panel, /selectedBaseMatchesCurrent/)
  assert.match(panel, /parent instanceof HTMLDetailsElement\) parent.open = true/)
})

test('offline help is static and available on signed-out and replacement recovery surfaces', async () => {
  const [help, signIn, replacement] = await Promise.all([
    file('BarRecoveryHelp.jsx'), file('DatabaseRecoveryPanel.jsx'), file('BarReplacementRestoreWizard.jsx')
  ])
  assert.match(help, /Offline recovery help/)
  assert.doesNotMatch(help, /window\.|fetch\(|https?:\/\//)
  assert.match(signIn, /<BarRecoveryHelp\s*\/>/)
  assert.match(replacement, /<BarRecoveryHelp\s*\/>/)
})
