import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const managerRoot = new URL('../manager-pwa/', import.meta.url)
const mockAuthOrigin = 'https://signup-fixture.example.test'

test('the signup template keeps the confirmation token in the URL fragment', () => {
  const template = readFileSync(new URL('../supabase/templates/confirm-signup.html', import.meta.url), 'utf8')
  const href = template.match(/href="([^"]+)"/)?.[1]?.replace('{{ .TokenHash }}', 'fixture-token')
  const url = new URL(href)
  assert.equal(url.origin, 'https://manager.tsabonno.com')
  assert.equal(url.pathname, '/confirm-email')
  assert.equal(url.search, '')
  assert.equal(url.hash, '#token_hash=fixture-token')
  assert.match(template, /verification code[\s\S]*?\{\{ \.Token \}\}/)
})

test('the reset email button uses the single-use Supabase recovery URL', () => {
  const template = readFileSync(new URL('../supabase/templates/reset-password.html', import.meta.url), 'utf8')
  assert.match(template, /<a href="\{\{ \.ConfirmationURL \}\}"[^>]*>Reset password<\/a>/)
  assert.equal([...template.matchAll(/href="([^"]+)"/g)].length, 1)
})

test('Manager startup routes confirmation and expired reset links to the matching recovery flow', { timeout: 60000 }, async (t) => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('src/main.jsx', managerRoot))],
    bundle: true,
    format: 'esm',
    write: false,
    loader: { '.png': 'dataurl', '.css': 'empty' },
    plugins: [{
      name: 'stub-manager-shell',
      setup(build) {
        build.onResolve({ filter: /^\.\/App\.jsx$/ }, () => ({ path: 'manager-shell', namespace: 'fixture' }))
        build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export default () => "Manager sign in"' }))
      }
    }],
    jsx: 'automatic',
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(mockAuthOrigin),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('fixture-anon-key'),
      'import.meta.env.VITE_AUTH_REDIRECT_URL': 'undefined',
      'import.meta.env.PROD': 'false'
    }
  })
  const server = createServer((request, response) => {
    if (request.url === '/fixture.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle.outputFiles[0].text)
      return
    }
    response.writeHead(200, { 'content-type': 'text/html' }).end('<div id="root"></div><script type="module" src="/fixture.js"></script>')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    return new Promise(resolve => server.close(resolve))
  })

  const installedChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({
    ...(existsSync(chromium.executablePath()) ? {} : existsSync(installedChrome) ? { executablePath: installedChrome } : { channel: 'chrome' }),
    args: ['--in-process-gpu', '--disable-gpu'],
    timeout: 15000
  })
  t.after(() => browser.close())
  const page = await browser.newPage({ serviceWorkers: 'block' })
  page.setDefaultTimeout(8000)
  const requests = []
  const recoveryRequests = []
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.route(`${mockAuthOrigin}/auth/v1/**`, async route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    if (pathname.endsWith('/logout')) return route.fulfill({ status: 204 })
    if (pathname.endsWith('/recover')) {
      recoveryRequests.push({ email: request.postDataJSON().email, redirect: new URL(request.url()).searchParams.get('redirect_to') })
      return route.fulfill({ json: {} })
    }
    assert.equal(pathname, '/auth/v1/verify')
    assert.equal(request.method(), 'POST')
    const body = request.postDataJSON()
    requests.push(body)
    if (body.token_hash === 'expired-fixture') {
      return route.fulfill({ status: 403, json: { error_code: 'otp_expired', msg: 'Email link is invalid or has expired' } })
    }
    return route.fulfill({
      json: {
        access_token: 'fixture-access-token', refresh_token: 'fixture-refresh-token', expires_in: 3600, token_type: 'bearer',
        user: { id: 'fixture-user', email_confirmed_at: '2026-11-30T00:00:00Z' }
      }
    })
  })

  const confirmationUrl = `http://127.0.0.1:${server.address().port}/confirm-email`
  await page.goto(`${confirmationUrl}#token_hash=valid-fixture`)
  const confirm = page.getByRole('button', { name: 'Confirm email' })
  await confirm.waitFor()
  await page.getByRole('img', { name: 'Tsa Bonno HospitalityOS' }).evaluate(image => image.decode())
  assert.deepEqual(requests, [])
  await page.evaluate(() => localStorage.setItem('boroko-manager-supabase-auth', 'previous-session'))
  await confirm.evaluate(button => { button.click(); button.click() })
  await page.getByRole('heading', { name: 'Email verified' }).waitFor()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].type, 'email')
  assert.equal(requests[0].token_hash, 'valid-fixture')
  assert.equal(page.url(), confirmationUrl)
  assert.equal(await page.evaluate(() => localStorage.getItem('boroko-email-confirmation')), null)
  assert.equal(await page.evaluate(() => localStorage.getItem('boroko-manager-supabase-auth')), 'previous-session')

  await page.goto(`${confirmationUrl}#token_hash=expired-fixture`)
  await page.getByRole('button', { name: 'Confirm email' }).click()
  await page.getByText('This link has expired or was already used.', { exact: false }).waitFor()

  await page.goto(confirmationUrl)
  await page.getByText('Open the link in your latest confirmation email.', { exact: false }).waitFor()
  assert.equal(requests.length, 2)
  await page.evaluate(() => localStorage.removeItem('boroko-manager-supabase-auth'))

  const managerUrl = `http://127.0.0.1:${server.address().port}`
  await page.goto(`${managerUrl}/#error=access_denied&error_code=otp_expired`)
  await page.getByRole('heading', { name: 'Password reset link expired' }).waitFor()
  assert.deepEqual(recoveryRequests, [])
  await page.getByLabel('Work email').fill('Manager@Example.test')
  await page.getByRole('button', { name: 'Request a new link' }).click()
  await page.getByRole('status').getByText('If this email has a Tsa Bonno account', { exact: false }).waitFor()
  assert.deepEqual(recoveryRequests, [{ email: 'manager@example.test', redirect: `${managerUrl}/reset-password` }])
  await page.getByRole('link', { name: 'Back to Tsa Bonno sign in' }).click()
  await page.getByText('Manager sign in', { exact: true }).waitFor()
  assert.deepEqual(pageErrors, [])
})
