// @ts-check

const BLOCKER_GUIDANCE = Object.freeze({
  authority_not_commissioned: { label: 'Local Bar setup is not commissioned.', route: '/hpos/setup' },
  no_active_staff: { label: 'Add or activate at least one local staff account.', route: '/staff' },
  empty_catalogue: { label: 'Add at least one active product to the local catalogue.', route: '/hpos/menu' },
  authority_read_only: { label: 'The local database is read-only. Stop trading and ask the owner to review service health.', route: '/hpos/system-health' },
  durable_storage_settings_required: { label: 'Required database durability settings are unavailable. Local writes remain blocked; ask the owner to review service health.', route: '/hpos/system-health' },
  authority_fenced: { label: 'This local authority is fenced. Do not trade until the owner resolves the authority state.', route: '/hpos/system-health' },
  local_database_unavailable: { label: 'The local database is unavailable. Local trading cannot be verified.', route: '/hpos/system-health' },
})

/** @typedef {{ready:boolean, blockers:string[], authority_epoch:number, authority_id:string, business_id:string, outlet_id:string, schema_version:string, commit_sequence:number, cloud_export:'integration_disabled', fenced?:boolean}} BarLocalReadiness */

/**
 * Validate the renderer bridge response and derive only actionable labels.
 * The service remains authoritative; unknown blockers are surfaced verbatim
 * as a human-readable key and never treated as a successful readiness result.
 * @param {unknown} value
 * @returns {{readiness:BarLocalReadiness, blockers:{code:string,label:string,route:string}[]}}
 */
export function parseBarLocalSetupReadiness(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The local Bar service returned an invalid readiness response.')
  const row = /** @type {Record<string, unknown>} */ (value)
  const blockers = row.blockers
  if (typeof row.ready !== 'boolean' || !Array.isArray(blockers) || blockers.some((blocker) => typeof blocker !== 'string' || blocker.length === 0)) {
    throw new Error('The local Bar service returned incomplete readiness evidence.')
  }
  if (row.ready !== (blockers.length === 0) || row.cloud_export !== 'integration_disabled'
      || !Number.isSafeInteger(row.authority_epoch) || !Number.isSafeInteger(row.commit_sequence)
      || typeof row.authority_id !== 'string' || typeof row.business_id !== 'string' || typeof row.outlet_id !== 'string'
      || typeof row.schema_version !== 'string') {
    throw new Error('The local Bar service returned inconsistent or incomplete readiness evidence.')
  }
  const readiness = /** @type {BarLocalReadiness} */ ({ ...row, blockers })
  return {
    readiness,
    blockers: blockers.map((code) => ({
      code,
      label: BLOCKER_GUIDANCE[code]?.label || `The local service reported: ${code.replaceAll('_', ' ')}.`,
      route: BLOCKER_GUIDANCE[code]?.route || '/hpos/system-health',
    })),
  }
}
