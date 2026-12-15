/** Extend the guarded nonce/loopback Day Use runner; never targets a supplied URL. */
import { readFile, writeFile, unlink, mkdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const evidence = join(root, 'docs/engineering/day-use/reporting-evidence-2026-11-13')
await mkdir(evidence, { recursive: true })
const name = `.day-use-reporting-${randomBytes(6).toString('hex')}.mjs`
const generated = join(root, 'scripts', name)
let source = await readFile(join(root, 'scripts/day-use-disposable-sql-20261112.mjs'), 'utf8')
source = source.replaceAll('luna-followup-evidence-2026-11-12', 'reporting-evidence-2026-11-13')
source = source.replaceAll('scripts/day-use-disposable-sql-20261112.mjs', `scripts/${name}`)
const marker = "  await sqlClient.end()\n  writeFileSync(join(work, 'results.json')"
if (!source.includes(marker)) throw new Error('Guarded runner insertion point changed')
source = source.replace(marker, `
  await (await import('../tests/helpers/day-use-reporting-acceptance.mjs')).run({ client:sqlClient, root, work, lodge, lodge2, record });
${marker}`)
await writeFile(generated, source, { flag: 'wx' })
await writeFile(join(evidence, 'runner-source.mjs'), source)
try { await import(pathToFileURL(generated).href) } finally { await unlink(generated) }
