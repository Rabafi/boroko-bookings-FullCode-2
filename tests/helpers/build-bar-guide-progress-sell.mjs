import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createOwnedTestDirectory, cleanupOwnedTestDirectory } from './owned-test-directory.mjs'

// Rebuild only a disposable copy of the unapproved source draft. The historical
// directory has no retained PDF, so this result is explicitly a new scratch.
export function buildBarGuideProgressScratch(source) {
  const base = path.join(process.cwd(), 'tmp')
  fs.mkdirSync(base, { recursive: true })
  const scratch = createOwnedTestDirectory(base, 'bar-sell-guide-scratch-')
  for (const file of ['content', 'screenshots', 'build_candidate.py', 'task-page-ranges.csv']) {
    fs.cpSync(path.join(source, file), path.join(scratch, file), { recursive: true })
  }
  // The retained Sell draft has an empty screenshot tree. Use the sibling
  // semantic-review draft's same-named images for this new scratch only.
  const imageSource = path.join(path.dirname(source), 'draft-v11-semantic-review-01', 'screenshots')
  fs.cpSync(imageSource, path.join(scratch, 'screenshots'), { recursive: true })
  fs.writeFileSync(path.join(scratch, 'scratch-provenance.json'), JSON.stringify({
    source, screenshot_source: imageSource, status: 'New unapproved scratch, not a retained historical PDF'
  }, null, 2))
  const code = String.raw`import importlib.util,json,sys
from pathlib import Path
p=Path(sys.argv[1]).resolve()
s=importlib.util.spec_from_file_location('sell_scratch_builder',p/'build_candidate.py')
m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
m.HERE=p;m.CONTENT=p/'content/candidate-content.json';m.PDFDIR=p/'pdf'
m.build(json.loads(m.CONTENT.read_text(encoding='utf-8')),m.PDFDIR)`
  const result = spawnSync('python', ['-c', code, scratch], { encoding: 'utf8', timeout: 240000 })
  if (result.error || result.status !== 0) {
    cleanupOwnedTestDirectory(scratch)
    throw new Error('Sell scratch build failed: ' + (result.error?.message || result.stderr))
  }
  return scratch
}
