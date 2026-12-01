import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, mkdirSync, openSync, writeSync, closeSync } from 'node:fs'
import { dirname, extname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
if (ts.version !== '5.9.3') throw new Error(`Expected TypeScript 5.9.3, got ${ts.version}`)

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sourceRoot = resolve(repoRoot, 'src/renderer/src')
const configPath = resolve(repoRoot, 'tsconfig.typecheck-desktop-renderer-l03.json')
const evidenceDir = resolve(repoRoot, 'docs/engineering/typescript-migration/evidence')
const sourceExtensions = new Set(['.js', '.jsx', '.ts', '.tsx'])
const toRepoPath = (path) => relative(repoRoot, path).split(sep).join('/')
const sha256 = (value) => createHash('sha256').update(value).digest('hex')

function productionInventory() {
  const found = []
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = resolve(directory, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'test') continue
        visit(full)
      } else if (entry.isFile() && sourceExtensions.has(extname(entry.name))) {
        if (/\.(test|spec)\.[^.]+$/i.test(entry.name)) continue
        found.push(full)
      }
    }
  }
  visit(sourceRoot)
  return found.sort()
}

function sourceSuppressions(sourceFile) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.JSX, sourceFile.text)
  const found = []
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (token !== ts.SyntaxKind.SingleLineCommentTrivia && token !== ts.SyntaxKind.MultiLineCommentTrivia) continue
    const comment = scanner.getTokenText()
    if (/@ts-(?:nocheck|ignore|expect-error)\b/.test(comment)) {
      const line = sourceFile.getLineAndCharacterOfPosition(scanner.getTokenPos()).line + 1
      found.push(`${toRepoPath(sourceFile.fileName)}:${line}: ${comment.trim()}`)
    }
  }
  return found
}

function assertOptions(options) {
  const libs = (options.lib ?? []).map((entry) => String(entry).split(/[\\/]/).pop().toLowerCase())
  const expectedLibs = ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts']
  const strictSuboptions = [
    'alwaysStrict', 'noImplicitAny', 'noImplicitThis', 'strictBindCallApply',
    'strictBuiltinIteratorReturn', 'strictFunctionTypes', 'strictNullChecks',
    'strictPropertyInitialization', 'useUnknownInCatchVariables'
  ]
  const valid = options.strict === true &&
    strictSuboptions.every((name) => options[name] !== false) &&
    options.noEmit === true && options.allowJs === true && options.checkJs === true &&
    options.skipLibCheck === false && options.target === ts.ScriptTarget.ES2022 &&
    options.module === ts.ModuleKind.ESNext && options.moduleResolution === ts.ModuleResolutionKind.Bundler &&
    options.jsx === ts.JsxEmit.ReactJSX && options.forceConsistentCasingInFileNames === true &&
    Array.isArray(options.types) && options.types.length === 2 && options.types[0] === 'vite/client' && options.types[1] === 'react' &&
    libs.length === expectedLibs.length && expectedLibs.every((name, index) => libs[index] === name) &&
    options.paths?.['@renderer/*']?.length === 1 && options.paths['@renderer/*'][0] === 'src/renderer/src/*'
  if (!valid) throw new Error('Desktop renderer L03 strict browser compiler options failed enforcement')
}

const configFile = ts.readConfigFile(configPath, ts.sys.readFile)
if (configFile.error) throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'))
const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, dirname(configPath), undefined, configPath)
if (parsed.errors.length) throw new Error(parsed.errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('; '))
assertOptions(parsed.options)

const expected = productionInventory()
const roots = parsed.fileNames.map((path) => resolve(path)).sort()
const rootSet = new Set(roots)
const missingRoots = expected.filter((path) => !rootSet.has(path))
const extraRoots = roots.filter((path) => !expected.includes(path))
if (missingRoots.length || extraRoots.length) {
  throw new Error(`Desktop renderer root inventory mismatch; missing=${missingRoots.map(toRepoPath).join(',')}; extra=${extraRoots.map(toRepoPath).join(',')}`)
}

const program = ts.createProgram({ rootNames: roots, options: parsed.options })
const actual = program.getSourceFiles()
const actualSet = new Set(actual.map((sourceFile) => resolve(sourceFile.fileName)))
const missingActual = expected.filter((path) => !actualSet.has(path))
if (missingActual.length) throw new Error(`Production roots missing from program.getSourceFiles(): ${missingActual.map(toRepoPath).join(', ')}`)

const suppressions = expected.flatMap((path) => sourceSuppressions(program.getSourceFile(path)))
if (suppressions.length) throw new Error(`TypeScript suppression directives are prohibited in production roots: ${suppressions.join('; ')}`)

const actualPaths = actual.map((sourceFile) => resolve(sourceFile.fileName))
const nodeTypeFiles = actualPaths.filter((path) => /[\\/]node_modules[\\/]@types[\\/]node([\\/]|$)/i.test(path))
if (nodeTypeFiles.length) throw new Error(`Node ambient declarations leaked into the browser renderer program: ${nodeTypeFiles.map(toRepoPath).join(', ')}`)

const collectedDiagnostics = []
for (let index = 0; index < actual.length; index += 1) {
  const sourceFile = actual[index]
  if (index === 0 || (index + 1) % 16 === 0 || index + 1 === actual.length) {
    process.stdout.write(`[typecheck-desktop-renderer-l03] diagnostics ${index + 1}/${actual.length}: ${toRepoPath(sourceFile.fileName)}\n`)
  }
  collectedDiagnostics.push(...ts.getPreEmitDiagnostics(program, sourceFile))
}
const diagnostics = ts.sortAndDeduplicateDiagnostics(collectedDiagnostics)
const errors = diagnostics.filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
const declarationFiles = actual.filter((sourceFile) => sourceFile.isDeclarationFile)
const actualProductionRoots = expected.filter((path) => actualSet.has(path))
const localTransitiveJs = actualPaths.filter((path) => path.startsWith(`${sourceRoot}${sep}`) === false &&
  path.startsWith(`${repoRoot}${sep}`) && sourceExtensions.has(extname(path)) && !expected.includes(path))
const time = new Date().toISOString().replace(/[:.]/g, '-')
const sidecarPath = resolve(evidenceDir, `L03-desktop-renderer-diagnostics-${time}.jsonl`)
mkdirSync(evidenceDir, { recursive: true })
const inventoryHash = sha256(expected.map((path) => `${toRepoPath(path)}\0${sha256(readFileSync(path))}`).join('\n'))
const countsByCode = {}
for (const diagnostic of errors) {
  const code = `TS${diagnostic.code}`
  countsByCode[code] = (countsByCode[code] || 0) + 1
}
const metadata = {
  recordType: 'metadata',
  profile: 'L03-desktop-renderer',
  typescriptVersion: ts.version,
  configPath: toRepoPath(configPath),
  configSha256: sha256(readFileSync(configPath)),
  productionInventorySha256: inventoryHash,
  productionRoots: roots.length,
  actualProgramFiles: actual.length,
  actualNonDeclarationProgramFiles: actual.length - declarationFiles.length,
  actualDeclarationProgramFiles: declarationFiles.length,
  actualCheckedProductionRoots: actualProductionRoots.length,
  transitiveOutOfInventoryJavaScriptFiles: localTransitiveJs.map(toRepoPath).sort(),
  diagnostics: errors.length,
  countsByCode
}
// Bound transient JSON memory: renderer diagnostics are retained above, but
// serializing every record into one array/string duplicated the entire profile.
const evidenceFd = openSync(sidecarPath, 'w')
try {
  writeSync(evidenceFd, `${JSON.stringify(metadata)}\n`)
  const batchSize = 128
  for (let start = 0; start < errors.length; start += batchSize) {
    const lines = []
    for (const diagnostic of errors.slice(start, start + batchSize)) {
      lines.push(JSON.stringify({
        recordType: 'diagnostic',
        path: diagnostic.file ? toRepoPath(diagnostic.file.fileName) : null,
        line: diagnostic.file && diagnostic.start !== undefined ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1 : null,
        code: diagnostic.code,
        message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
      }))
    }
    writeSync(evidenceFd, `${lines.join('\n')}\n`)
  }
} finally {
  closeSync(evidenceFd)
}
console.log(`[typecheck-desktop-renderer-l03] roots=${roots.length}, actualProgramFiles=${actual.length}, actualNonDeclarationProgramFiles=${actual.length - declarationFiles.length}, checkedProductionRoots=${actualProductionRoots.length}, transitiveLocalJs=${localTransitiveJs.length}, errors=${errors.length}, sidecar=${toRepoPath(sidecarPath)}`)
if (errors.length) process.exitCode = 1
