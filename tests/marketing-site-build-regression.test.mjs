import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { SITES } from '../marketing-site/src/sites.mjs'

const read = (path) => readFileSync(resolve(path), 'utf8')

test('public source and generated scripts do not disclose the Hotel release repository', () => {
  const collect = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return entry.name === 'assets' ? [] : collect(`${dir}/${entry.name}`)
    return /\.(?:html|js|json|mjs)$/.test(entry.name) ? [`${dir}/${entry.name}`] : []
  })
  const files = [...collect('marketing-site'), ...collect('output/marketing')]
  for (const file of files) {
    assert.doesNotMatch(read(file), /boroko-hotel-releases/i, file)
    assert.doesNotMatch(read(file), /P37,998|37998|data-hotel-addon-builder/i, file)
  }
})

test('Hotel quotation entry offers interest rather than trial or payment', () => {
  for (const file of ['marketing-site/enterprise.html', 'output/marketing/hub/enterprise.html']) {
    const html = read(file)
    const main = html.match(/<main\b[\s\S]*?<\/main>/)?.[0] || ''
    assert.match(main, /Register interest/)
    assert.doesNotMatch(main, /P37,998|37998/)
    assert.doesNotMatch(main, /enterprise-quote-form|Due now|30 days/)
  }
})

test('home and early available-product stories put value before prices', () => {
  for (const file of ['index.html', 'lodge-app.html', 'restaurant-pos.html', 'bar-pos.html']) {
    const html = read(`marketing-site/${file}`)
    const sellingCopy = html.split('<section class="section product-pricing"')[0]
    assert.doesNotMatch(sellingCopy, /P\s*\d[\d,]*/, file)
  }
})

test('generated blog articles retain both valid structured-data blocks', () => {
  for (const name of readdirSync('output/marketing/hub').filter((file) => /^blog-.+\.html$/.test(file))) {
    const html = read(`output/marketing/hub/${name}`)
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((match) => JSON.parse(match[1]))
    assert.ok(blocks.some((block) => block['@type'] === 'Article'), name)
    assert.ok(blocks.some((block) => block['@type'] === 'BreadcrumbList'), name)
    for (const block of blocks) assert.doesNotMatch(JSON.stringify(block), /https?:[^"\s]*\s[^"\s]*/, name)
  }
})

test('source and generated deployment policies permit GA4 collection', () => {
  for (const file of ['marketing-site/netlify.toml', ...Object.keys(SITES).map((site) => `output/marketing/${site}/netlify.toml`)]) {
    const policy = read(file).match(/connect-src ([^;]+)/)?.[1] || ''
    assert.match(policy, /https:\/\/www\.google-analytics\.com/, file)
    assert.match(policy, /https:\/\/region1\.google-analytics\.com/, file)
    assert.match(policy, /supabase\.co/, file)
  }
})

test('generated site navigation uses the registry and has a primary action', () => {
  for (const [id, site] of Object.entries(SITES)) {
    const html = read(`output/marketing/${id}/index.html`)
    assert.ok(html.includes(site.cta.label), id)
    for (const item of site.nav) assert.ok(html.includes(`>${item.label}</a>`), `${id}: ${item.label}`)
  }
})
