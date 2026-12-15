import assert from 'node:assert/strict'
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const productBeforeTest = process.env.BOROKO_PRODUCT
process.env.BOROKO_PRODUCT = 'lodge-camp'
const { default: configure } = await import('../electron.vite.config.js')
if (productBeforeTest === undefined) delete process.env.BOROKO_PRODUCT
else process.env.BOROKO_PRODUCT = productBeforeTest

function configureWithBackend(url, key, command = 'build') {
  const originalUrl = process.env.VITE_SUPABASE_URL
  const originalKey = process.env.VITE_SUPABASE_KEY
  process.env.VITE_SUPABASE_URL = url
  process.env.VITE_SUPABASE_KEY = key
  try {
    return configure({ command, mode: 'production' })
  } finally {
    if (originalUrl === undefined) delete process.env.VITE_SUPABASE_URL
    else process.env.VITE_SUPABASE_URL = originalUrl
    if (originalKey === undefined) delete process.env.VITE_SUPABASE_KEY
    else process.env.VITE_SUPABASE_KEY = originalKey
  }
}

test('LodgingOS build refuses a missing or malformed backend URL', () => {
  assert.throws(() => configureWithBackend('', 'public-test-key'), /requires a valid VITE_SUPABASE_URL/)
  assert.throws(() => configureWithBackend('placeholder', 'public-test-key'), /requires a valid VITE_SUPABASE_URL/)
})

test('LodgingOS build refuses a missing client key', () => {
  assert.throws(() => configureWithBackend('https://example.invalid', ''), /requires VITE_SUPABASE_KEY/)
})

test('configured LodgingOS builds and the development command still resolve', () => {
  assert.equal(configureWithBackend('https://example.invalid', 'public-test-key').main.build.outDir, 'out/lodge-camp/main')
  assert.equal(configureWithBackend('', '', 'serve').main.build.outDir, 'out/lodge-camp/main')
})

test('LodgingOS rejects a release snapshot missing stylesheet configuration', () => {
  const originalDirectory = process.cwd()
  const snapshot = mkdtempSync(join(tmpdir(), 'lodgingos-style-config-'))
  const postcssConfig = join(snapshot, 'postcss.config.js')
  try {
    process.chdir(snapshot)
    const configureSnapshot = () => configureWithBackend('https://example.invalid', 'public-test-key')
    assert.throws(configureSnapshot, /requires postcss\.config\.js/)
    writeFileSync(postcssConfig, '')
    try {
      assert.throws(configureSnapshot, /requires tailwind\.config\.js/)
    } finally {
      unlinkSync(postcssConfig)
    }
  } finally {
    process.chdir(originalDirectory)
    rmdirSync(snapshot)
  }
})
