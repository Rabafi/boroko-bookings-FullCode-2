#!/usr/bin/env node
// @ts-check
/**
 * Unattended release discovery scheduler entry point.
 *
 * Runs in a repository-supported CI runtime (GitHub Actions schedule) OR any
 * server runtime WITHOUT Command Central open. Uses the SAME discovery +
 * reconciliation logic as the authorized Command Central "Check for releases"
 * action (src/main/releases/releaseDiscoveryService.js).
 *
 * Credentials stay in the server/CI runtime, never in clients:
 *   SUPABASE_URL                 (or RELEASE_SUPABASE_URL)
 *   SUPABASE_SERVICE_ROLE_KEY    (or RELEASE_SUPABASE_SERVICE_KEY)  -- server only
 *   GITHUB_TOKEN / RELEASE_DISCOVERY_GITHUB_TOKEN (optional; raises rate limit)
 *
 * Discovery only registers + verifies DRAFTS. It never approves, never starts
 * a rollout, never sets force_update.
 *
 * Optional: RELEASE_PRODUCTS=lodge-camp,hotel  RELEASE_TAG_OR_VERSION=1.2.3
 */
import { createClient } from '@supabase/supabase-js'
import * as yaml from 'js-yaml'
import { runReleaseDiscovery } from '../src/main/releases/releaseDiscoveryService.js'
import { RELEASE_PRODUCT_IDS } from '../src/shared/releases/releaseProducts.js'

function required(name, alt) {
  const v = process.env[name] || (alt ? process.env[alt] : undefined)
  if (!v || !String(v).trim()) throw new Error(`Missing required environment variable ${name}`)
  return String(v).trim()
}

async function main() {
  const supabaseUrl = required('SUPABASE_URL', 'RELEASE_SUPABASE_URL')
  const serviceKey = required('SUPABASE_SERVICE_ROLE_KEY', 'RELEASE_SUPABASE_SERVICE_KEY')
  const productIds = (process.env.RELEASE_PRODUCTS || '').split(',').map((s) => s.trim()).filter(Boolean)
  const tagOrVersion = process.env.RELEASE_TAG_OR_VERSION?.trim() || undefined
  const operationId = process.env.RELEASE_RUN_ID?.trim() || `scheduled-${new Date().toISOString().slice(0, 16)}`
  const token = process.env.GITHUB_TOKEN || process.env.RELEASE_DISCOVERY_GITHUB_TOKEN || undefined

  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })

  const known = new Set(RELEASE_PRODUCT_IDS)
  const selected = productIds.length ? productIds.filter((p) => known.has(/** @type {any} */ (p))) : [...RELEASE_PRODUCT_IDS]
  if (productIds.length && selected.length === 0) throw new Error(`No known products in RELEASE_PRODUCTS=${productIds.join(',')}`)

  const result = await runReleaseDiscovery({
    db,
    yamlModule: yaml,
    productIds: selected,
    tagOrVersion,
    actorKind: 'job',
    actorId: process.env.RELEASE_JOB_IDENTITY?.trim() || 'release-discovery-scheduler',
    operationId,
    token
  })

  console.log(JSON.stringify({ ok: result.ok, ran_at: new Date().toISOString(), results: result.results }, null, 2))
  // Per-product failures are reported but don't hide independent results; non-zero exit for monitoring.
  if (!result.ok) process.exitCode = 1
}

main().catch((err) => { console.error(err?.stack || err?.message || String(err)); process.exit(1) })
