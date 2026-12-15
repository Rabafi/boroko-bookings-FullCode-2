import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { resolve, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { SITES, SITE_PAGES, itemHref, siteConfig } from '../marketing-site/src/sites.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')

function read(path) {
  return readFileSync(resolve(root, path), 'utf8')
}

function assertIncludes(source, expected, label) {
  assert.ok(source.includes(expected), `${label} should include ${expected}`)
}

function normalizeMarkup(source) {
  return source
    .replaceAll('&amp;', '&')
    .replaceAll('&ndash;', '–')
    .replaceAll('&mdash;', '—')
    .replace(/\s+/g, ' ')
}

function sliceBetween(source, startMarker, endMarker, label) {
  const start = source.indexOf(startMarker)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.ok(start >= 0, `${label} start marker should exist`)
  assert.ok(end > start, `${label} end marker should exist after its start`)
  return source.slice(start, end)
}

const packagesHtml = read('marketing-site/packages.html')
const enterpriseHtml = read('marketing-site/enterprise.html')
const homeHtml = read('marketing-site/index.html')
const lodgeHtml = read('marketing-site/lodge-app.html')
const hotelHtml = read('marketing-site/hotel.html')
const restaurantHtml = read('marketing-site/restaurant-pos.html')
const barHtml = read('marketing-site/bar-pos.html')
const downloadHtml = read('marketing-site/download.html')
const thankYouHtml = read('marketing-site/thank-you.html')
const managerAppHtml = read('marketing-site/manager-app.html')
const featuresHtml = read('marketing-site/features.html')
const brochureHtml = read('marketing-site/brochure.html')
const marketingScript = read('marketing-site/script.js')
const marketingStyles = read('marketing-site/styles.css')
const enterpriseQuoteScript = read('marketing-site/quote.js')
const enterpriseComposed = enterpriseHtml + '\n' + enterpriseQuoteScript
const netlifyToml = read('marketing-site/netlify.toml')

test('image-led hero and dark CTA copy keep readable contrast', () => {
  const visualFix = marketingStyles.slice(marketingStyles.lastIndexOf('/* Keep image-led page hero content'))
  assertIncludes(visualFix, '.page-hero-with-image {\n  isolation: isolate;', 'hero stacking context')
  assertIncludes(visualFix, '.page-hero-with-image .page-hero-bg {\n  z-index: 0;', 'hero photo background layer')
  assertIncludes(visualFix, '.page-hero-with-image::before {\n  z-index: 1;', 'hero overlay above photo')
  assertIncludes(visualFix, '.page-hero-with-image::after {\n  z-index: 1;', 'hero fade above photo')
  assertIncludes(visualFix, '.page-hero-with-image > .container {\n  position: relative;\n  z-index: 2;', 'hero content foreground layer')
  assertIncludes(visualFix, 'color: var(--on-brand);', 'hero foreground color')
  assertIncludes(visualFix, '.page-hero-with-image .hero-lead,\n.page-hero-with-image .hero-trial-line', 'shared hero description and trial-note colors')
  assertIncludes(visualFix, '.cta-banner h2,\n.cta-banner h3 {\n  color: var(--on-brand);', 'CTA heading foreground')
  assertIncludes(visualFix, '.cta-banner p,\n.cta-banner li {\n  color: rgba(255, 250, 244, .84);', 'CTA body-copy foreground')
  assertIncludes(downloadHtml, 'id="download-version" style="margin-top:12px;font-size:0.85rem;"', 'download status inherits hero contrast')
})

test('breadcrumbs do not add a duplicate offset below the sticky header', () => {
  let breadcrumbPages = 0
  for (const name of readdirSync(resolve(root, 'marketing-site')).filter((item) => item.endsWith('.html'))) {
    const html = read(`marketing-site/${name}`)
    const breadcrumb = html.match(/<nav\b[^>]*aria-label="Breadcrumb"[^>]*>/)
    if (!breadcrumb) continue
    breadcrumbPages += 1
    assert.doesNotMatch(breadcrumb[0], /padding-top\s*:\s*100px/i, `${name} breadcrumb must not reserve space for a fixed header`)
  }
  assert.ok(breadcrumbPages >= 15, 'the shared breadcrumb contract should cover the marketing page family')
  assert.match(marketingStyles, /\.topbar\s*\{\s*position:\s*sticky;\s*top:\s*0;/, 'header remains sticky in normal document flow')
  assert.match(marketingStyles, /\.breadcrumbs\s*\{[^}]*list-style:\s*none;/s, 'breadcrumb markers are not browser-numbered')
  assert.match(marketingStyles, /\.breadcrumbs li \+ li::before\s*\{\s*content:\s*'›';/, 'breadcrumb levels have a visible separator')
})

test('mobile contact controls stay clear of content', () => {
  assert.match(marketingStyles, /@media\s*\(max-width:\s*640px\)\s*\{\s*\.wa-float\s*\{\s*display:\s*none\s*!important;/, 'fixed WhatsApp button is hidden on narrow screens')
  assertIncludes(restaurantHtml, '<span>Illustrative dining scene</span>', 'Restaurant photo caption stays customer-facing')
  assert.doesNotMatch(restaurantHtml, /no verified product screen shown/i, 'internal screenshot validation language is not shown to buyers')
})

test('installer safety guidance stays readable across dark marketing surfaces', () => {
  const darkHintRules = marketingStyles.slice(marketingStyles.lastIndexOf('/* Keep installer safety guidance readable'))
  assertIncludes(darkHintRules, '.bar-hero .installer-security-hint,\n.app-trial-band .installer-security-hint,\n.cta-banner .installer-security-hint', 'dark-surface hint foreground selectors')
  assertIncludes(darkHintRules, 'color: rgba(255, 250, 244, .88);', 'installer guidance foreground')
  assertIncludes(darkHintRules, '.bar-hero .installer-security-hint a {\n  color: #6ee7b7;', 'Bar contact-link foreground')
  assertIncludes(darkHintRules, '.app-trial-band .installer-security-hint a,\n.cta-banner .installer-security-hint a {\n  color: var(--on-brand);', 'Lodge and Restaurant contact-link foreground')

  for (const [name, html] of [
    ['Bar', barHtml],
    ['Lodge', lodgeHtml],
    ['Restaurant', restaurantHtml]
  ]) {
    assertIncludes(html, 'Windows may show “Windows protected your PC”', `${name} installer warning copy`)
    assertIncludes(html, 'select <strong>Run anyway</strong>', `${name} checked installer continuation step`)
    assertIncludes(html, 'If anything looks unfamiliar, stop and', `${name} safe installer recovery instruction`)
  }
  assertIncludes(barHtml, 'style="color:#6ee7b7;margin:14px 0 0;"', 'Bar trial status remains on its high-contrast green')
})

/* The generated shell (topbar, mobile nav, footer) comes from the site
   registry in marketing-site/src/sites.mjs, so the per-site navigation
   contract lives there: every site must expose the whole product family
   through its footer, every nav item must resolve to a page this build can
   place, and every product site must route each product home to a real
   subdomain origin. */
const PRODUCT_LANDING_PAGES = ['lodge-app', 'restaurant-pos', 'bar-pos', 'hotel', 'property']
const PRODUCT_IDS = ['lodge-camp', 'hospitality-pos', 'hotel', 'property-os']

function siteHomeSource(siteId) {
  const entry = SITE_PAGES[siteId].find((e) => (e.out || e.src) === 'index')
  assert.ok(entry, `${siteId} should build a home page`)
  return read(`marketing-site/${entry.src}.html`)
}

for (const [siteId, site] of Object.entries(SITES)) {
  assert.ok(site.brand?.name, `${siteId} should declare its public brand name`)
  assert.ok(site.brand?.logo, `${siteId} should declare its header logo`)
  assert.ok(site.brand?.footerLogo, `${siteId} should declare its footer logo`)
  const footerPages = site.footerLinks.filter((item) => item.page).map((item) => item.page)
  for (const landing of PRODUCT_LANDING_PAGES) {
    assert.ok(footerPages.includes(landing), `${siteId} footer should link the ${landing} landing page`)
  }

  for (const [itemKind, items] of [
    ['nav', site.nav],
    ['mobile nav', site.mobileNav],
    ['footer', site.footerLinks]
  ]) {
    for (const item of items) {
      const href = itemHref(item, siteId)
      assert.ok(href, `${siteId} ${itemKind} item "${item.label || item.page || item.href}" should resolve to a real page`)
    }
  }

  const config = siteConfig(site)
  assert.equal(config.id, siteId, `${siteId} site config identity`)
  assert.equal(config.origin, site.origin, `${siteId} site config origin`)
  for (const productId of PRODUCT_IDS) {
    assert.match(
      config.productPages[productId],
      /^https:\/\/(?:[a-z-]+\.)?tsabonno\.com\/$/,
      `${siteId} should route the ${productId} product home to a subdomain origin`
    )
  }

  const homeSource = siteHomeSource(siteId)

  // In-page anchors a site's own nav links to must exist in its home source.
  for (const item of [...site.nav, ...site.mobileNav]) {
    const anchor = (item.href || '').match(/^\.\/index\.html#(.+)$/)
    if (anchor) assertIncludes(homeSource, `id="${anchor[1]}"`, `${siteId} home anchor for "${item.label}"`)
  }

  // Product sites must identify their default product on the home body.
  if (site.defaultProduct) {
    assertIncludes(homeSource, `data-product="${site.defaultProduct}"`, `${siteId} home product identity`)
  }
}

// Every non-admin source page must stay free of the retired public brand.
for (const page of readdirSync(resolve(root, 'marketing-site')).filter((name) => name.endsWith('.html') && name !== 'admin.html')) {
  const html = read(`marketing-site/${page}`)
  const withoutLegacyInstallerFilename = html.replaceAll('Boroko-Bookings-1.3.16-x64.exe', '')
  assert.ok(!/\bBoroko\b/.test(withoutLegacyInstallerFilename), `${page} must not leak the retired public brand`)
}

assertIncludes(packagesHtml, 'Compare annual LodgingOS packages, Restaurant POS packages', 'packages metadata')
assertIncludes(packagesHtml, '<h3>Tsa Bonno HotelOS</h3>', 'packages page Hotel product')
assertIncludes(packagesHtml, 'href="./hotel.html#interest"', 'packages page Hotel interest link')
assertIncludes(packagesHtml, 'id="lodge-packages"', 'separate Lodge package section')
assertIncludes(packagesHtml, 'id="hotel-packages"', 'separate Hotel package section')
assertIncludes(packagesHtml, 'id="restaurant-packages"', 'separate Restaurant package section')
assertIncludes(packagesHtml, 'id="bar-package"', 'separate Bar package section')
assertIncludes(packagesHtml, 'Bar POS Base', 'Bar Base package name')
assertIncludes(packagesHtml, 'Optional annual add-ons', 'Bar add-on disclosure')
assertIncludes(packagesHtml, 'In-app assistant for workflow guidance', 'verified LodgingOS workflow assistant')
assertIncludes(packagesHtml, 'Management Controls', 'Standard package benefit label')
for (const unsupportedClaim of ['Most Popular', 'Multi-desk LAN sync', 'Built-in AI assistant', 'Positioning', 'Sales step']) {
  assert.ok(!packagesHtml.includes(unsupportedClaim), `packages page must not use unsupported or internal copy: ${unsupportedClaim}`)
  assert.ok(!featuresHtml.includes(unsupportedClaim), `features page must not use unsupported or internal copy: ${unsupportedClaim}`)
}
for (const [name, price] of [
  ['Stock &amp; Purchasing Pro', 'P2,500'],
  ['Accounting &amp; Workforce', 'P3,500'],
  ['Growth &amp; Multi-Outlet', 'P2,000']
]) {
  assertIncludes(packagesHtml, name, `${name} marketing name`)
  assertIncludes(packagesHtml, price, `${name} annual price`)
}
assertIncludes(packagesHtml, 'Requires Stock &amp; Purchasing Pro', 'Accounting dependency disclosure')
assertIncludes(packagesHtml, 'P6,000/year combined', 'Accounting and Purchasing combined price')
assertIncludes(packagesHtml, 'Manager mobile oversight', 'Bar package includes Manager mobile oversight')
assertIncludes(packagesHtml, 'Basic Reports for today, 7-day, and 30-day views with print/PDF', 'Starter basic report boundary')
assertIncludes(packagesHtml, 'Full Staff Management, full reports and exports', 'Standard full report boundary')
assertIncludes(packagesHtml, 'Up to 120 bookings/month, 6 rooms, 2 users', 'Starter capacity disclosure')
assertIncludes(packagesHtml, 'Up to 400 bookings/month, 20 rooms, 5 users', 'Standard capacity disclosure')
assertIncludes(packagesHtml, 'Up to 600 bookings/month, 30 rooms, 10 users', 'Pro capacity disclosure')

const packageMarkup = normalizeMarkup(packagesHtml)
const lodgePackagesMarkup = sliceBetween(
  packageMarkup,
  '<section class="section pricing-section" id="lodge-packages">',
  '<section class="section" id="hotel-packages">',
  'Lodge package section'
)
const starterCard = sliceBetween(lodgePackagesMarkup, '<h3>Starter</h3>', '<h3>Standard</h3>', 'Starter package card')
const standardCard = sliceBetween(lodgePackagesMarkup, '<h3>Standard</h3>', '<h3>Pro</h3>', 'Standard package card')
const proCard = lodgePackagesMarkup.slice(lodgePackagesMarkup.indexOf('<h3>Pro</h3>'))
const hotelPackagesMarkup = sliceBetween(
  packageMarkup,
  '<section class="section" id="hotel-packages">',
  '<section class="section section-contrast" id="restaurant-packages">',
  'Hotel package section'
)

test('public Lodge package cards state the exact Starter, Standard, and Pro boundaries', () => {
  for (const phrase of [
    'Users & Access Lite',
    'Customer-owned backup',
    'support-led recovery',
    'immutable operational audit evidence',
    'Guest Deposits Lite'
  ]) {
    assert.ok(starterCard.toLowerCase().includes(phrase.toLowerCase()), `Starter should include ${phrase}`)
  }
  assert.match(starterCard, /Basic Reports[\s\S]{0,220}(?:print|PDF)/i)
  assert.doesNotMatch(starterCard, /CSV|Excel|full reports? and exports|Prepayments Management|Credit Control & Automation|Full Staff Management|Manager App/i)

  assert.match(standardCard, /Prepayments Management/i)
  assert.match(standardCard, /Full Staff Management|full staff/i)
  assert.match(standardCard, /Full reports(?: and exports)?/i)
  assert.doesNotMatch(standardCard, /Credit Control & Automation/i)
  assert.doesNotMatch(standardCard, /Manager App/i)

  assert.match(proCard, /Credit Control & Automation/i)
  assert.match(proCard, /Manager PWA owner overview/i)
  assert.match(proCard, /selected actions follow product and user permissions/i)
})

test('Hotel Core publicly carries the full accommodation deposit depth', () => {
  assert.match(hotelPackagesMarkup, /Hotel Core/i)
  for (const phrase of ['Guest Deposits Lite', 'Prepayments Management', 'Credit Control & Automation']) {
    assertIncludes(hotelPackagesMarkup, phrase, `Hotel Core ${phrase}`)
  }
})

test('generated site shells keep product identity, navigation, and trial availability accurate', () => {
  const output = resolve(root, '.tmp', `marketing-qa-generated-${randomUUID()}`)
  try {
    const built = spawnSync(process.execPath, ['scripts/build-marketing-sites.mjs'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, MARKETING_OUTPUT_DIR: output }
    })
    assert.equal(built.status, 0, `${built.stdout}\n${built.stderr}`)

    for (const [siteId, site] of Object.entries(SITES)) {
      const index = readFileSync(resolve(output, siteId, 'index.html'), 'utf8')
      const config = readFileSync(resolve(output, siteId, 'site-config.js'), 'utf8')
      assert.ok(index.includes(`<strong>${site.brand.name}</strong>`), `${siteId} header should use its product name`)
      assert.ok(index.includes(`src="${site.brand.logo}"`), `${siteId} header should use its product logo`)
      assert.ok(index.includes(`src="${site.brand.footerLogo}"`), `${siteId} footer should use its product logo`)
      assert.ok(index.includes('aria-label="Main navigation"'), `${siteId} should have accessible primary navigation`)
      assert.ok(index.includes('aria-label="Mobile navigation"'), `${siteId} should have accessible mobile navigation`)
      assert.ok(config.includes(site.origin), `${siteId} config should retain its canonical origin`)
    }

    for (const siteId of ['lodge', 'restaurant', 'bar']) {
      const index = readFileSync(resolve(output, siteId, 'index.html'), 'utf8')
      assert.ok(index.includes('data-action="download"'), `${siteId} should keep its trial handoff`)
    }
    for (const siteId of ['hotel', 'property']) {
      const index = readFileSync(resolve(output, siteId, 'index.html'), 'utf8')
      assert.ok(index.includes('data-action="interest"'), `${siteId} should offer interest registration, not a trial`)
      assert.ok(index.includes('Coming soon'), `${siteId} should state its coming-soon availability`)
      assert.ok(!index.includes('data-action="download"'), `${siteId} must not expose a download action`)
    }
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})

test('marketing QA output refuses existing directories, links, and paths outside the workspace temp root', () => {
  const id = randomUUID()
  const existing = resolve(root, '.tmp', `marketing-qa-existing-${id}`)
  const marker = resolve(existing, 'keep.txt')
  const linkedTarget = resolve(root, '.tmp', `marketing-qa-link-target-${id}`)
  const linkedOutput = resolve(root, '.tmp', `marketing-qa-link-${id}`)
  const escaped = resolve(root, 'docs', 'engineering', 'marketing-site', `marketing-qa-escape-${id}`)

  mkdirSync(existing)
  writeFileSync(marker, 'preserve this QA evidence')
  mkdirSync(linkedTarget)
  writeFileSync(resolve(linkedTarget, 'keep.txt'), 'preserve linked evidence')
  mkdirSync(escaped)
  writeFileSync(resolve(escaped, 'keep.txt'), 'preserve outside-root evidence')

  try {
    symlinkSync(linkedTarget, linkedOutput, 'junction')

    for (const [output, expectedMessage, evidencePath, expectedValue] of [
      [existing, 'already exists', marker, 'preserve this QA evidence'],
      [linkedOutput, 'already exists', resolve(linkedTarget, 'keep.txt'), 'preserve linked evidence'],
      [escaped, 'inside the real workspace .tmp directory', resolve(escaped, 'keep.txt'), 'preserve outside-root evidence']
    ]) {
      const result = spawnSync(process.execPath, ['scripts/build-marketing-sites.mjs'], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, MARKETING_OUTPUT_DIR: output }
      })
      assert.notEqual(result.status, 0, `${output} should be rejected`)
      assert.ok(`${result.stdout}\n${result.stderr}`.includes(expectedMessage), `${output} should explain the rejection`)
      assert.equal(readFileSync(evidencePath, 'utf8'), expectedValue, `${output} must not erase existing evidence`)
    }
  } finally {
    rmSync(linkedOutput, { recursive: true, force: true })
    rmSync(existing, { recursive: true, force: true })
    rmSync(linkedTarget, { recursive: true, force: true })
    rmSync(escaped, { recursive: true, force: true })
  }
})

const brochureMarkup = normalizeMarkup(brochureHtml)
const brochureStandardJourney = sliceBetween(
  brochureMarkup,
  '<section class="brochure-page" aria-label="Standard package journey">',
  '<section class="brochure-page" aria-label="Pro package journey">',
  'brochure Standard journey'
)
const brochureProJourney = sliceBetween(
  brochureMarkup,
  '<section class="brochure-page" aria-label="Pro package journey">',
  '<section class="brochure-page" aria-label="Product capabilities">',
  'brochure Pro journey'
)
const brochurePackageLadder = sliceBetween(
  brochureMarkup,
  '<section class="brochure-page" aria-label="Packages">',
  '<section class="brochure-page dark-panel" aria-label="Contact and next steps">',
  'brochure package ladder'
)
const brochureStandardCard = sliceBetween(
  brochurePackageLadder,
  '<span class="label">Standard</span>',
  '<span class="label">Pro</span>',
  'brochure Standard card'
)

test('brochure scopes Manager PWA access to Pro and keeps it out of Standard', () => {
  assert.doesNotMatch(brochureStandardJourney, /Manager App/i)
  assert.doesNotMatch(brochureStandardCard, /Manager App/i)
  assert.match(brochureProJourney, /Manager PWA owner overview/i)
  assert.match(brochureProJourney, /selected mobile operations/i)
  assert.doesNotMatch(brochureProJourney, /read-only Manager App/i)
})

test('brochure print pages retain designed grids, contained screenshots, and readable trial guidance', () => {
  const printStart = brochureHtml.indexOf('@media print {')
  const printEnd = brochureHtml.indexOf('</style>', printStart)
  assert.notEqual(printStart, -1, 'brochure print rules should be present')
  assert.notEqual(printEnd, -1, 'brochure print rules should have a closing style tag')
  const printCss = brochureHtml.slice(printStart, printEnd)

  assert.match(printCss, /size:\s*A4 landscape/i)
  assert.match(printCss, /\.brochure-page\s*\{[^}]*width:\s*297mm[^}]*height:\s*210mm/s)
  assert.match(printCss, /\.workflow-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/s)
  assert.match(printCss, /\.package-ladder\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/s)
  assert.match(printCss, /\.proof-card img\s*\{[^}]*object-fit:\s*contain/s)
  assert.match(brochureHtml, /\.brochure-page\.dark-panel \.contact-card:not\(\.hero-contact\)\s*\{[^}]*background:\s*(?:var\(--brochure-cream\)|rgba\(255,\s*250,\s*241,\s*0\.96\))[^}]*color:\s*var\(--brochure-ink\)/s)
  assertIncludes(brochureHtml, 'guest houses, B&Bs, lodges, camps and motels', 'LodgingOS brochure audience')
  assertIncludes(brochureHtml, 'HotelOS for hotels and resorts and PropertyOS are separate coming-soon products.', 'brochure product availability boundary')
})

test('brochure builder explains an invalid configured browser without a stack trace', () => {
  const unavailableBrowser = resolve(root, '.tmp', `missing-browser-${randomUUID()}.exe`)
  const result = spawnSync(process.execPath, ['scripts/build-marketing-brochure.mjs'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, MARKETING_CHROMIUM_EXECUTABLE: unavailableBrowser }
  })
  const output = `${result.stdout}\n${result.stderr}`
  assert.notEqual(result.status, 0, 'an inaccessible configured browser should fail')
  assert.match(output, /MARKETING_CHROMIUM_EXECUTABLE does not point to an accessible browser/)
  assert.doesNotMatch(output, /^\s+at .*\n/m, 'browser configuration errors should not print a stack trace')
})

test('Manager App marketing does not claim mobile deposit mutations', () => {
  assertIncludes(managerAppHtml, 'Guest Deposit balances are read-only on mobile', 'Manager App Guest Deposit read-only boundary')
  const mobileCanList = sliceBetween(
    normalizeMarkup(managerAppHtml),
    'Managers CAN',
    'Front desk DOES on desktop',
    'Manager App mobile capability list'
  )
  assert.doesNotMatch(mobileCanList, /(?:receive|refund|reverse|allocate|reconcile|export|match|configure)[\s\S]{0,80}(?:deposit|prepayment|customer credit)/i)
})

assertIncludes(lodgeHtml, 'Basic Reports with print/PDF', 'Lodge Starter basic report positioning')
assertIncludes(packagesHtml, 'data-hotel-addon-builder', 'Hotel add-on builder')
assertIncludes(packagesHtml, 'Staff Operations &amp; Workforce', 'planned Hotel workforce add-on')
assertIncludes(packagesHtml, 'Maintenance &amp; Asset Management', 'planned Hotel asset add-on')
assertIncludes(packagesHtml, 'Events &amp; Venue Management', 'planned Hotel events add-on')
assert.ok(!packagesHtml.includes('<h3>Enterprise</h3>'), 'Lodge & Camp packages must not expose an Enterprise package')
assert.ok(!packagesHtml.includes('"name": "Enterprise"'), 'Lodge & Camp structured data must not expose an Enterprise package')
assert.ok(!packagesHtml.includes('"price": "37998"'), 'Lodge & Camp structured data must not expose the retired Enterprise price')

assertIncludes(netlifyToml, 'from = "/enterprise"', 'marketing Netlify redirects')
assertIncludes(netlifyToml, 'to = "/enterprise.html"', 'marketing Netlify redirects')
assertIncludes(netlifyToml, 'connect-src', 'marketing CSP')
assertIncludes(netlifyToml, 'https://oicgpknsmtvcsjacymum.supabase.co', 'marketing CSP Supabase allowlist')
assertIncludes(netlifyToml, 'from = "/lodge-app"', 'Lodge landing redirect')
assertIncludes(netlifyToml, 'from = "/hotel"', 'Hotel landing redirect')

for (const [name, html, product] of [
  ['Lodge', lodgeHtml, 'lodge-camp'],
  ['Restaurant POS', restaurantHtml, 'hospitality-pos'],
  ['Bar POS', barHtml, 'hospitality-pos']
]) {
  assertIncludes(html, `data-product="${product}"`, `${name} product identity`)
  assertIncludes(html, 'data-action="download"', `${name} trial registration`)
  assert.doesNotMatch(html, /href="https:\/\/github\.com\/Rabafi\/[^\"]+\/releases/i, `${name} must not publish a release shortcut in static HTML`)
  assert.doesNotMatch(html, /Direct Windows download|browser_download_url|\.exe/i, `${name} must not expose an installer before registration`)
}
assertIncludes(hotelHtml, 'data-product="hotel"', 'Hotel product identity')
assertIncludes(hotelHtml, 'Coming soon', 'Hotel availability')
assertIncludes(hotelHtml, 'href="#interest"', 'Hotel interest entry point')

assertIncludes(homeHtml, 'id="product-apps"', 'ecosystem application chooser')
assertIncludes(homeHtml, 'aria-label="Hospitality products"', 'simple business chooser')
assertIncludes(homeHtml, '<h2>LodgingOS</h2>', 'home LodgingOS identity')
assertIncludes(homeHtml, '<h2>HotelOS</h2>', 'home HotelOS identity')
assertIncludes(homeHtml, '<h2>Restaurant POS</h2>', 'home Restaurant POS identity')
assertIncludes(homeHtml, '<h2>Bar POS</h2>', 'home Bar POS identity')
assertIncludes(homeHtml, '<h2>PropertyOS</h2>', 'home PropertyOS identity')
assertIncludes(homeHtml, 'href="./lodge-app.html"', 'home Lodge landing link')
assertIncludes(homeHtml, 'href="./hotel.html"', 'home Hotel landing link')
assertIncludes(homeHtml, 'href="./restaurant-pos.html"', 'home Restaurant POS landing link')
assertIncludes(homeHtml, 'href="./bar-pos.html"', 'home Bar POS landing link')
assertIncludes(homeHtml, 'href="./property.html"', 'home PropertyOS landing link')
assert.match(homeHtml, /COMING SOON[\s\S]*HotelOS/)
assert.match(homeHtml, /COMING SOON[\s\S]*PropertyOS/)
assertIncludes(homeHtml, './assets/screenshots/desktop-dashboard.png', 'actual dashboard screenshot')
assertIncludes(homeHtml, './assets/screenshots/pwa-dashboard.png', 'actual Manager App dashboard screenshot')
assertIncludes(homeHtml, 'aria-label="Actual LodgingOS desktop and Manager App mobile screenshots with sample data"', 'paired product screenshot group identity')
assertIncludes(homeHtml, 'Actual desktop and Manager App screens · sample data', 'paired screenshot sample disclosure')
assertIncludes(homeHtml, './assets/screenshots/desktop-pos.png', 'actual POS screenshot')
assertIncludes(restaurantHtml, './assets/photos/desert-restaurant.webp', 'Restaurant POS generated restaurant photo')
assertIncludes(restaurantHtml, 'Illustrative dining scene', 'Restaurant scene is clearly an illustration rather than product proof')
assert.doesNotMatch(restaurantHtml, /no verified product screen shown/i, 'internal screenshot-validation wording is not public copy')
assert.ok(!restaurantHtml.includes('./assets/screenshots/desktop-pos.png'), 'Restaurant POS must not present the LodgingOS POS screenshot as its product screen')
assert.ok(!/offline-ready|offline-first|Works without internet|keeps selling when the internet drops/i.test(restaurantHtml), 'Restaurant POS must not promise unqualified offline behavior')
assert.ok(!/offline-ready|offline-first|Works offline|selling offline|sync when you reconnect/i.test(barHtml), 'Bar POS must not promise unqualified offline behavior')
assertIncludes(barHtml, './assets/screenshots/bar-service-stock-sample.png', 'Bar POS actual manual capture')
assertIncludes(barHtml, 'Actual Bar POS screen · Demo Bar sample data', 'Bar POS actual screen sample label')
assert.ok(!barHtml.includes('bar-display-mockup'), 'Bar POS must not use its fabricated HTML interface mock-up')
assertIncludes(lodgeHtml, './assets/screenshots/desktop-dashboard.png', 'LodgingOS actual desktop screenshot')
assertIncludes(lodgeHtml, './assets/screenshots/pwa-dashboard.png', 'LodgingOS actual Manager App screenshot')
assertIncludes(lodgeHtml, 'Manager App · Pro', 'LodgingOS Manager App package boundary')
assertIncludes(lodgeHtml, 'read-only owner overview included with Pro', 'LodgingOS Pro overview behavior')
assertIncludes(lodgeHtml, 'selected operational actions', 'LodgingOS PWA actions are not described as globally read-only')
assertIncludes(managerAppHtml, 'not globally view-only', 'Manager PWA action boundary')
assert.ok(!/restaurant-grade|server-authoritative payments|LodgingOS.{0,80}(?:recipes|prep batches|ingredient variance)/i.test(lodgeHtml), 'LodgingOS page must not claim Restaurant-only workflows or payment implementation jargon')
assertIncludes(lodgeHtml, 'belong to the separate Restaurant POS product', 'LodgingOS states its restaurant-only feature boundary')
assertIncludes(brochureHtml, 'not a Restaurant or Bar POS screen', 'brochure LodgingOS screenshot disclosure')

test('restaurant feature details stay available through direct feature navigation', () => {
  for (const group of ['service', 'stock-team', 'cash-control', 'terminal', 'workflow']) {
    assertIncludes(restaurantHtml, `data-feature-detail="${group}"`, `Restaurant ${group} feature disclosure`)
  }
  for (const id of ['workspaces', 'floor', 'kitchen', 'stock', 'team', 'cash', 'terminal', 'pricing']) {
    assertIncludes(restaurantHtml, `href="#${id}"`, `Restaurant feature index link ${id}`)
  }
  assertIncludes(marketingScript, "details[data-feature-detail]", 'mobile feature disclosure initialization')
  assertIncludes(marketingScript, 'panel.open = true', 'feature navigation opens its matching disclosure')
  assertIncludes(marketingScript, "window.location.hash", 'deep-linked feature disclosure')
})
assertIncludes(marketingScript, "BUSINESS_FIELD_LABEL", 'product-specific trial form labels')
assertIncludes(marketingScript, "window.location.href = './hotel.html'", 'Hotel CTA routing')
assertIncludes(marketingScript, "querySelector('[data-hotel-addon-builder]')", 'Hotel add-on calculator wiring')

test('trial success never offers an installer for a different product', () => {
  const start = marketingScript.indexOf('  function showTrialSuccess(productId, plan, venueType, confirmationToken) {')
  const end = marketingScript.indexOf('  /* ======================================================================', start)
  assert.ok(start >= 0 && end > start, 'trial success function must exist')
  const body = { innerHTML: '', querySelector: () => ({ setAttribute() {}, focus() {} }) }
  const context = {
    document: { getElementById: () => body },
    PRODUCTS: {
      'lodge-camp': { name: 'LodgingOS', short: 'LodgingOS', page: '/lodge', fallbackUrl: 'https://example.com/lodge' },
      'hospitality-pos': { name: 'Restaurant POS', short: 'POS', page: '/pos', fallbackUrl: 'https://example.com/pos' }
    },
    releaseState: { status: 'available', productId: 'lodge-camp', url: 'https://example.com/lodge.exe', version: '1' },
    readTrialConfirmation: (productId) => ({ productId, confirmationToken: 'a4de1078-f851-4cde-a21e-69582ee599c1' }),
    WHATSAPP_LINK: 'https://example.com/contact',
    encodeURIComponent
  }
  const show = runInNewContext(marketingScript.slice(start, end) + '\nshowTrialSuccess', context)
  show('hospitality-pos', '', 'bar', 'a4de1078-f851-4cde-a21e-69582ee599c1')
  assert.match(body.innerHTML, /href="https:\/\/example\.com\/pos"/)
  assert.doesNotMatch(body.innerHTML, /lodge\.exe/)
  assert.match(body.innerHTML, /product=hospitality-pos/)
  show('lodge-camp', '', '', 'a4de1078-f851-4cde-a21e-69582ee599c1')
  assert.match(body.innerHTML, /href="https:\/\/example\.com\/lodge\.exe"/)
  assert.match(body.innerHTML, /product=lodge-camp/)
})

test('lead conflicts and timeouts do not claim a confirmed registration', async () => {
  const start = marketingScript.indexOf('  function submitLead(payload) {')
  const end = marketingScript.indexOf('  function attachTrialFormHandler', start)
  assert.ok(start >= 0 && end > start, 'lead submission function must exist')
  const context = {
    fetch: async () => ({ ok: false, status: 409 }),
    LEADS_TABLE: 'https://example.com/leads',
    SUPABASE_ANON_KEY: 'test',
    LEAD_TIMEOUT_MS: 100,
    AbortController,
    setTimeout,
    clearTimeout
  }
  const submit = runInNewContext(marketingScript.slice(start, end) + '\nsubmitLead', context)
  assert.equal((await submit({})).ok, false)
  context.fetch = async () => { const error = new Error('timeout'); error.name = 'AbortError'; throw error }
  const timeout = await submit({})
  assert.equal(timeout.ok, false)
  assert.equal(timeout.status, 'timeout')
})

test('download and thank-you source pages require registration and do not publish installer shortcuts', () => {
  for (const [name, html] of [['download', downloadHtml], ['thank-you', thankYouHtml]]) {
    assert.doesNotMatch(html, /href="https:\/\/github\.com\/Rabafi\/[^\"]+\/releases/i, `${name} must not publish a GitHub release URL`)
    assert.doesNotMatch(html, /browser_download_url|\.exe|Direct Windows download/i, `${name} must not publish an installer before lead confirmation`)
  }
  assertIncludes(downloadHtml, 'data-action="download"', 'download page registration action')
  assertIncludes(downloadHtml, 'href="https://tsabonno.com/contact"', 'download no-JavaScript recovery route')
  assertIncludes(thankYouHtml, 'This page alone does not confirm a registration', 'direct thank-you navigation is not confirmed')
  assert.ok(!/installer was downloaded|download has started/i.test(thankYouHtml), 'thank-you copy does not invent a download outcome')
  assertIncludes(marketingScript, 'We could not confirm whether your registration was received, so no installer is shown.', 'ambiguous lead failure withholds installer')
  assertIncludes(marketingScript, 'contact us on WhatsApp or email and we will check the request.', 'ambiguous lead failure has an actionable recovery')
  assertIncludes(marketingScript, "var definitiveRejection = [400, 401, 403, 404, 422]", 'only clear rejected requests can be retried')
  assertIncludes(marketingScript, "source: 'website-trial-' + productId + (venueType ? '-' + venueType : '')", 'Bar and Restaurant lead source is scoped without new CRM columns')
  assertIncludes(marketingScript, 'page: \' + ((document.body && document.body.dataset.page) || \'website\')', 'trial lead records its originating page in the existing notes field')
})

test('unsigned Windows installer guidance is clear, consistent, and source-aware', () => {
  for (const phrase of [
    'not yet digitally signed',
    'Windows protected your PC',
    'Unknown publisher',
    'More info',
    'Run anyway',
    'do not install it'
  ]) {
    assertIncludes(downloadHtml, phrase, `download guidance ${phrase}`)
  }
  assertIncludes(thankYouHtml, 'not yet digitally signed', 'post-download signing explanation')
  assertIncludes(thankYouHtml, 'More info', 'post-download Windows step')
  assertIncludes(thankYouHtml, 'ask us to confirm the installer', 'post-download safe recovery path')
  assert.ok(!thankYouHtml.includes('security prompt — click <strong>Run anyway</strong>'), 'post-download guidance must not tell users to bypass Windows without checking the source')
  assertIncludes(marketingScript, 'The next page shows the safe steps.', 'download modal signing heads-up')

  for (const [name, html] of [
    ['Lodge', lodgeHtml],
    ['Restaurant POS', restaurantHtml],
    ['Bar POS', barHtml]
  ]) {
    assertIncludes(html, 'Windows protected your PC', `${name} direct download Windows explanation`)
    assertIncludes(html, '<strong>More info</strong>', `${name} direct download More info step`)
    assertIncludes(html, '<strong>Run anyway</strong>', `${name} direct download checked continuation step`)
    assertIncludes(html, 'If anything looks unfamiliar, stop', `${name} direct download stop guidance`)
  }

  assertIncludes(marketingScript, "new URLSearchParams(window.location.search).get('product')", 'post-download product identity detection')
  assertIncludes(marketingScript, "'&product=' + encodeURIComponent(productId)", 'post-download product identity handoff')
  assertIncludes(marketingScript, "releaseState.productId === productId", 'installer matches selected product')
})

for (const [name, html, prices] of [
  ['Lodge', lodgeHtml, ['P8,999/year', 'P12,999/year', 'P18,999/year']],
  ['Hotel', hotelHtml, ['P37,998']],
  ['Restaurant', restaurantHtml, ['P13,999/year', 'P20,999/year', 'P25,999/year']],
  ['Bar', barHtml, ['P4,500']]
]) {
  for (const price of prices) assertIncludes(html, price, `${name} individual pricing`)
}

assertIncludes(barHtml, 'Manager Mobile App', 'Bar page Manager App feature')
assertIncludes(barHtml, 'Manager oversight included', 'Bar page PWA inclusion')
assertIncludes(barHtml, 'Bar POS Base is P4,500', 'Bar page Base hero pricing')
assertIncludes(managerAppHtml, 'LodgingOS, Restaurant POS, and Bar POS', 'Manager App availability is scoped to available product families')
assertIncludes(managerAppHtml, 'HotelOS for hotels and resorts is a separate product, coming soon.', 'Manager App excludes coming-soon HotelOS')
assertIncludes(managerAppHtml, 'Bar POS Base includes read-only Manager oversight', 'Manager App Bar Base boundary')
assertIncludes(managerAppHtml, 'optional Growth &amp; Multi-Outlet bundle adds the advanced Owner View', 'Manager App Growth boundary')
assert.ok(!managerAppHtml.includes('included with the Pro package'), 'Manager App must not claim it is only included with Pro')

test('pricing sections keep package advice within the LodgingOS funnel', () => {
  const fit = packagesHtml.indexOf('id="lodging-package-fit"')
  const upgrade = packagesHtml.indexOf('id="lodging-upgrade-path"')
  const hotel = packagesHtml.indexOf('id="hotel-packages"')
  const restaurant = packagesHtml.indexOf('id="restaurant-packages"')
  const bar = packagesHtml.indexOf('id="bar-package"')
  assert.ok(fit >= 0 && upgrade > fit && hotel > upgrade && restaurant > hotel && bar > restaurant)
  const barContent = packagesHtml.slice(bar)
  assert.doesNotMatch(barContent, /Choose Starter|Choose Standard|Choose Pro|Starter to Standard|Standard to Pro/)
  assertIncludes(packagesHtml.slice(fit, hotel), 'LodgingOS package fit', 'LodgingOS guidance label')
  assertIncludes(packagesHtml.slice(fit, hotel), 'LodgingOS upgrade path', 'LodgingOS upgrade label')
  assert.doesNotMatch(packagesHtml, /certified basic operating summary/i, 'no unsupported certification claim')
  assert.doesNotMatch(packagesHtml, /priceValidUntil/, 'no invented price validity date in package metadata')
  assert.doesNotMatch(homeHtml, /AggregateOffer/, 'homepage must not combine annual and one-time prices into one range')
})

test('shared download and thank-you pages do not leak LodgingOS package steps or unlimited trial access', () => {
  assertIncludes(downloadHtml, 'Package names and inclusions depend on the product', 'shared download package explanation')
  assert.doesNotMatch(downloadHtml, /Create your lodge|pick the package that fits your lodge|Starter, Standard, or Pro — upgrade seamlessly/)
  assertIncludes(thankYouHtml, 'Set up your business', 'shared thank-you setup step')
  assert.doesNotMatch(thankYouHtml, /Create your lodge|full access to all features/i)
})

test('accommodation property scope stays distinct from coming-soon HotelOS and PropertyOS', () => {
  for (const type of ['guest houses', 'B&amp;Bs', 'lodges', 'camps', 'motels']) {
    assertIncludes(homeHtml, type, `homepage LodgingOS scope: ${type}`)
    assertIncludes(lodgeHtml, type, `LodgingOS page scope: ${type}`)
  }
  assertIncludes(homeHtml, 'HotelOS for hotels and resorts and PropertyOS are separate products coming soon.', 'separate coming-soon products')
  assertIncludes(packagesHtml, 'Bar POS = one Base offering plus optional add-ons', 'single Bar Base and optional add-on structure')
assert.ok(!featuresHtml.includes('Multi-desk LAN sync'), 'features page must not claim an unsupported LodgingOS LAN sync mode')
})

assertIncludes(enterpriseHtml, 'id="enterprise-quote-form"', 'legacy Hotel quote form id')
assertIncludes(enterpriseHtml, 'data-product="hotel"', 'Hotel quotation product identity')
assertIncludes(enterpriseHtml, './quote.js', 'Hotel quote logic must be served as an external file (strict CSP)')
assertIncludes(enterpriseComposed, 'submit_public_subscription_request', 'Hotel public request RPC')
assertIncludes(enterpriseHtml, '<span>Hotel</span>', 'Hotel quotation summary')
assertIncludes(enterpriseComposed, 'Hotel: { annual: null', 'Hotel quote-confirmed pricing snapshot')
assertIncludes(enterpriseComposed, "payment_instructions: 'Manual payment only.", 'Hotel payment instructions')
assertIncludes(enterpriseComposed, 'activation happens only after Tsa Bonno approves payment proof', 'Hotel activation copy')
assert.ok(!enterpriseComposed.includes('<option value="Enterprise">'), 'Hotel quotation must not expose Enterprise as a selectable package')

// Premium-only add-ons (basic rates/corporate/housekeeping readiness are Hotel Core)
const expectedAddons = [
  'payment_gateway',
  'guest_portal',
  'multi_property',
  'advanced_rates',
  'multi_outlet_pos'
]

for (const addon of expectedAddons) {
  assertIncludes(enterpriseHtml, `value="${addon}"`, `Enterprise add-on ${addon}`)
  assertIncludes(enterpriseComposed, `${addon}: { annual:`, `Enterprise add-on pricing ${addon}`)
}

for (const coreNotAddon of ['rate_plans', 'corporate_accounts', 'advanced_housekeeping_mobile']) {
  assert.ok(
    !enterpriseHtml.includes(`value="${coreNotAddon}"`),
    `${coreNotAddon} must not be sold as a Hotel quotation add-on (included in Hotel Core or not advertised)`
  )
}

assert.ok(
  !/payment\s+(?:is|was)\s+(?:confirmed|processed|successful)/i.test(enterpriseComposed),
  'Enterprise marketing page must not claim online payment is confirmed or processed'
)

console.log('marketing-site-contract: ok')

test('homepage device mockup uses responsive derivatives of the authentic app captures', async () => {
  const sharp = (await import('sharp')).default
  assertIncludes(homeHtml, 'pwa-dashboard-400.avif 400w', 'homepage phone AVIF source set')
  assertIncludes(homeHtml, 'pwa-dashboard-400.webp 400w', 'homepage phone WebP source set')
  assert.doesNotMatch(homeHtml + managerAppHtml, /pwa-[a-z-]+-390[.](?:avif|webp)/, 'pages must not select the stale 390px phone captures')
  assertIncludes(homeHtml, 'desert-device-frame-keyed.webp', 'generated transparent device frame')
  assertIncludes(marketingStyles, '/* 2026-11-17 generated device composite */', 'generated device composition styles')
  assert.match(marketingStyles, /desert-dashboard-window img[\s\S]*?object-fit:\s*contain/, 'desktop capture must retain its aspect ratio')
  assert.match(marketingStyles, /desert-manager-phone img[\s\S]*?object-fit:\s*contain/, 'phone capture must retain its aspect ratio')
  assert.match(marketingStyles, /desert-device-stage\s*\{\s*bottom:\s*-6%;\s*left:\s*-4%;\s*width:\s*108%;/, 'mobile device hardware fits within the content viewport')

  const sourcePath = resolve(root, 'marketing-site/assets/screenshots/pwa-dashboard.png')
  const sourcePixels = await sharp(sourcePath).resize({ width: 400 }).removeAlpha().raw().toBuffer()
  for (const format of ['avif', 'webp']) {
    const variantPath = resolve(root, 'marketing-site/assets/generated/screenshots/pwa-dashboard-400.' + format)
    const metadata = await sharp(variantPath).metadata()
    assert.equal(metadata.width, 400, format + ' phone derivative width')
    assert.equal(metadata.height, 866, format + ' phone derivative height')
    const pixels = await sharp(variantPath).removeAlpha().raw().toBuffer()
    let absoluteDifference = 0
    for (let i = 0; i < sourcePixels.length; i += 1) absoluteDifference += Math.abs(sourcePixels[i] - pixels[i])
    assert.ok(absoluteDifference / sourcePixels.length < 6, format + ' derivative should retain the real Manager App screenshot content')
  }

  const framePath = resolve(root, 'marketing-site/assets/photos/desert-device-frame-keyed.webp')
  const frame = await sharp(framePath).raw().toBuffer({ resolveWithObject: true })
  const alphaAt = (x, y) => frame.data[(y * frame.info.width + x) * frame.info.channels + 3]
  assert.equal(alphaAt(600, 300), 0, 'laptop display is transparent for the real desktop capture')
  assert.equal(alphaAt(1500, 500), 0, 'phone display is transparent for the real Manager App capture')
  assert.ok(alphaAt(800, 60) > 200, 'hardware bezel remains opaque')
})

test('Bar and Restaurant marketing copy stays within commissioned and online workflow boundaries', () => {
  assertIncludes(barHtml, 'when confirmed for your commissioned release.', 'Bar add-on release boundary')
  assertIncludes(barHtml, 'Internet and mobile data service are supplied by your provider.', 'Bar mobile connection dependency')
  assertIncludes(packagesHtml, 'when confirmed for your commissioned release.', 'package add-on release boundary')
  assert.doesNotMatch(barHtml, /Monthly internet bills/i, 'Bar licence should not bundle a provider service')
  assertIncludes(restaurantHtml, 'staff can send a WhatsApp update when a table is ready', 'staff-triggered WhatsApp update')
  assertIncludes(restaurantHtml, 'Managers can generate an owner digest on demand', 'on-demand owner digest')
  assertIncludes(restaurantHtml, 'Selected POS sales can continue on supported, configured terminals', 'scoped offline POS support')
  assertIncludes(restaurantHtml, 'Reservations, waitlist changes, owner-digest generation, and live mobile views require an internet connection.', 'online-only workflow boundary')
})
