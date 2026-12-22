export function assertUpgradeDrill(current, verified, drill) {
  if (!drill?.ok || drill.status !== 'verified' || !drill.verification?.ok || drill.checks?.failed !== 0
    || !Number.isSafeInteger(drill.checks?.total) || drill.checks.total < 1 || drill.checks.passed !== drill.checks.total
    || drill.package?.sha256 !== verified.sha256 || drill.package?.source_database !== current.database
    || drill.cleanup?.cluster_stopped !== true || drill.cleanup?.data_removed !== true
    || drill.verification.authority?.authority_id !== current.authority_id
    || String(drill.verification.authority?.authority_epoch) !== current.authority_epoch
    || drill.verification.authority?.business_id !== current.business_id) {
    throw new Error('The exact checkpoint did not pass an isolated restore of this authority.')
  }
}

export function assertUpgradeProofIdentity(proof, current, now = Date.now()) {
  const age = now - Date.parse(proof?.completed_at)
  if (!proof || JSON.stringify(proof.identity) !== JSON.stringify(current) || !Number.isFinite(age) || age < 0 || age > 30 * 60 * 1000) {
    throw new Error('The upgrade checkpoint or authority changed. Prepare a fresh verified checkpoint.')
  }
}
