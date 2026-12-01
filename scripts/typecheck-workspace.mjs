import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const evidenceDir = resolve(repoRoot, 'docs/engineering/typescript-migration/evidence')
const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')
const checks = [
  ['l01', 'typecheck:l01'],
  ['main', 'typecheck:main-surface'],
  ['preload', 'typecheck:preload'],
  ['desktop-renderer', 'typecheck:desktop-renderer-l03'],
  ['manager-and-booking', 'typecheck:web-l03'],
  ['legacy', 'typecheck:legacy-l03'],
  ['bar-contracts', 'typecheck:bar-contracts'],
  ['bar-local-service', 'typecheck:bar-local-service'],
  ['bar-local-finance', 'typecheck:bar-local-finance'],
  ['bar-local-storage', 'typecheck:bar-local-storage'],
]
const npmCli = process.env.npm_execpath ?? resolve(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
const results = []

mkdirSync(evidenceDir, { recursive: true })
for (const [name, script] of checks) {
  console.log(`[typecheck-workspace] ${script}`)
  const result = spawnSync(process.execPath, [npmCli, 'run', script], {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 128 * 1024 * 1024,
  })
  const launchError = result.error ? `${result.error.stack ?? result.error}\n` : ''
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}${launchError}`
  const logPath = resolve(evidenceDir, `L04-${name}-${stamp}.log`)
  writeFileSync(logPath, output)
  if (result.stdout) process.stdout.write(result.stdout.slice(-12000))
  if (result.stderr) process.stderr.write(result.stderr.slice(-12000))
  const exitCode = result.error ? 1 : (result.status ?? 1)
  results.push({ name, script, exitCode, launchError: result.error?.message ?? null, log: logPath, sha256: createHash('sha256').update(output).digest('hex') })
  console.log(`[typecheck-workspace] ${script}: exit ${exitCode}; ${logPath}`)
}

const reportPath = resolve(evidenceDir, `L04-workspace-typecheck-${stamp}.json`)
writeFileSync(reportPath, `${JSON.stringify({ generatedAt: new Date().toISOString(), typescript: '5.9.3', checks: results }, null, 2)}\n`)
console.log(`[typecheck-workspace] report: ${reportPath}`)
if (results.some((result) => result.exitCode !== 0)) process.exitCode = 1
