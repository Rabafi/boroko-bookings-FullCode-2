// @ts-check
/**
 * Immutable artifact evidence + fingerprint.
 *
 * A filename or a hash declared inside a manifest alone does NOT prove
 * installer authenticity. The pinned evidence we bind approval to is the
 * combination, from authoritative sources:
 *   - fixed repository + tag + GitHub release id/node id + published state
 *   - GitHub asset id / node id / name / size / `state` / `updated_at`
 *   - GitHub authoritative asset `digest` (sha256) when published
 *   - latest.yml manifest version + per-file sha512 + size
 *   - sha512 recomputed by downloading the artifact once + sha256 recomputed
 *   - (at install time) electron-updater's own Windows publisher/signature check
 *
 * The `artifact_fingerprint` is a sha256 over the canonical JSON of the
 * pinned artifact evidence. Any change to artifact identity/metadata changes
 * the fingerprint; an ordinary release-notes edit does not.
 */
import { createHash } from 'node:crypto'

/** @typedef {{
 *   name:string, size:number, github_asset_id?:number|null, node_id?:string|null,
 *   content_type?:string|null, state?:string|null, updated_at?:string|null,
 *   digest_sha256?:string|null, manifest_sha512?:string|null, sha512_verified?:boolean, sha256_verified?:boolean
 * }} ArtifactEvidence */

/** @typedef {{
 *   github_owner:string, github_repo:string, github_tag:string, github_release_id?:number|null,
 *   version:string, artifacts:ArtifactEvidence[], manifest_version?:string|null, manifest_path?:string|null
 * }} PinnedArtifact */

/** stable canonical JSON (sorted keys, no undefined) @param {unknown} value */
/** @param {unknown} value @returns {string} */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  /** @type {string[]} */
  const entries = Object.keys(value)
    .filter((k) => /** @type {Record<string,unknown>} */ (value)[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(/** @type {Record<string,unknown>} */ (value)[k])}`)
  return `{${entries.join(',')}}`
}

/**
 * Fingerprint over pinned artifact evidence. Excludes release notes/title
 * (ordinary notes edits don't revoke approval). @param {PinnedArtifact} pinned
 */
export function artifactFingerprint(pinned) {
  const core = {
    github_owner: pinned.github_owner,
    github_repo: pinned.github_repo,
    github_tag: pinned.github_tag,
    github_release_id: pinned.github_release_id ?? null,
    version: pinned.version,
    manifest_version: pinned.manifest_version ?? null,
    manifest_path: pinned.manifest_path ?? null,
    artifacts: (pinned.artifacts || [])
      .map((a) => ({
        name: a.name,
        size: a.size,
        github_asset_id: a.github_asset_id ?? null,
        node_id: a.node_id ?? null,
        state: a.state ?? null,
        updated_at: a.updated_at ?? null,
        digest_sha256: a.digest_sha256 ?? null,
        manifest_sha512: a.manifest_sha512 ?? null
      }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }
  return createHash('sha256').update(canonicalJson(core)).digest('hex')
}

/** @param {Buffer} data */
export function sha256Hex(data) { return createHash('sha256').update(data).digest('hex') }
/** @param {Buffer} data */
export function sha512Base64(data) { return createHash('sha512').update(data).digest('base64') }
/** @param {Buffer} data */
export function sha512Hex(data) { return createHash('sha512').update(data).digest('hex') }
