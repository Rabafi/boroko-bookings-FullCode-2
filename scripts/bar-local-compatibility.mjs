import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Reject extra payload files as well as missing ones before packaging.
export function verifyBarStageFileList(actual, manifestFiles) {
  const expected = new Set(Object.keys(manifestFiles))
  const found = new Set(actual.filter(name => name !== 'manifest.json'))
  for (const name of found) if (!expected.has(name)) throw Error(`Unexpected staged file: ${name}`)
  for (const name of expected) if (!found.has(name)) throw Error(`Missing staged file: ${name}`)
}

// Packaging checks supplement the live capabilities handshake. They cannot
// establish that a database was migrated successfully.
export async function verifyBarLocalCompatibility(root, stage) {
  const migrations = readdirSync(join(root, 'services/bar-local/db/migrations'))
    .filter(name => /^\d{4}_.+\.sql$/.test(name)).sort()
  if (!migrations.length) throw Error('No local Bar migrations found.')
  const versions = migrations.map(name => name.slice(0, 4))
  if (new Set(versions).size !== versions.length) throw Error('Duplicate local Bar migration version.')
  const latest = versions.at(-1)
  const registry = await import(pathToFileURL(join(stage, 'server/node_modules/@tsa-bonno/bar-contracts/dist/index.js')).href)
  if (!registry.COMMANDS || !registry.QUERIES) throw Error('The staged Bar contract registry is missing.')
  const commands = Object.keys(registry.COMMANDS).length
  const queries = Object.keys(registry.QUERIES).length
  for (const client of ['src/main/bar-local/client.js', 'legacy-pos/src/main/bar-local/client.js']) {
    const source = readFileSync(join(root, client), 'utf8')
    const migrationPins = [...source.matchAll(/body\.migration_version\s*<\s*'(\d{4})'/g)]
    const commandPins = [...source.matchAll(/body\.command_count\s*!==\s*(\d+)/g)]
    const queryPins = [...source.matchAll(/body\.query_count\s*!==\s*(\d+)/g)]
    if (migrationPins.length !== 1 || commandPins.length !== 1 || queryPins.length !== 1) {
      throw Error(`Cannot identify the capabilities contract in ${client}.`)
    }
    if (migrationPins[0][1] !== latest || Number(commandPins[0][1]) !== commands || Number(queryPins[0][1]) !== queries) {
      throw Error(`Local Bar capabilities mismatch in ${client}. Expected migration ${latest}, ${commands} commands and ${queries} queries from the staged contract.`)
    }
  }
  return { migration: latest, commands, queries }
}
