import { createReadStream, existsSync } from 'node:fs'
import { lstat, readdir, realpath, readFile } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'

const normalized = value => path.resolve(value).toLowerCase()

// Shared by the runner and the explicit historical retirement tool. This guard
// never discovers a cluster and never stops a process.
export async function assertStoppedFixturePath({ work, data }) {
  if (normalized(data) !== normalized(path.join(work, 'pg-data')) ||
      normalized(await realpath(data)) !== normalized(data) ||
      existsSync(path.join(data, 'postmaster.pid'))) {
    throw new Error('Refusing fixture retirement: stopped data-directory identity is uncertain.')
  }
}

// Historical retirement also rejects every link/junction in the data tree and
// fingerprints its exact inventory. Never traverse a link.
export async function fingerprintFixtureTree(data) {
  const entries = []
  async function visit(directory, relative) {
    const info = await lstat(directory)
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Fixture directory is a link or is not a directory.')
    const names = (await readdir(directory)).sort()
    for (const name of names) {
      const full = path.join(directory, name)
      const rel = relative ? `${relative}/${name}` : name
      const entry = await lstat(full)
      if (entry.isSymbolicLink()) throw new Error(`Fixture contains a link: ${rel}`)
      if (entry.isDirectory()) {
        entries.push(`d ${rel}`)
        await visit(full, rel)
      } else if (entry.isFile()) {
        if (entry.nlink !== 1) throw new Error(`Fixture contains a hard link: ${rel}`)
        const digest = createHash('sha256')
        for await (const chunk of createReadStream(full)) digest.update(chunk)
        entries.push(`f ${rel} ${entry.size} ${entry.mtimeMs} ${digest.digest('hex')}`)
      } else throw new Error(`Fixture contains an unsupported entry: ${rel}`)
    }
  }
  await visit(data, '')
  return createHash('sha256').update(entries.join('\n')).digest('hex')
}

export async function assertHistoricalFixture({ work, data, spec, checkStopped }) {
  if (normalized(await realpath(work)) !== normalized(work)) throw new Error('Fixture root is a link.')
  await assertStoppedFixturePath({ work, data })
  const names = (await readdir(work)).sort()
  const expected = ['pg-data', ...Object.keys(spec.evidence)].sort()
  if (JSON.stringify(names) !== JSON.stringify(expected)) throw new Error('Unexpected fixture evidence entries.')
  for (const [name, expectedHash] of Object.entries(spec.evidence)) {
    const file = path.join(work, name)
    const entry = await lstat(file)
    if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) throw new Error(`Unsafe evidence: ${name}`)
    const hash = createHash('sha256').update(await readFile(file)).digest('hex')
    if (hash !== expectedHash) throw new Error(`Evidence changed: ${name}`)
  }
  const json = async name => JSON.parse(await readFile(path.join(work, name), 'utf8'))
  const [target, identity, results] = await Promise.all(['target.json', 'identity.json', 'results.json'].map(json))
  if (normalized(target.data) !== normalized(data) || normalized(identity.data) !== normalized(data) ||
      target.port !== spec.port || Number(identity.port) !== spec.port || target.database !== spec.database ||
      normalized(target.pgBin) !== normalized(spec.pgBin) || !/^PostgreSQL 17\.6\b/.test(identity.version)) {
    throw new Error('Historical fixture identity mismatch.')
  }
  const testName = spec.testName ?? 'service-tests'
  if (!['service-tests', 'next36-return-qualification'].includes(testName)) throw new Error('Unknown isolated test selection.')
  // Older runners omitted the stop result. An explicitly pinned shutdown log
  // can prove the historical shutdown, alongside the current pg_ctl check.
  let shutdownConfirmed = Array.isArray(results) && results.some(r => r.name === 'stop' && r.code === 0)
  if (!shutdownConfirmed && spec.shutdownLog) {
    if (!Object.hasOwn(spec.evidence, spec.shutdownLog) || !/^[a-z-]+\.log$/.test(spec.shutdownLog)) {
      throw new Error('Shutdown log must be pinned in the evidence inventory.')
    }
    const lines = (await readFile(path.join(work, spec.shutdownLog), 'utf8')).trimEnd().split(/\r?\n/)
    shutdownConfirmed = /database system is shut down\s*$/.test(lines.at(-1))
  }
  if (!Array.isArray(results) || !results.some(r => r.name === testName && r.code === 1) ||
      !shutdownConfirmed ||
      results.some(r => !r.log || normalized(r.log) !== normalized(path.join(work, `${r.name}.log`)))) {
    throw new Error('Completed failed tests and successful stop are required.')
  }
  await checkStopped()
  if (await fingerprintFixtureTree(data) !== spec.treeHash) throw new Error('Fixture data changed.')
  await assertStoppedFixturePath({ work, data })
  await checkStopped()
}
