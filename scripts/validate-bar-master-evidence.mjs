import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const evidenceDir = 'docs/engineering/bar-master-2026-12-22'

// The trackers use RFC 4180 quoting, including embedded commas and newlines.
export function parseTrackerCsv(text) {
  const rows = []
  let row = [], field = '', quoted = false
  text = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++ }
      else quoted = !quoted
    } else if (!quoted && ch === ',') { row.push(field); field = '' }
    else if (!quoted && (ch === '\n' || ch === '\r')) {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field); rows.push(row); row = []; field = ''
    } else field += ch
  }
  if (quoted) throw new Error('Unterminated CSV field')
  if (field || row.length) { row.push(field); rows.push(row) }
  const [header, ...data] = rows
  if (!header?.length || new Set(header).size !== header.length) throw new Error('Invalid CSV header')
  return data.map((values, index) => {
    if (values.length !== header.length) throw new Error(`Invalid CSV row ${index + 2}`)
    return Object.fromEntries(header.map((key, i) => [key, values[i]]))
  })
}

const split = value => String(value || '').split(';').map(s => s.trim()).filter(Boolean)
const gateFor = n => n <= 16 ? 'Client readiness' : n <= 31 ? 'Feature completion' : 'Everyday experience'

// This checks tracker integrity only. File existence does not establish a pass,
// an installed qualification, or an independent acceptance decision.
export function validateBarMasterEvidence({ sources, steps, master, evidenceExists }) {
  const errors = []
  const sourceById = new Map()
  const stepById = new Map()
  const checkEvidence = (value, label) => {
    const refs = split(value)
    if (!refs.length) errors.push(`${label}: no evidence references`)
    for (const ref of refs) {
      if (!evidenceExists(ref)) errors.push(`${label}: missing or unsafe evidence ${ref}`)
    }
  }
  if (sources.length !== 157) errors.push(`Expected 157 source cards, got ${sources.length}`)
  if (steps.length !== 38) errors.push(`Expected 38 steps, got ${steps.length}`)
  for (const row of sources) {
    const id = row.SourceId
    if (!/^(?:F|V|R|W|S|A|B|G|CC|RS)\d+$/.test(id) || id === 'W13') errors.push(`Invalid or deferred source ${id}`)
    if (sourceById.has(id)) errors.push(`Duplicate source ${id}`)
    sourceById.set(id, row)
    if (!/^(Partial|Blocked|Unverified|Verified)$/.test(row.CurrentStatus || '')) errors.push(`${id}: invalid status`)
    if (!String(row.Remaining || '').trim() && row.CurrentStatus !== 'Verified') errors.push(`${id}: missing remaining proof`)
    checkEvidence(row.Evidence, id)
    if (!row.OriginalCard?.endsWith(`#next-${String(id).toLowerCase()}`)) errors.push(`${id}: original card anchor mismatch`)
    if (!row.MasterStep?.endsWith(`#dec20-${String(row.Next).slice(-2)}`)) errors.push(`${id}: master step anchor mismatch`)
  }
  for (const row of steps) {
    const n = Number(/^NEXT-(\d\d)$/.exec(row.Step)?.[1])
    if (!n || n > 38) errors.push(`Invalid step ${row.Step}`)
    if (stepById.has(row.Step)) errors.push(`Duplicate step ${row.Step}`)
    stepById.set(row.Step, row)
    if (row.Gate !== gateFor(n)) errors.push(`${row.Step}: incorrect phase gate`)
    if (!/^(Partial|Blocked|Unverified|Verified)$/.test(row.Status || '')) errors.push(`${row.Step}: invalid status`)
    if (!String(row.NextProof || '').trim()) errors.push(`${row.Step}: missing next proof`)
    checkEvidence(row.Evidence, row.Step)
    const ids = split(row.SourceIds)
    if (!ids.length || new Set(ids).size !== ids.length) errors.push(`${row.Step}: empty or duplicate source list`)
    for (const id of ids) if (!sourceById.has(id)) errors.push(`${row.Step}: unknown source ${id}`)
    if (row.Status === 'Verified' && ids.some(id => sourceById.get(id)?.CurrentStatus !== 'Verified')) {
      errors.push(`${row.Step}: verified step has unverified source cards`)
    }
  }
  for (let n = 1; n <= 38; n++) {
    const id = `NEXT-${String(n).padStart(2, '0')}`
    if (!stepById.has(id)) errors.push(`Missing ${id}`)
  }
  for (const [id, row] of sourceById) {
    if (!split(stepById.get(row.Next)?.SourceIds).includes(id)) errors.push(`${id}: missing primary link ${row.Next}`)
  }
  if (master !== undefined) {
    const start = master.indexOf('<a id="dec20-crosswalk">')
    const end = master.indexOf('<a id="dec20-acceptance">', start)
    if (start < 0 || end < 0) errors.push('Master crosswalk section missing')
    else {
      const section = master.slice(start, end)
      const links = [...section.matchAll(/^\| \[([A-Z]+\d+)\]\(#next-([a-z]+\d+)\).*? \| ([^|]+) \| \[NEXT-(\d\d)\]\(#dec20-(\d\d)\)/gm)]
      const seen = new Set()
      for (const [, id, anchor, auditStatus, num, target] of links) {
        if (seen.has(id)) errors.push(`Master duplicate source ${id}`)
        seen.add(id)
        if (anchor.toUpperCase() !== id || num !== target || sourceById.get(id)?.Next !== `NEXT-${num}`) errors.push(`${id}: master mapping mismatch`)
        if (sourceById.get(id)?.AuditStatus !== auditStatus.trim()) errors.push(`${id}: master audit status mismatch`)
      }
      if (seen.size !== 157) errors.push(`Master contains ${seen.size} source links, expected 157`)
      for (const id of sourceById.keys()) if (!seen.has(id)) errors.push(`${id}: absent from master`)
      const chapter = master.slice(master.indexOf('### NEXT-01'), master.indexOf('<a id="dec20-ledger-1">'))
      // Append a sentinel heading to capture the final section as well.
      const sectionMatches = [...(chapter + '\n### NEXT-END').matchAll(/^### (NEXT-\d\d) · ([^\r\n]+)([\s\S]*?)(?=^### NEXT-)/gm)]
      if (sectionMatches.length !== 38) errors.push(`Master contains ${sectionMatches.length} steps, expected 38`)
      for (const [, id, title, body] of sectionMatches) {
        const row = stepById.get(id)
        if (row?.Title !== title.trim()) errors.push(`${id}: master title mismatch`)
        const expected = new Set([...sourceById].filter(([, source]) => source.Next === id).map(([sourceId]) => sourceId))
        for (const [, linked] of body.matchAll(/\]\(#next-([a-z]+\d+)\)/gi)) {
          expected.add(linked.toUpperCase())
        }
        // These two steps explicitly reuse earlier cards in the tracker generator.
        if (id === 'NEXT-34') for (const source of ['W05', 'W03', 'W07', 'W02', 'W10']) expected.add(source)
        if (id === 'NEXT-37') for (const source of ['CC07', 'CC08', 'CC10', 'CC12', 'CC15']) expected.add(source)
        const actual = new Set(split(row?.SourceIds))
        for (const source of expected) if (!actual.has(source)) errors.push(`${id}: missing master link ${source}`)
        for (const source of actual) if (!expected.has(source)) errors.push(`${id}: unexpected source link ${source}`)
      }
    }
  }
  return errors
}

function evidenceExists(ref) {
  if (path.isAbsolute(ref) || /^[a-z]:/i.test(ref) || ref.split(/[\\/]/).includes('..')) return false
  const candidates = [path.resolve(root, ref), path.resolve(root, evidenceDir, ref)]
  return candidates.some(file => { try { return statSync(file).isFile() } catch { return false } })
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const masterFlag = process.argv.indexOf('--master')
  if (masterFlag >= 0 && !process.argv[masterFlag + 1]) throw new Error('--master requires a file path')
  const sources = parseTrackerCsv(readFileSync(path.join(root, evidenceDir, 'source-crosswalk.csv'), 'utf8'))
  const steps = parseTrackerCsv(readFileSync(path.join(root, evidenceDir, 'next-step-gates.csv'), 'utf8'))
  const master = masterFlag < 0 ? undefined : readFileSync(process.argv[masterFlag + 1], 'utf8')
  const errors = validateBarMasterEvidence({ sources, steps, master, evidenceExists })
  if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1 }
  else console.log(`Tracker integrity passed for ${sources.length} source cards and ${steps.length} steps${master ? ', with master comparison' : ', without master comparison'}. Acceptance gates remain unqualified.`)
}
