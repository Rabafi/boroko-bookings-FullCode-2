import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { COMMANDS, QUERIES } from '@tsa-bonno/bar-contracts'

test('both desktop handshake pins match the built service registry and latest migration', () => {
  const migrations = readdirSync(new URL('../db/migrations/', import.meta.url))
    .filter(name => /^\d{4}_.+\.sql$/.test(name)).sort()
  assert.ok(migrations.length)
  const latest = migrations.at(-1).slice(0, 4)
  for (const path of ['../../../src/main/bar-local/client.js', '../../../legacy-pos/src/main/bar-local/client.js']) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8')
    const commands = source.match(/body\.command_count\s*!==\s*(\d+)/)
    const queries = source.match(/body\.query_count\s*!==\s*(\d+)/)
    const minimum = source.match(/body\.migration_version\s*<\s*['"](\d{4})['"]/)
    assert.ok(commands && queries && minimum, `${path} has a strict handshake`)
    assert.equal(Number(commands[1]), Object.keys(COMMANDS).length, path)
    assert.equal(Number(queries[1]), Object.keys(QUERIES).length, path)
    assert.equal(minimum[1], latest, path)
  }
})
