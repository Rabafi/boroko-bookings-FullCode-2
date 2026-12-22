import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseTrackerCsv, validateBarMasterEvidence } from '../scripts/validate-bar-master-evidence.mjs'

const folder = new URL('../docs/engineering/bar-master-2026-12-22/', import.meta.url)
const read = name => parseTrackerCsv(readFileSync(new URL(name, folder), 'utf8'))
const trackers = () => ({ sources: read('source-crosswalk.csv'), steps: read('next-step-gates.csv'), evidenceExists: () => true })

test('tracker CSV handles BOM, quotes, line breaks and malformed rows', () => {
  assert.deepEqual(parseTrackerCsv('\uFEFF"Id","Text"\r\n"A","one, ""two""\nthree"\r\n'), [{ Id: 'A', Text: 'one, "two"\nthree' }])
  assert.throws(() => parseTrackerCsv('a,b\n1'), /Invalid CSV row/)
  assert.throws(() => parseTrackerCsv('a\n"unterminated'), /Unterminated/)
})

test('current trackers have consistent counts, phase assignments and primary links', () => {
  assert.deepEqual(validateBarMasterEvidence(trackers()), [])
})

test('missing evidence, missing source links and premature gate claims fail closed', () => {
  const data = trackers()
  const id = data.sources[0].SourceId
  data.steps[0].SourceIds = data.steps[0].SourceIds.split(';').filter(source => source !== id).join(';')
  data.steps[0].Status = 'Verified'
  data.steps[1].Gate = 'Everyday experience'
  data.evidenceExists = () => false
  const errors = validateBarMasterEvidence(data)
  assert.ok(errors.some(error => error.includes(`${id}: missing primary link`)))
  assert.ok(errors.some(error => error.includes('verified step has unverified source cards')))
  assert.ok(errors.some(error => error.includes('incorrect phase gate')))
  assert.ok(errors.some(error => error.includes('missing or unsafe evidence')))
})

test('duplicate, deferred and unknown sources are rejected', () => {
  const data = trackers()
  data.sources[1].SourceId = data.sources[0].SourceId
  data.sources[2].SourceId = 'W13'
  data.steps[0].SourceIds += ';F999'
  const errors = validateBarMasterEvidence(data)
  assert.ok(errors.some(error => error.includes('Duplicate source')))
  assert.ok(errors.some(error => error.includes('Invalid or deferred source W13')))
  assert.ok(errors.some(error => error.includes('unknown source F999')))
})
