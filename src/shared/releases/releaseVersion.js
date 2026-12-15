// @ts-check
/**
 * Version normalization consistent with the actual electron-updater consumer.
 *
 * electron-updater uses `semver` (`new SemVer(...)`, `semver.gt`, `semver.valid`).
 * A stable Windows release for these products is `MAJOR.MINOR.PATCH` with no
 * prerelease and no build metadata. GitHub tags may carry a leading `v`.
 * We store ONE normalized form (`1.2.3`) as the `version` + unique key so the
 * published GitHub version, the `latest.yml` manifest version and the updater
 * `currentVersion` compare identically.
 */

// Strict semver 2.0.0 (https://semver.org). Prerelease/build allowed to detect,
// but stable distribution rejects anything that is not a clean stable release.
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/

const STABLE_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

/**
 * Strip a single leading `v`/`V`, trim whitespace. electron-updater semver
 * accepts a leading `v`, and GitHub tags conventionally use `vX.Y.Z`.
 * @param {unknown} input
 */
export function stripVersionPrefix(input) {
  const raw = String(input ?? '').trim()
  return raw.replace(/^[vV](?=\d)/, '')
}

/**
 * @param {unknown} input
 * @returns {string|null} normalized semver string or null if not valid semver
 */
export function normalizeReleaseVersion(input) {
  const cleaned = stripVersionPrefix(input)
  if (!cleaned) return null
  const match = SEMVER_RE.exec(cleaned)
  if (!match) return null
  // Canonicalize: no build metadata preserved for comparison identity,
  // prerelease retained but such versions are never stable-eligible.
  const major = match[1]
  const minor = match[2]
  const patch = match[3]
  const prerelease = match[4] ? `-${match[4]}` : ''
  // Build metadata does not affect precedence; drop it for identity.
  return `${major}.${minor}.${patch}${prerelease}`
}

/** @param {unknown} input @returns {boolean} */
export function isValidSemver(input) {
  return normalizeReleaseVersion(input) !== null
}

/**
 * @param {unknown} input @returns {boolean}
 * Stable, distributable release version: exact `X.Y.Z`, no prerelease/build.
 */
export function isStableReleaseVersion(input) {
  const n = normalizeReleaseVersion(input)
  return n !== null && STABLE_RE.test(n)
}

/** @param {unknown} input @returns {boolean} prerelease component present */
export function isPrereleaseVersion(input) {
  const n = normalizeReleaseVersion(input)
  return n !== null && n.includes('-')
}

/**
 * Split into numeric components for deterministic ordering / SQL key.
 * @param {unknown} input @returns {{major:number,minor:number,patch:number}}
 */
export function versionParts(input) {
  const n = normalizeReleaseVersion(input)
  if (!n) return { major: 0, minor: 0, patch: 0 }
  const [core] = n.split('-')
  const [major, minor, patch] = core.split('.').map((x) => Number.parseInt(x, 10) || 0)
  return { major, minor, patch }
}

/**
 * Compare two versions like electron-updater `semver` (a<b -1, a==b 0, a>b 1).
 * Invalid versions sort lowest. Prerelease < release for same core.
 * @param {unknown} a @param {unknown} b
 */
export function compareVersions(a, b) {
  const na = normalizeReleaseVersion(a)
  const nb = normalizeReleaseVersion(b)
  if (na === null && nb === null) return 0
  if (na === null) return -1
  if (nb === null) return 1
  const pa = versionParts(na)
  const pb = versionParts(nb)
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1
  const preA = na.includes('-') ? na.slice(na.indexOf('-') + 1) : null
  const preB = nb.includes('-') ? nb.slice(nb.indexOf('-') + 1) : null
  if (preA === null && preB === null) return 0
  if (preA === null) return 1 // release > prerelease
  if (preB === null) return -1
  // numeric identifiers have lower precedence than alphanumeric; compare lexicographically otherwise
  return preA < preB ? -1 : preA > preB ? 1 : 0
}

/** @param {unknown} a @param {unknown} b @returns {boolean} a is strictly newer than b */
export function isNewerVersion(a, b) {
  return compareVersions(a, b) > 0
}
