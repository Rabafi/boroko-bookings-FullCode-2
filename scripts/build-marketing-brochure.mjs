import fs from 'node:fs/promises'
import { constants } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { chromium } from 'playwright'

const root = process.cwd()
const siteRoot = path.join(root, 'marketing-site')
const outputDir = path.join(root, 'output', 'pdf')
const finalPdf = path.join(outputDir, 'tsa-bonno-hospitalityos-brochure.pdf')
const sitePdf = path.join(siteRoot, 'assets', 'tsa-bonno-hospitalityos-brochure.pdf')

async function resolveChromiumExecutable() {
  const configured = process.env.MARKETING_CHROMIUM_EXECUTABLE?.trim()
  if (configured) {
    try {
      await fs.access(configured, process.platform === 'win32' ? undefined : constants.X_OK)
      return configured
    } catch {
      throw new Error(`MARKETING_CHROMIUM_EXECUTABLE does not point to an accessible browser: ${configured}`)
    }
  }

  let preferred = ''
  try {
    preferred = chromium.executablePath()
  } catch {}

  const candidates = [
    preferred,
    path.join(process.env.PROGRAMFILES || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.PROGRAMFILES || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  ]

  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    )
  } else if (process.platform !== 'win32') {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium'
    )
  }

  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      await fs.access(candidate, process.platform === 'win32' ? undefined : constants.X_OK)
      return candidate
    } catch {}
  }

  const browserNames = process.platform === 'win32'
    ? ['chrome.exe', 'msedge.exe', 'chromium.exe']
    : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'msedge']
  const lookup = process.platform === 'win32' ? 'where.exe' : 'which'
  for (const browserName of browserNames) {
    try {
      const discovered = execFileSync(lookup, [browserName], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        .split(/\r?\n/)
        .map((entry) => entry.trim())
        .find(Boolean)
      if (discovered) return discovered
    } catch {}
  }

  const browserRoot = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright')
  try {
    const entries = await fs.readdir(browserRoot, { recursive: true, withFileTypes: true })
    const chrome = entries.find((entry) => entry.isFile() && entry.name.toLowerCase() === 'chrome.exe' && entry.parentPath?.includes('chromium-'))
    if (chrome) return path.join(chrome.parentPath, chrome.name)
  } catch {}

  throw new Error('No usable Chromium browser was found. Install Playwright Chromium with "npx playwright install chromium", install Chrome or Edge, or set MARKETING_CHROMIUM_EXECUTABLE to its executable path.')
}

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif'
}

const server = http.createServer(async (request, response) => {
  try {
    const requestPath = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname)
    const relativePath = requestPath === '/' ? 'brochure.html' : requestPath.replace(/^\/+/, '')
    const target = path.resolve(siteRoot, relativePath)
    if (!target.startsWith(`${path.resolve(siteRoot)}${path.sep}`) && target !== path.resolve(siteRoot, 'brochure.html')) {
      response.writeHead(403).end('Forbidden')
      return
    }
    const body = await fs.readFile(target)
    response.writeHead(200, { 'content-type': mime[path.extname(target).toLowerCase()] || 'application/octet-stream' })
    response.end(body)
  } catch {
    response.writeHead(404).end('Not found')
  }
})

let browser
let serverStarted = false

try {
  const executablePath = await resolveChromiumExecutable()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  serverStarted = true
  const { port } = server.address()

  // Use the full Chromium executable. Playwright's bundled copy is preferred;
  // installed Chrome and Edge are supported when that bundle is unavailable.
  browser = await chromium.launch({ headless: true, executablePath })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 1 })
  await page.goto(`http://127.0.0.1:${port}/brochure.html`, { waitUntil: 'networkidle' })
  await page.emulateMedia({ media: 'print' })
  await page.evaluate(async () => document.fonts?.ready)
  await page.addStyleTag({
    content: `@media print {
      html, body, main, .brochure-pages, .brochure-page, .brochure-page * {
        visibility: visible !important;
        opacity: 1 !important;
      }
      main.brochure-viewer { display: block !important; }
      .skip-link, .wa-float { display: none !important; }
    }`
  })
  await fs.mkdir(outputDir, { recursive: true })
  await page.pdf({
    path: finalPdf,
    format: 'A4',
    printBackground: true,
    preferCSSPageSize: true,
    margin: { top: '0', right: '0', bottom: '0', left: '0' }
  })
  console.log(`Wrote ${finalPdf}`)
  if (process.argv.includes('--copy-to-site')) {
    await fs.copyFile(finalPdf, sitePdf)
    console.log(`Updated ${sitePdf}`)
  } else {
    console.log('Site brochure asset was not replaced. Review the PDF, then rerun with --copy-to-site to update it.')
  }
} catch (error) {
  console.error(`[marketing:brochure] ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  if (browser) {
    try {
      await browser.close()
    } catch (error) {
      console.error(`[marketing:brochure] Could not close browser cleanly: ${error instanceof Error ? error.message : String(error)}`)
      process.exitCode = 1
    }
  }
  if (serverStarted) {
    await new Promise((resolve) => server.close(resolve))
  }
}
