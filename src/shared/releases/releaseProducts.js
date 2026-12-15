// @ts-check
/**
 * Fixed distribution scope for Command Central release automation.
 *
 * Only the three cloud Windows desktop products published to GitHub Releases
 * participate. Command Central itself is shipped inside those products.
 *
 * Explicitly OUT of scope (verified isolated, never reconciled here):
 *   - Local Bar package maintenance (`services/bar-local`, `hospitality-pos`
 *     local-Bar signed offline packages handled by `desktopUpdate*`, no hosted feed)
 *   - Legacy POS (`legacy-pos`, separate app `com.boroko.poslegacy`, separate
 *     GitHub feed `Rabafi/boroko-pos-legacy-releases`, product id namespace is
 *     NOT shared with `hospitality-pos` distribution rows here)
 *   - Manager PWA (web deployment, no desktop updater feed)
 *   - Public booking site (web deployment, no desktop updater feed)
 *
 * Windows identities (appId), stored-data identities (appDataName) and
 * per-product GitHub feeds are compatibility contracts and must not change.
 */

export const RELEASE_PRODUCTS = Object.freeze({
  'lodge-camp': Object.freeze({
    id: 'lodge-camp',
    // Display name in Command Central
    label: 'LodgingOS',
    // Preserved Windows application identity (electron-builder appId)
    appId: 'com.boroko.bookings',
    // Preserved stored-data directory identity
    appDataName: 'boroko-bookings',
    // Fixed GitHub repository (owner/name). Discovery never queries anything else.
    repoOwner: 'Rabafi',
    repoName: 'boroko-bookings-releases',
    // Built artifact name prefix (electron-builder artifactName before -${version}-${arch})
    artifactPrefix: 'Tsa-Bonno-LodgingOS',
    artifactArch: 'x64',
    // electron-updater channel file for a stable Windows (NSIS) build
    manifestName: 'latest.yml',
    channel: 'latest',
    stableOnly: true
  }),
  hotel: Object.freeze({
    id: 'hotel',
    label: 'HotelOS',
    appId: 'com.boroko.hotel',
    appDataName: 'boroko-hotel',
    repoOwner: 'Rabafi',
    repoName: 'boroko-hotel-releases',
    artifactPrefix: 'Tsa-Bonno-HotelOS',
    artifactArch: 'x64',
    manifestName: 'latest.yml',
    channel: 'latest',
    stableOnly: true
  }),
  'hospitality-pos': Object.freeze({
    id: 'hospitality-pos',
    label: 'Restaurant & Bar POS',
    appId: 'com.boroko.hospitalitypos',
    appDataName: 'boroko-hospitality-pos',
    repoOwner: 'Rabafi',
    repoName: 'boroko-hospitality-pos-releases',
    artifactPrefix: 'Tsa-Bonno-Restaurant-Bar-POS',
    artifactArch: 'x64',
    manifestName: 'latest.yml',
    channel: 'latest',
    stableOnly: true
  })
})

/** @typedef {keyof typeof RELEASE_PRODUCTS} ReleaseProductId */

export const RELEASE_PRODUCT_IDS = Object.freeze(/** @type {ReleaseProductId[]} */ (Object.keys(RELEASE_PRODUCTS)))

/** Products that are explicitly excluded from this distribution path (verified isolation). */
export const EXCLUDED_DISTRIBUTION_PRODUCTS = Object.freeze({
  'legacy-pos': Object.freeze({ appId: 'com.boroko.poslegacy', repo: 'Rabafi/boroko-pos-legacy-releases', reason: 'Legacy POS is a separate app with a separate feed; not part of Command Central release automation' }),
  'bar-local': Object.freeze({ appId: null, repo: null, reason: 'Local Bar uses signed offline package maintenance, never a hosted GitHub feed' }),
  'manager-pwa': Object.freeze({ appId: null, repo: null, reason: 'Manager PWA is a web deployment, no desktop updater' }),
  'booking-site': Object.freeze({ appId: null, repo: null, reason: 'Public booking site is a web deployment, no desktop updater' })
})

/** @param {unknown} productId @returns {productId is ReleaseProductId} */
export function isReleaseProduct(productId) {
  return typeof productId === 'string' && Object.prototype.hasOwnProperty.call(RELEASE_PRODUCTS, productId)
}

/** @param {unknown} productId @returns {ReleaseProductId} */
export function normalizeReleaseProductId(productId) {
  if (isReleaseProduct(productId)) return productId
  throw new Error(`Unknown release product: ${String(productId)}`)
}

/** @param {unknown} productId */
export function getReleaseProduct(productId) {
  return RELEASE_PRODUCTS[normalizeReleaseProductId(productId)]
}

/** Canonical GitHub repo slug `owner/name`. @param {unknown} productId */
export function getReleaseRepoSlug(productId) {
  const p = getReleaseProduct(productId)
  return `${p.repoOwner}/${p.repoName}`
}

/** Canonical tag download URL base for a fixed repository + tag. @param {unknown} productId @param {string} tag */
export function getReleaseTagDownloadBase(productId, tag) {
  const p = getReleaseProduct(productId)
  const safeTag = String(tag || '').trim()
  if (!safeTag || /[\s/\\?#]/.test(safeTag) || safeTag.includes('..')) throw new Error(`Invalid release tag: ${String(tag)}`)
  return `https://github.com/${p.repoOwner}/${p.repoName}/releases/download/${encodeURIComponent(safeTag)}`
}
