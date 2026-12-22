#!/usr/bin/env node
// NEXT-01 lexical binding gate (2026-12-20): every referenced identifier in
// the Bar-relevant sources must resolve to a lexical binding, an import, or
// an allowlisted platform/build global. Also rejects duplicate JSX props.
// This catches the class of failure the second-pass audit found (15 screens
// crashing on undeclared names that builds and type checks did not flag).
//
// Usage: node scripts/check-bindings.mjs [rootDir ...] [--json <out>]
// Exit code 1 when any finding is reported.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import parser from '@babel/parser'
import traverseModule from '@babel/traverse'

const traverse = traverseModule.default || traverseModule

export const DEFAULT_ROOTS = [
  'src/renderer/src',
  'src/shared',
  'src/main',
  'legacy-pos/src',
  'manager-pwa/src'
]

const EXTS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs'])

// Platform globals plus the exact build-time defines injected by the Vite /
// electron-vite configs (__TSA_BONNO_PRODUCT__ for product apps;
// __BOROKO_APP_VERSION__/__BOROKO_APP_BUILD_ID__ in manager-pwa).
const GLOBALS = new Set([
  'window', 'self', 'globalThis', 'document', 'navigator', 'location', 'history',
  'localStorage', 'sessionStorage', 'console', 'setTimeout', 'clearTimeout',
  'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'queueMicrotask',
  'fetch', 'URL', 'URLSearchParams', 'Blob', 'File', 'FileReader', 'FormData',
  'Headers', 'Request', 'Response', 'Event', 'CustomEvent', 'MutationObserver',
  'ResizeObserver', 'IntersectionObserver', 'requestAnimationFrame', 'cancelAnimationFrame',
  'getComputedStyle', 'alert', 'confirm', 'prompt', 'open', 'print', 'close', 'focus', 'blur',
  'Intl', 'TextEncoder', 'TextDecoder', 'DOMException', 'HTMLElement', 'Element', 'Atomics', 'BroadcastChannel', 'HTMLDetailsElement',
  'crypto', 'performance', 'btoa', 'atob', 'structuredClone', 'AbortController', 'AbortSignal',
  'DOMParser', 'XMLSerializer', 'Image', 'Audio', 'Notification', 'Worker', 'WebSocket',
  'EventSource', 'MessageChannel', 'caches', 'indexedDB', 'postMessage', 'origin', 'name', 'length',
  'process', 'Buffer', '__dirname', '__filename', 'module', 'exports', 'require', 'global',
  '__TSA_BONNO_PRODUCT__', '__BOROKO_APP_VERSION__', '__BOROKO_APP_BUILD_ID__',
  // ECMAScript builtins (not lexical bindings)
  'Object', 'Array', 'String', 'Number', 'Boolean', 'BigInt', 'Symbol', 'Map', 'Set',
  'WeakMap', 'WeakSet', 'Promise', 'Proxy', 'Reflect', 'JSON', 'Math', 'Date', 'RegExp',
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError',
  'AggregateError', 'ArrayBuffer', 'SharedArrayBuffer', 'DataView',
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
  'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array',
  'decodeURI', 'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'escape', 'unescape',
  'eval', 'isFinite', 'isNaN', 'parseFloat', 'parseInt', 'NaN', 'Infinity', 'undefined', 'arguments'
])

function isTypeContext(pathRef) {
  let current = pathRef.parentPath
  while (current) {
    const type = current.node?.type || ''
    if (type.startsWith('TS') || type === 'TSTypeReference' || type === 'TSInterfaceDeclaration') return true
    if (type === 'Program' || type === 'File') return false
    current = current.parentPath
  }
  return false
}

export function checkSource(source, fileName) {
  const findings = []
  const ext = path.extname(fileName).toLowerCase()
  let ast
  try {
    ast = parser.parse(source, {
      sourceType: 'module',
      allowImportExportEverywhere: true,
      plugins: [
        ...(ext === '.tsx' ? [['typescript', { isTSX: true }], 'jsx'] : ext === '.ts' ? ['typescript'] : ['jsx']),
        'classProperties', 'classPrivateProperties', 'classPrivateMethods',
        'topLevelAwait', 'importAssertions', 'decorators-legacy'
      ],
      ranges: true
    })
  } catch (error) {
    return [{ file: fileName, line: error.loc?.line || 0, name: '(parse)', kind: 'parse', message: String(error.message || error).slice(0, 160) }]
  }
  traverse(ast, {
    ReferencedIdentifier(refPath) {
      const name = refPath.node.name
      if (GLOBALS.has(name)) return
      if (isTypeContext(refPath)) return
      if (!refPath.scope.getBinding(name)) {
        findings.push({ file: fileName, line: refPath.node.loc?.start?.line || 0, name, kind: 'undefined' })
      }
    },
    JSXOpeningElement(jsxPath) {
      const seen = new Map()
      for (const attr of jsxPath.node.attributes) {
        if (attr.type === 'JSXSpreadAttribute' || !attr.name?.name) continue
        if (seen.has(attr.name.name)) {
          findings.push({ file: fileName, line: attr.loc?.start?.line || 0, name: attr.name.name, kind: 'duplicate-prop' })
        }
        seen.set(attr.name.name, true)
      }
    }
  })
  return findings
}

export function collectFiles(roots) {
  const out = []
  const walk = (dir) => {
    let entries
    try { entries = readdirSync(dir) } catch { return }
    for (const entry of entries) {
      if (entry === 'node_modules' || entry === 'dist' || entry === 'out') continue
      const full = path.join(dir, entry)
      const info = statSync(full, { throwIfNoEntry: false })
      if (!info) continue
      if (info.isDirectory()) walk(full)
      else if (EXTS.has(path.extname(entry).toLowerCase())) out.push(full)
    }
  }
  for (const rootDir of roots) walk(rootDir)
  return out.sort()
}

export function findUndefinedNames(files) {
  const findings = []
  for (const file of files) {
    let source
    try { source = readFileSync(file, 'utf8') } catch { continue }
    findings.push(...checkSource(source, file))
  }
  return findings
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) {
  const args = process.argv.slice(2)
  const jsonAt = args.indexOf('--json')
  const jsonOut = jsonAt >= 0 ? args[jsonAt + 1] : null
  const roots = args.filter((a, i) => !a.startsWith('--') && (jsonAt < 0 || i !== jsonAt + 1))
  const selected = roots.length > 0 ? roots : DEFAULT_ROOTS
  const files = collectFiles(selected)
  const findings = findUndefinedNames(files)
  const byFile = new Map()
  for (const f of findings) {
    if (!byFile.has(f.file)) byFile.set(f.file, [])
    byFile.get(f.file).push(f)
  }
  console.log(`checked ${files.length} files · ${findings.length} findings in ${byFile.size} files`)
  for (const [file, list] of [...byFile.entries()].sort()) {
    const names = [...new Map(list.map((f) => [`${f.kind}:${f.name}`, f])).values()]
    console.log(`${file}: ${names.map((f) => `${f.name}@${f.line}(${f.kind})`).join(', ')}`)
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ files: files.length, findings }, null, 1))
  process.exit(findings.length > 0 ? 1 : 0)
}

export { fileURLToPath }
