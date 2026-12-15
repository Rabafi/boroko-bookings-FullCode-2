import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { after, before, test } from 'node:test'
import { chromium } from 'playwright'

const root = process.cwd()
const siteRoot = resolve(root, 'marketing-site')
const contentTypes = {
  '.avif': 'image/avif', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp'
}

let server
let origin
let browser

function browserExecutable() {
  const candidates = [
    process.env.MARKETING_CHROMIUM_EXECUTABLE,
    chromium.executablePath(),
    process.env['ProgramFiles(x86)'] && resolve(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'),
    process.env.ProgramFiles && resolve(process.env.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'),
    process.env.ProgramFiles && resolve(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
    process.env['ProgramFiles(x86)'] && resolve(process.env['ProgramFiles(x86)'], 'Google/Chrome/Application/chrome.exe'),
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/microsoft-edge'
  ].filter(Boolean)
  return candidates.find((candidate) => existsSync(candidate))
}

before(async () => {
  server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname)
      const requested = resolve(siteRoot, `.${pathname === '/' ? '/index.html' : pathname}`)
      if (requested !== siteRoot && !requested.startsWith(siteRoot + sep)) {
        response.writeHead(403).end('Forbidden')
        return
      }
      let body = await readFile(requested)
      await stat(requested)
      response.writeHead(200, { 'Content-Type': contentTypes[extname(requested).toLowerCase()] || 'application/octet-stream' })
      response.end(body)
    } catch {
      response.writeHead(404).end('Not found')
    }
  })
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  origin = `http://127.0.0.1:${server.address().port}`
  const executablePath = browserExecutable()
  if (!executablePath) throw new Error('No local Chromium, Chrome, or Edge executable found. Set MARKETING_CHROMIUM_EXECUTABLE to run browser checks.')
  browser = await chromium.launch({ headless: true, executablePath })
})

after(async () => {
  await browser?.close()
  await new Promise((resolveClose) => server?.close(resolveClose))
})

function releasePayload(url) {
  const lodge = url.includes('boroko-bookings-releases')
  return {
    tag_name: lodge ? 'v1.5.7' : 'v1.5.8',
    assets: [{
      name: lodge ? 'LodgingOS-x64.exe' : 'Hospitality-POS-x64.exe',
      browser_download_url: lodge ? 'https://github.com/tsa-test/lodging/lodging-installer.exe' : 'https://github.com/tsa-test/pos/pos-installer.exe'
    }]
  }
}

async function newPage({ outcome = 'success', blockSessionStorage = false, releaseDelay = 0 } = {}) {
  const calls = []
  let nextOutcome = outcome
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } })
  if (blockSessionStorage) {
    await context.addInitScript(() => {
      Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('Storage blocked', 'SecurityError') } })
    })
  }
  await context.route('**/*', async (route) => {
    const url = route.request().url()
    if (url.startsWith(origin) && outcome === 'timeout' && new URL(url).pathname === '/script.js') {
      const source = await readFile(resolve(siteRoot, 'script.js'), 'utf8')
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: source.replace('var LEAD_TIMEOUT_MS = 12000', 'var LEAD_TIMEOUT_MS = 80') })
    }
    if (url.startsWith(origin)) return route.continue()
    if (url.startsWith('https://api.github.com/repos/')) {
      if (releaseDelay) await new Promise((resolveDelay) => setTimeout(resolveDelay, releaseDelay))
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(releasePayload(url)) })
    }
    if (url.startsWith('https://oicgpknsmtvcsjacymum.supabase.co/')) {
      const method = route.request().method()
      const cors = {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'apikey, authorization, content-type, prefer',
        'access-control-allow-methods': 'POST, OPTIONS'
      }
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      if (method === 'POST' && url.includes('/rest/v1/marketing_leads')) {
        calls.push(JSON.parse(route.request().postData() || '{}'))
        const result = nextOutcome
        if (result === 'timeout') {
          await new Promise((resolveDelay) => setTimeout(resolveDelay, 500))
          try { await route.fulfill({ status: 201, headers: cors, body: '' }) } catch {}
          return
        }
        const status = result === 'success' ? 201 : Number(result)
        return route.fulfill({ status, headers: cors, body: status >= 400 ? JSON.stringify({ message: 'mocked lead outcome' }) : '' })
      }
    }
    return route.abort()
  })
  return {
    calls,
    context,
    page: await context.newPage(),
    setOutcome(value) { nextOutcome = value }
  }
}

async function openTrial(page, file, venueValue = '') {
  await page.goto(`${origin}/${file}`, { waitUntil: 'domcontentloaded' })
  await page.locator('main a[data-action="download"]').first().click()
  const form = page.locator('#trial-form')
  await form.waitFor({ state: 'visible' })
  await page.locator('#tf-business').fill('Sample Test Venue')
  await page.locator('#tf-name').fill('Demo Contact')
  await page.locator('#tf-email').fill('demo@example.test')
  if (venueValue) await page.locator('#tf-venue').selectOption(venueValue)
  return form
}

async function assertNoInstaller(page) {
  assert.equal(await page.locator('a[href*="github.com/"]').count(), 0)
  assert.equal(await page.locator('a[href$=".exe"]').count(), 0)
}

test('marketing download funnel is confirmed, product-scoped, and fails closed', async () => {
  for (const item of [
    { file: 'lodge-app.html', venue: '', expectedSource: 'website-trial-lodge-camp', release: 'lodging-installer.exe' },
    { file: 'restaurant-pos.html', venue: 'restaurant', expectedSource: 'website-trial-hospitality-pos-restaurant', release: 'pos-installer.exe' },
    { file: 'bar-pos.html', venue: 'bar', expectedSource: 'website-trial-hospitality-pos-bar', release: 'pos-installer.exe' }
  ]) {
    const fixture = await newPage({ blockSessionStorage: true })
    try {
      const form = await openTrial(fixture.page, item.file, item.venue)
      await assertNoInstaller(fixture.page)
      await fixture.page.locator('#trial-submit').click()
      const installer = fixture.page.locator('#modal-body a[href*="github.com/"]')
      await installer.waitFor({ state: 'visible' })
      assert.match(await installer.getAttribute('href'), new RegExp(item.release))
      assert.equal(fixture.calls.length, 1)
      assert.equal(fixture.calls[0].source, item.expectedSource)
      assert.match(fixture.calls[0].interest, /trial/i)
      assert.match(fixture.calls[0].notes, new RegExp(`page: ${item.file.replace('.html', '')}`))
      assert.equal(await form.count(), 0, 'confirmed lead replaces the form with the product installer')
    } finally {
      await fixture.context.close()
    }
  }

  const retry = await newPage({ outcome: 422 })
  try {
    const form = await openTrial(retry.page, 'restaurant-pos.html', 'restaurant')
    await retry.page.locator('#trial-submit').click()
    await retry.page.locator('#trial-form-error').waitFor({ state: 'visible' })
    await assertNoInstaller(retry.page)
    assert.equal(await retry.page.locator('#tf-email').isDisabled(), false)
    retry.setOutcome('success')
    await retry.page.locator('#trial-submit').click()
    await retry.page.locator('#modal-body a[href*="pos-installer.exe"]').waitFor({ state: 'visible' })
    assert.equal(retry.calls.length, 2)
    assert.equal(await form.count(), 0)
  } finally {
    await retry.context.close()
  }

  for (const result of [500, 'timeout']) {
    const fixture = await newPage({ outcome: result })
    try {
      await openTrial(fixture.page, 'bar-pos.html', 'bar')
      await fixture.page.locator('#trial-submit').click()
      await fixture.page.locator('#trial-form-error').waitFor({ state: 'visible' })
      await assertNoInstaller(fixture.page)
      assert.equal(await fixture.page.locator('#tf-email').isDisabled(), true)
      assert.equal(await fixture.page.locator('#trial-submit').isDisabled(), true)
      assert.equal(await fixture.page.locator('#trial-form-error a[href^="https://wa.me/"]').count(), 1)
      assert.equal(await fixture.page.locator('#trial-form-error a[href^="mailto:"]').count(), 1)
    } finally {
      await fixture.context.close()
    }
  }
})

test('confirmed registration updates the installer after slow release discovery', async () => {
  const fixture = await newPage({ releaseDelay: 2000 })
  try {
    await openTrial(fixture.page, 'bar-pos.html', 'bar')
    await fixture.page.locator('#trial-submit').click()
    await fixture.page.locator('#modal-body a[href*="pos-installer.exe"]').waitFor({ state: 'visible', timeout: 10000 })
    assert.equal(fixture.calls.length, 1)
  } finally { await fixture.context.close() }
})

test('direct download and thank-you entry never reveals a release, with or without JavaScript', async () => {
  for (const javaScriptEnabled of [true, false]) {
    const context = await browser.newContext({ javaScriptEnabled, viewport: { width: 390, height: 844 } })
    await context.route('**/*', async (route) => {
      const url = route.request().url()
      if (url.startsWith(origin)) return route.continue()
      if (url.startsWith('https://api.github.com/')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(releasePayload(url)) })
      return route.abort()
    })
    try {
      const download = await context.newPage()
      await download.goto(`${origin}/download.html?product=hospitality-pos`)
      await assertNoInstaller(download)
      const action = download.locator('#download-actions a[data-action="download"]')
      assert.equal(await action.getAttribute('href'), './contact.html')

      const thankYou = await context.newPage()
      await thankYou.goto(`${origin}/thank-you.html?from=trial&product=hospitality-pos`)
      await assertNoInstaller(thankYou)
      if (javaScriptEnabled) {
        assert.equal(await thankYou.locator('#trial-registration-link').getAttribute('href'), './restaurant-pos.html')
        assert.match(await thankYou.locator('#trial-confirmation-title').textContent(), /register before downloading/i)
      }
    } finally {
      await context.close()
    }
  }
})

test('cookie choices do not cover mobile navigation and analytics requires consent', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const events = []
  await context.route('**/*', async (route) => {
    const url = route.request().url()
    if (url.startsWith(origin)) return route.continue()
    if (url.includes('/analytics_events')) { events.push(url); return route.fulfill({ status: 201, body: '' }) }
    return route.abort()
  })
  try {
    const page = await context.newPage()
    await page.goto(`${origin}/index.html`, { waitUntil: 'domcontentloaded' })
    assert.equal(await page.evaluate(() => Array.from(window.dataLayer || []).some((entry) => entry[0] === 'consent' && entry[1] === 'default' && entry[2].analytics_storage === 'denied')), true)
    assert.equal(events.length, 0)
    await page.locator('main [data-action="download"]').first().click()
    await page.keyboard.press('Escape')
    assert.equal(events.length, 0, 'no custom analytics event before consent')
    const banner = page.locator('.cookie-banner')
    assert.equal(await banner.isVisible(), true)
    const positions = await page.evaluate(() => ({ banner: document.querySelector('.cookie-banner').getBoundingClientRect().bottom, main: document.querySelector('main').getBoundingClientRect().top }))
    assert.ok(positions.banner <= positions.main, 'cookie choices must stay before main content')
    await page.locator('.menu-toggle').click()
    assert.equal(await page.locator('#mobile-overlay').getAttribute('aria-hidden'), 'false')
    assert.equal(await page.locator('#mobile-overlay .mobile-cta').isVisible(), true)
    await page.locator('.menu-toggle').click()
    await page.locator('.cookie-accept').click()
    assert.equal(await page.evaluate(() => Array.from(window.dataLayer || []).some((entry) => entry[0] === 'consent' && entry[1] === 'update' && entry[2].analytics_storage === 'granted')), true)
    await page.locator('main [data-action="download"]').first().click()
    await page.waitForTimeout(100)
    assert.ok(events.length > 0, 'consented event was intercepted locally')
    assert.equal(await page.evaluate(() => localStorage.getItem('tsa_cookie_consent')), 'true')
  } finally { await context.close() }
})

test('Hotel and Property direct entries never reveal or request an installer', async () => {
  for (const javaScriptEnabled of [true, false]) {
    const context = await browser.newContext({ javaScriptEnabled, viewport: { width: 390, height: 844 } })
    const requests = []
    await context.route('**/*', async (route) => {
      const url = route.request().url()
      requests.push(url)
      return url.startsWith(origin) ? route.continue() : route.abort()
    })
    try {
      const page = await context.newPage()
      for (const path of ['hotel.html', 'enterprise.html', 'download.html?product=hotel', 'thank-you.html?from=trial&product=hotel', 'property.html', 'download.html?product=property-os', 'thank-you.html?from=trial&product=property-os']) {
        await page.goto(`${origin}/${path}`, { waitUntil: 'domcontentloaded' })
        assert.equal(await page.locator('a[href*="boroko-hotel-releases"], a[href$=".exe"]').count(), 0, path)
      }
      assert.equal(requests.some((url) => /boroko-hotel-releases/i.test(url)), false)
    } finally {
      await context.close()
    }
  }
})

test('Restaurant feature deep links open their disclosures on desktop and mobile, including without JavaScript', async () => {
  for (const javaScriptEnabled of [true, false]) {
    for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
      const context = await browser.newContext({ javaScriptEnabled, viewport })
      await context.route('**/*', async (route) => route.request().url().startsWith(origin) ? route.continue() : route.abort())
      try {
        const page = await context.newPage()
        await page.goto(`${origin}/restaurant-pos.html#stock`, { waitUntil: 'load' })
        const state = await page.evaluate(() => {
          let node = document.getElementById('stock')
          const found = Boolean(node)
          let closedAncestors = 0
          while (node) {
            if (node.tagName === 'DETAILS' && !node.open) closedAncestors += 1
            node = node.parentElement
          }
          return { found, closedAncestors, overflow: document.documentElement.scrollWidth > innerWidth }
        })
        assert.equal(state.found, true)
        assert.equal(state.closedAncestors, 0)
        assert.equal(state.overflow, false, `Restaurant deep link fits ${viewport.width}px: ${JSON.stringify(state)}`)

        if (viewport.width === 390) {
          await page.goto(`${origin}/restaurant-pos.html#pricing`, { waitUntil: 'load' })
          const pricing = await page.evaluate(() => {
            const contact = document.querySelector('.wa-float')
            return {
              prices: [...document.querySelectorAll('#pricing .mini-price-grid strong')].map((node) => node.textContent.trim()),
              contactDisplay: contact ? getComputedStyle(contact).display : 'absent'
            }
          })
          assert.deepEqual(pricing.prices, ['P13,999/year', 'P20,999/year', 'P25,999/year'])
          assert.ok(['none', 'absent'].includes(pricing.contactDisplay), `fixed WhatsApp contact does not cover mobile package prices: ${pricing.contactDisplay}`)
        }
      } finally {
        await context.close()
      }
    }
  }
})
