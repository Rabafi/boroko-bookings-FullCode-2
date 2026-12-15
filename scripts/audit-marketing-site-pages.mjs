import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'
import sharp from 'sharp'
import { SITES, SITE_PAGES } from '../marketing-site/src/sites.mjs'

const root = process.cwd()
if (!process.env.MARKETING_SITES_BUILD) {
  execFileSync(process.execPath, ['scripts/build-marketing-sites.mjs'], { cwd: root, stdio: 'inherit' })
}
const sourceRoot = resolve(root, 'marketing-site')
const buildRoot = resolve(root, process.env.MARKETING_SITES_BUILD || 'output/marketing')
const qaRoot = resolve(root, '.tmp')
const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)
const outputRoot = resolve(root, process.env.MARKETING_AUDIT_OUTPUT_DIR || `.tmp/marketing-qa-audit-visual-${timestamp}`)
const siteIds = Object.keys(SITES)
const sourceFiles = (await readdir(sourceRoot)).filter((file) => file.endsWith('.html')).sort()
const viewports = [
  { name: 'desktop', width: 1366, height: 768 },
  { name: 'mobile', width: 390, height: 844 }
]
const contentTypes = {
  '.avif': 'image/avif', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp'
}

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

function classify(file) {
  if (file === 'admin.html') return 'Internal CRM (noindex; no authenticated review)'
  if (file === 'hotel.html' || file === 'property.html') return 'Coming-soon product interest page'
  if (['lodge-app.html', 'restaurant-pos.html', 'bar-pos.html'].includes(file)) return 'Public product marketing page'
  if (file.startsWith('blog-') || file === 'blog.html') return 'Public educational content'
  if (['privacy.html', 'terms.html'].includes(file)) return 'Public legal page'
  if (file === '404.html' || file === 'thank-you.html' || file === 'download.html') return 'Public utility / conversion support page'
  return 'Public marketing or product information page'
}

if (!existsSync(buildRoot)) throw new Error(`Marketing output is missing: ${buildRoot}; build the six sites first.`)
if (!outputRoot.startsWith(qaRoot + sep) || outputRoot.split(sep).slice(-2, -1)[0] !== '.tmp') {
  throw new Error('MARKETING_AUDIT_OUTPUT_DIR must be a new direct child inside the workspace .tmp directory.')
}
if (existsSync(outputRoot)) throw new Error(`Refusing to reuse an existing audit folder: ${outputRoot}`)
await mkdir(resolve(outputRoot, 'source'), { recursive: true })
await mkdir(resolve(outputRoot, 'generated'), { recursive: true })

const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname)
    const pieces = pathname.split('/').filter(Boolean)
    const siteId = siteIds.includes(pieces[0]) ? pieces.shift() : null
    const rootForRequest = siteId ? resolve(buildRoot, siteId) : sourceRoot
    const relativePath = pieces.length ? pieces.join('/') : 'index.html'
    const target = resolve(rootForRequest, relativePath)
    if (target !== rootForRequest && !target.startsWith(rootForRequest + sep)) {
      response.writeHead(403).end('Forbidden')
      return
    }
    const body = await readFile(target)
    response.writeHead(200, { 'Content-Type': contentTypes[extname(target).toLowerCase()] || 'application/octet-stream' })
    response.end(body)
  } catch {
    response.writeHead(404).end('Not found')
  }
})

let browser
try {
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const executablePath = browserExecutable()
  if (!executablePath) throw new Error('No local Chromium, Chrome, or Edge executable found. Set MARKETING_CHROMIUM_EXECUTABLE.')
  browser = await chromium.launch({ headless: true, executablePath })

  const records = []
  const screenshots = []
  const browserContext = await browser.newContext()
  await browserContext.route('**/*', async (route) => route.request().url().startsWith('http://127.0.0.1:') ? route.continue() : route.abort())
  const page = await browserContext.newPage()
  page.setDefaultTimeout(15000)

  async function auditPage({ path, label, category, outputFolder, sourceFile = null }) {
    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      const localPath = path.startsWith('/') ? path : `/${path}`
      const response = await page.goto(`http://127.0.0.1:${server.address().port}${localPath}`, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => null)
      await page.evaluate(() => document.fonts?.ready)
      const result = await page.evaluate(() => {
        const localOrigin = location.origin
        const images = [...document.images].filter((img) => img.currentSrc && img.currentSrc.startsWith(localOrigin))
        const anchors = [...document.querySelectorAll('a[href]')].map((a) => a.href)
        const firstAction = document.querySelector('main a.btn-primary, main button.btn-primary, main a[data-action="download"], main a[data-action="trial"]')
        const actionRect = firstAction?.getBoundingClientRect()
        return {
          title: document.title,
          h1: [...document.querySelectorAll('h1')].map((el) => el.innerText.trim()).filter(Boolean),
          hasMain: Boolean(document.querySelector('main')),
          robots: document.querySelector('meta[name="robots"]')?.content || '',
          overflow: document.documentElement.scrollWidth > innerWidth,
          width: innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          brokenLocalImages: images.filter((img) => img.complete && img.naturalWidth === 0).map((img) => img.currentSrc),
          installerLinks: anchors.filter((href) => /github\.com\/[^/]+\/[^/]+\/releases|\.exe(?:$|[?#])/i.test(href)),
          primaryActionAboveFold: Boolean(actionRect && actionRect.top < innerHeight && actionRect.bottom <= innerHeight),
          primaryActionLabel: firstAction?.innerText.trim() || '',
          menuAvailable: Boolean(document.querySelector('.menu-toggle')),
          breadcrumbListStyles: [...document.querySelectorAll('.breadcrumbs')].map((list) => getComputedStyle(list).listStyleType),
          floatingContactVisible: (() => {
            const contact = document.querySelector('.wa-float')
            return Boolean(contact && getComputedStyle(contact).display !== 'none' && getComputedStyle(contact).visibility !== 'hidden')
          })()
        }
      })

      const imageName = label.replace(/[^a-z0-9-]/gi, '-').toLowerCase()
      const screenshot = resolve(outputRoot, outputFolder, `${imageName}-${viewport.name}.png`)
      await page.screenshot({ path: screenshot, animations: 'disabled', timeout: 30000 })
      screenshots.push(screenshot)

      let menuResult = 'not applicable'
      if (viewport.name === 'mobile' && result.menuAvailable) {
        const menu = page.locator('.menu-toggle')
        if (await menu.isVisible()) {
          await menu.click()
          const open = await page.locator('.menu-toggle').getAttribute('aria-expanded')
          const visible = await page.locator('#mobile-overlay').getAttribute('aria-hidden')
          menuResult = open === 'true' && visible === 'false' ? 'opened' : `unexpected state expanded=${open} hidden=${visible}`
          await page.keyboard.press('Escape')
        } else {
          menuResult = 'toggle not visible'
        }
      }

      records.push({
        site: outputFolder === 'generated' ? label.split('-')[0] : 'source',
        file: sourceFile || label,
        category,
        viewport: viewport.name,
        httpStatus: response?.status() ?? null,
        ...result,
        mobileMenu: menuResult
      })
    }
  }

  for (const file of sourceFiles) {
    await auditPage({ path: file, label: file.replace('.html', ''), category: classify(file), outputFolder: 'source', sourceFile: file })
  }

  let generatedPageCount = 0
  for (const siteId of siteIds) {
    const entries = SITE_PAGES[siteId] || []
    for (const entry of entries) {
      const sourcePage = typeof entry === 'string' ? entry : entry.src
      const pageFile = typeof entry === 'string' ? entry : (entry.out || entry.src)
      await auditPage({
        path: `/${siteId}/${pageFile}.html`,
        label: `${siteId}-${pageFile}`,
        category: `${siteId} generated site page`,
        outputFolder: 'generated',
        sourceFile: `${sourcePage}.html`
      })
      generatedPageCount += 1
    }
  }

  await browserContext.close()

  const desktop = screenshots.filter((file) => file.endsWith('-desktop.png'))
  const mobile = screenshots.filter((file) => file.endsWith('-mobile.png'))
  for (const [name, images] of [['desktop-contact-sheet', desktop], ['mobile-contact-sheet', mobile]]) {
    const cellWidth = 340
    const cellHeight = 240
    const columns = 4
    const rows = Math.ceil(images.length / columns)
    const composites = []
    for (let index = 0; index < images.length; index += 1) {
      const left = (index % columns) * cellWidth
      const top = Math.floor(index / columns) * cellHeight
      const source = await sharp(images[index]).resize(cellWidth, cellHeight - 26, { fit: 'contain', background: '#f5f3ef' }).png().toBuffer()
      const label = images[index].split(sep).pop().replace(`-${name.includes('desktop') ? 'desktop' : 'mobile'}.png`, '')
      const textSvg = Buffer.from(`<svg width="${cellWidth}" height="26"><rect width="100%" height="100%" fill="#14261f"/><text x="10" y="18" font-size="12" font-family="Arial" fill="#fff">${label.replace(/[&<>]/g, '')}</text></svg>`)
      composites.push({ input: source, left, top })
      composites.push({ input: textSvg, left, top: top + cellHeight - 26 })
    }
    const contact = resolve(outputRoot, `${name}.jpg`)
    await sharp({ create: { width: cellWidth * columns, height: cellHeight * rows, channels: 3, background: '#f5f3ef' } }).composite(composites).jpeg({ quality: 84 }).toFile(contact)
  }

  const report = {
    generatedAt: new Date().toISOString(),
    sourcePages: sourceFiles.length,
    sourceHtmlPagesAndViewports: sourceFiles.length * viewports.length,
    generatedSitePages: generatedPageCount,
    generatedPagesAndViewports: generatedPageCount * viewports.length,
    outputRoot,
    records
  }
  await writeFile(resolve(outputRoot, 'audit.json'), JSON.stringify(report, null, 2), 'utf8')
  const salesLandingFiles = new Set(['lodge-app.html', 'restaurant-pos.html', 'bar-pos.html'])
  const failures = records.filter((record) => record.httpStatus !== 200 || record.overflow || record.brokenLocalImages.length || record.installerLinks.length || record.mobileMenu.startsWith('unexpected') || record.mobileMenu === 'toggle not visible' || record.breadcrumbListStyles.some((style) => style !== 'none') || (record.viewport === 'mobile' && record.floatingContactVisible) || (salesLandingFiles.has(record.file) && !record.primaryActionAboveFold))
  console.log(`Page audit output: ${outputRoot}`)
  console.log(`Source: ${sourceFiles.length} pages × ${viewports.length} viewports = ${sourceFiles.length * viewports.length} browser captures`)
  console.log(`Generated sites: ${generatedPageCount} pages × ${viewports.length} viewports = ${generatedPageCount * viewports.length} browser captures`)
  console.log(`Failures: ${failures.length}`)
  for (const failure of failures) console.log(JSON.stringify({ file: failure.file, viewport: failure.viewport, status: failure.httpStatus, overflow: failure.overflow, brokenImages: failure.brokenLocalImages, installerLinks: failure.installerLinks, menu: failure.mobileMenu }))
  if (failures.length) process.exitCode = 1
} finally {
  await browser?.close()
  await new Promise((resolveClose) => server.close(resolveClose))
}
