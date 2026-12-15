import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendTerminalDispatch,
  readTerminalDispatchRecords,
  setTerminalDispatchJournalPath
} from '../../src/main/hardware/terminalDispatchJournal.js'

test('dispatch journal appends durably and reads latest per request (R12)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsa-terminal-journal-'))
  const file = join(dir, 'terminal-dispatch.jsonl')
  setTerminalDispatchJournalPath(file)
  try {
    assert.equal(appendTerminalDispatch({ request_id: 'req-1', amount: 100, state: 'sent' }), true)
    assert.equal(appendTerminalDispatch({ request_id: 'req-1', amount: 100, state: 'approved', approval_code: 'A1' }), true)
    assert.equal(appendTerminalDispatch({ request_id: 'req-2', amount: 50, state: 'sent' }), true)
    const records = readTerminalDispatchRecords()
    assert.equal(records.length, 2)
    const byId = new Map(records.map((record) => [record.request_id, record]))
    assert.equal(byId.get('req-1').state, 'approved')
    assert.equal(byId.get('req-1').approval_code, 'A1')
    assert.equal(byId.get('req-2').state, 'sent')
  } finally {
    setTerminalDispatchJournalPath(null)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('unwritable journal reports failure so dispatch can fail closed (R12)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsa-terminal-journal-blocker-'))
  const blockerFile = join(dir, 'blocker')
  setTerminalDispatchJournalPath(join(blockerFile, 'journal.jsonl'))
  try {
    // A path beneath a regular file cannot be created on any platform.
    writeFileSync(blockerFile, 'x')
    assert.equal(appendTerminalDispatch({ request_id: 'req-x', state: 'sent' }), false)
  } finally {
    setTerminalDispatchJournalPath(null)
    rmSync(dir, { recursive: true, force: true })
  }
})
