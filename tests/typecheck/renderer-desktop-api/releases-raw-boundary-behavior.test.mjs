import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createReleaseRenderer } from '../../helpers/release-renderer-harness.mjs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path) => readFileSync(path, 'utf8')

function importTabs(source, api) {
  const runtime = createReleaseRenderer(source, api)
  return { ...runtime, module: runtime.module.exports }
}

test('release tabs reject malformed responses and keep only the selected product', async () => {
  const source = read(resolve(repoRoot, 'src/renderer/src/components/Releases.jsx'))
  for (const value of [null, false, 0, '', 'raw', { rows: [] }, [null]]) {
    const api = { admin: { getScheduledReleases: async () => value, getReleases: async () => value } }
    const features = importTabs(source, api)
    features.render(features.module.FeaturesTab)
    await features.load()
    assert.ok(features.states[2], 'malformed scheduled releases show an error')
    const versions = importTabs(source, api)
    versions.render(versions.module.AppVersionsTab)
    await versions.load()
    assert.deepEqual(versions.states[1], [])
  }
  const rows = [{ id: 'a', product_id: 'lodge-camp', version: '1.0.0', status: 'draft' },
    { id: 'b', product_id: 'hotel', version: '2.0.0', status: 'draft' }, null]
  const versions = importTabs(source, { admin: { getReleases: async () => rows } })
  versions.render(versions.module.AppVersionsTab)
  await versions.load()
  assert.deepEqual(versions.states[1], [rows[0]])
})

test('release creation failures remain visible and keep the form open', async () => {
  const source = read(resolve(repoRoot, 'src/renderer/src/components/Releases.jsx'))
  const runtime = importTabs(source, { admin: {
    getReleases: async () => [],
    createRelease: async () => ({ ok: false, error: 'Re-authenticate first' })
  } })
  const component = runtime.module.AppVersionsTab
  const walk = (node) => !node || typeof node !== 'object' ? [] : [node, ...[].concat(node.props?.children || []).flatMap(walk)]
  const button = (tree, label) => walk(tree).find((node) => node.type === 'button' && node.props.children === label)
  let tree = runtime.render(component)
  await runtime.load()
  tree = runtime.render(component)
  walk(tree).find((node) => node.type === 'button' && JSON.stringify(node.props.children).includes('New Release')).props.onClick()
  tree = runtime.render(component)
  walk(tree).find((node) => node.type === 'input' && node.props.placeholder === '1.4.0').props.onChange({ target: { value: '1.2.3' } })
  tree = runtime.render(component)
  await button(tree, 'Create').props.onClick()
  tree = runtime.render(component)
  assert.ok(walk(tree).some((node) => node.props?.children === 'Re-authenticate first'))
  assert.ok(button(tree, 'Create'))
})

test('app versions render newest version first regardless of import order', async () => {
  const source = read(resolve(repoRoot, 'src/renderer/src/components/Releases.jsx'))
  const versions = ['1.3.16', '1.5.7', '1.3.17', '1.5.10', '1.5.8']
  const rows = Object.freeze(versions.map((version, index) => ({
    id: version, product_id: 'lodge-camp', version, status: 'draft', rollout_pct: 0, created_at: `2026-12-04T09:${45 - index}:00Z`
  })))
  const runtime = importTabs(source, { admin: { getReleases: async () => rows } })
  const component = runtime.module.AppVersionsTab
  const findVersions = (node) => {
    if (Array.isArray(node)) return node.flatMap(findVersions)
    if (!node || typeof node !== 'object') return []
    const children = node.props?.children
    if (node.type === 'span' && Array.isArray(children) && children[0] === 'v') return [children[1]]
    return findVersions(children)
  }

  runtime.render(component)
  await runtime.load()
  assert.deepEqual(findVersions(runtime.render(component)), ['1.5.10', '1.5.8', '1.5.7', '1.3.17', '1.3.16'])
})
