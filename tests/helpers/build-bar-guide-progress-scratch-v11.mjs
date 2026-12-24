import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'

let retained
const samePath = (a, b) => process.platform === 'win32'
  ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
  : path.resolve(a) === path.resolve(b)
const identity = (p) => {
  const s = fs.lstatSync(p)
  if (s.isSymbolicLink() || !samePath(fs.realpathSync(p), p)) throw new Error('Linked scratch path rejected: ' + p)
  return s
}
const sameIdentity = (a, b) => a.dev === b.dev && a.ino === b.ino
const fileDigest = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')

// Only paths exclusively created by this invocation are eligible for cleanup.
// Keep generated PDFs, logs and identity reports for review, including on failure.
export function createOwnedGuideScratch(draft) {
  draft = path.resolve(draft)
  if (!identity(draft).isDirectory()) throw new Error('Invalid guide draft')
  const parent = path.join(draft, 'scratch')
  try { fs.mkdirSync(parent) } catch (e) { if (e.code !== 'EEXIST') throw e }
  if (!identity(parent).isDirectory()) throw new Error('Invalid scratch parent')
  const root = path.join(parent, 'verification-' + crypto.randomUUID())
  fs.mkdirSync(root)
  const rootId = identity(root)
  const files = [], dirs = []
  function checkOwned(p, expected) {
    if (!samePath(path.dirname(root), parent)) throw new Error('Invalid scratch root')
    const rel = path.relative(root, p)
    if (!(rel === 'screenshots' || rel.startsWith('screenshots' + path.sep))
      || path.isAbsolute(rel) || rel.split(path.sep).includes('..')) throw new Error('Invalid screenshot child')
    if (!sameIdentity(identity(root), rootId)) throw new Error('Scratch root changed')
    const actual = identity(p)
    if (!sameIdentity(actual, expected)) throw new Error('Scratch item changed')
    return actual
  }
  function cleanup() {
    for (const [p, id] of [...files].reverse()) {
      try {
        const s = checkOwned(p, id)
        if (!s.isFile() || s.nlink !== 1 || s.size !== id.size || s.mtimeMs !== id.mtimeMs) throw new Error('Not an unchanged owned regular file')
        if (fileDigest(p) !== id.sha256) throw new Error('Screenshot content digest changed')
        checkOwned(p, id)
        fs.unlinkSync(p)
      } catch (e) { if (e.code !== 'ENOENT') process.stderr.write('Skipped scratch cleanup: ' + e.message + '\n') }
    }
    for (const [p, id] of [...dirs].reverse()) {
      try {
        if (checkOwned(p, id).isDirectory()) fs.rmdirSync(p)
      } catch (e) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(e.code)) process.stderr.write('Skipped scratch cleanup: ' + e.message + '\n') }
    }
  }
  // Exit is synchronous and runs after all callers in this process, even when
  // the build throws. Never recursively remove a directory or an old run.
  process.once('exit', cleanup)
  function copy(src, dest, retireScreenshots = false) {
    const s = identity(src)
    if (s.isDirectory()) {
      fs.mkdirSync(dest)
      if (retireScreenshots) dirs.push([dest, identity(dest)])
      for (const name of fs.readdirSync(src)) copy(path.join(src, name), path.join(dest, name), retireScreenshots)
    } else if (s.isFile()) {
      fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL)
      if (retireScreenshots) files.push([dest, { ...identity(dest), sha256: fileDigest(dest) }])
    } else throw new Error('Unsupported guide input: ' + src)
  }
  return { root, copy }
}

export function buildBarGuideProgressScratch() {
  if (retained) return retained
  const root = process.cwd()
  const draft = path.join(root, 'docs/audits/2026-10-09/bar-v10-continuation/draft-v11-semantic-review-01')
  const owned = createOwnedGuideScratch(draft)
  const scratch = owned.root
  for (const name of ['content', 'screenshots', 'build_candidate.py']) {
    owned.copy(path.join(draft, name), path.join(scratch, name), name === 'screenshots')
  }
  const code = String.raw`import importlib.util,json,sys
from pathlib import Path
S=Path(sys.argv[1]).resolve()
spec=importlib.util.spec_from_file_location('isolated_progress_scratch',S/'build_candidate.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
m.HERE=S;m.CONTENT=S/'content/candidate-content.json';m.PDFDIR=S/'pdf'
a,b=m.build(json.loads(m.CONTENT.read_text(encoding='utf-8')),m.PDFDIR)
print(json.dumps({'root':str(S),'manual':str(a),'quick_start':str(b)}))`
  const run = spawnSync('python', ['-c', code, scratch], { cwd: root, encoding: 'utf8', timeout: 240000, maxBuffer: 4 * 1024 * 1024 })
  fs.writeFileSync(path.join(scratch, 'build.log'), run.stdout + '\n' + run.stderr + '\nEXIT_CODE=' + run.status + '\n')
  if (run.error || run.status !== 0) throw new Error('Scratch build failed: ' + (run.error?.message || run.stdout + ' ' + run.stderr))
  const hash = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase()
  const record = { ...JSON.parse(run.stdout), content_sha256: hash(path.join(scratch, 'content/candidate-content.json')), builder_sha256: hash(path.join(scratch, 'build_candidate.py')), pdf_sha256: { manual: hash(path.join(scratch, 'pdf/Tsa-Bonno-Bar-Customer-Manual.pdf')), quick_start: hash(path.join(scratch, 'pdf/Tsa-Bonno-Bar-Quick-Start.pdf')) }, status: 'disposable progress scratch; not candidate/approval' }
  fs.writeFileSync(path.join(scratch, 'identity.json'), JSON.stringify(record, null, 2) + '\n')
  retained = scratch
  return scratch
}
