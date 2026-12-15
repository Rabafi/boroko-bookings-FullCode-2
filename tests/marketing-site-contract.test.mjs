import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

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
const brochureHtml = read('marketing-site/brochure.html')
const marketingScript = read('marketing-site/script.js')
const netlifyToml = read('marketing-site/netlify.toml')

for (const page of readdirSync(resolve(root, 'marketing-site')).filter((name) => name.endsWith('.html') && !['admin.html', '404.html'].includes(name))) {
  const html = read(`marketing-site/${page}`)
  const withoutLegacyInstallerFilename = html.replaceAll('Boroko-Bookings-1.3.16-x64.exe', '')
  assert.ok(!/\bBoroko\b/.test(withoutLegacyInstallerFilename), `${page} must not leak the retired public brand`)
}

assertIncludes(packagesHtml, 'Starter, Standard and Pro', 'packages introduction')
assertIncludes(packagesHtml, 'id="lodge-packages"', 'separate Lodge package section')
assertIncludes(packagesHtml, 'id="restaurant-packages"', 'separate Restaurant package section')
assertIncludes(packagesHtml, 'id="bar-package"', 'separate Bar package section')
assertIncludes(packagesHtml, 'Bar POS Base', 'Bar Base package name')
assertIncludes(packagesHtml, 'Optional annual add-ons', 'Bar add-on disclosure')
for (const [name, price] of [
  ['Stock &amp; Purchasing Pro', 'P2,500'],
  ['Accounting &amp; Workforce', 'P3,500'],
  ['Growth &amp; Multi-Outlet', 'P2,000']
]) {
  assertIncludes(packagesHtml, name, `${name} marketing name`)
  assertIncludes(packagesHtml, price, `${name} annual price`)
}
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
  '<section class="section section-contrast" id="restaurant-packages">',
  'Lodge package section'
)
const starterCard = sliceBetween(lodgePackagesMarkup, '<h3>Starter</h3>', '<h3>Standard</h3>', 'Starter package card')
const standardCard = sliceBetween(lodgePackagesMarkup, '<h3>Standard</h3>', '<h3>Pro</h3>', 'Standard package card')
const proCard = lodgePackagesMarkup.slice(lodgePackagesMarkup.indexOf('<h3>Pro</h3>'))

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
  assert.match(proCard, /Manager PWA owner overview; selected actions follow product and user permissions/i)
})

test('Hotel is interest-only and its pricing is absent', () => {
  assertIncludes(hotelHtml, 'Register interest', 'Hotel interest')
  assert.doesNotMatch(hotelHtml + packagesHtml + enterpriseHtml, /P37,998|37998|data-hotel-addon-builder/)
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

test('brochure scopes Manager App actions and excludes it from Standard', () => {
  assert.doesNotMatch(brochureStandardJourney, /Manager App/i)
  assert.doesNotMatch(brochureStandardCard, /Manager App/i)
  assert.match(brochureProJourney, /selected mobile operations where the product features and user permissions allow/i)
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
assert.ok(!packagesHtml.includes('<h3>Enterprise</h3>'), 'Lodge & Camp packages must not expose an Enterprise package')
assert.ok(!packagesHtml.includes('"name": "Enterprise"'), 'Lodge & Camp structured data must not expose an Enterprise package')
assert.ok(!packagesHtml.includes('"price": "37998"'), 'Lodge & Camp structured data must not expose the retired Enterprise price')

assertIncludes(netlifyToml, 'from = "/enterprise"', 'marketing Netlify redirects')
assertIncludes(netlifyToml, 'to = "/enterprise.html"', 'marketing Netlify redirects')
assertIncludes(netlifyToml, 'connect-src', 'marketing CSP')
assertIncludes(netlifyToml, 'https://oicgpknsmtvcsjacymum.supabase.co', 'marketing CSP Supabase allowlist')
assertIncludes(netlifyToml, 'from = "/lodge-app"', 'Lodge landing redirect')
assertIncludes(netlifyToml, 'from = "/hotel"', 'Hotel landing redirect')

test('available products expose registration and planned products offer interest', () => {
  for (const [name, html] of [['Lodge', lodgeHtml], ['Restaurant', restaurantHtml], ['Bar', barHtml]]) {
    assertIncludes(html, 'data-action="download"', name + ' registration')
  }
  assertIncludes(hotelHtml, 'Register interest', 'Hotel interest')
  assertIncludes(enterpriseHtml, 'Register interest', 'Hotel enquiry')
  assert.ok(!enterpriseHtml.includes('enterprise-quote-form'))
  assert.ok(!marketingScript.includes('boroko-hotel-releases'))
})

test('homepage identifies the products and has a trial action', () => {
  for (const phrase of ['id="product-apps"', 'LodgingOS', 'HotelOS', 'Restaurant POS', 'Bar POS', 'data-action="download"']) {
    assertIncludes(homeHtml, phrase, 'homepage')
  }
})

test('unsigned Windows guidance includes source checks and recovery', () => {
  assertIncludes(marketingScript, 'Windows may not recognise this new installer yet', 'confirmed installer guidance')
  assertIncludes(thankYouHtml, 'not yet digitally signed', 'post-download guidance')
  assertIncludes(thankYouHtml, 'ask us to confirm the installer', 'installer recovery')
})

test('public prices and Manager boundaries remain explicit', () => {
  for (const [html, prices] of [[lodgeHtml, ['P8,999/year', 'P12,999/year', 'P18,999/year']], [restaurantHtml, ['P13,999/year', 'P20,999/year', 'P25,999/year']], [barHtml, ['P4,500']]]) {
    for (const price of prices) assertIncludes(html, price, 'product price')
  }
  assertIncludes(managerAppHtml, 'Guest Deposit balances are read-only on mobile', 'Manager financial boundary')
  assertIncludes(packagesHtml, 'Optional annual add-ons', 'Bar add-on boundary')
})
