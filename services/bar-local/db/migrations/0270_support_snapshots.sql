-- CC08: local Bar support-snapshot producer store + evidence read.
-- Snapshots are generated on this Bar (complete, versioned, canonical-
-- hashed) and retained locally; submission to the hosted revision store
-- (20261215128000) happens through the existing signed sync path when
-- deployed. Generation is revision-allocated under an advisory lock so
-- concurrent producers can never mint the same revision.

CREATE TABLE IF NOT EXISTS bar_local.support_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  authority_id uuid NOT NULL,
  business_id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision >= 1),
  generation bigint,
  payload jsonb NOT NULL,
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  complete boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (authority_id, revision)
);
REVOKE ALL ON TABLE bar_local.support_snapshots FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE bar_local.support_snapshots TO bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.service_support_snapshot_evidence()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
  SELECT jsonb_build_object(
    'authority_id', a.authority_id,
    'business_id', a.business_id,
    'generation', a.authority_epoch,
    'catalogue_version', a.catalogue_version,
    'licence', COALESCE(
      (SELECT jsonb_build_object(
         'signed_grant_version', ei.version,
         'installed_at', ei.installed_at,
         'expires_at', ei.expires_at,
         'feature_count', cardinality(ei.features),
         'assignment_state', CASE WHEN a.entitlement_version > 0 THEN 'assigned' ELSE 'unassigned' END,
         'installation_ack', true
       )
       FROM bar_local.entitlement_installations ei
       WHERE ei.business_id = a.business_id
       ORDER BY ei.version DESC
       LIMIT 1),
      jsonb_build_object(
        'signed_grant_version', a.entitlement_version,
        'assignment_state', CASE WHEN a.entitlement_version > 0 THEN 'assigned' ELSE 'unassigned' END,
        'installation_ack', false
      )),
    'reporting', COALESCE(
      (SELECT jsonb_build_object(
         'last_verified_sequence', max(eb.to_sequence),
         'last_verified_at', max(eb.acknowledged_at)
       )
       FROM bar_local.export_batches eb
       WHERE eb.acknowledged_at IS NOT NULL),
      jsonb_build_object('last_verified_sequence', null, 'last_verified_at', null)),
    'pending_operations', (
      SELECT count(*)::integer FROM bar_local.operations o WHERE o.status = 'executing')
  )
  FROM bar_local.authority a
  WHERE a.singleton;
$$;
REVOKE ALL ON FUNCTION bar_local.service_support_snapshot_evidence() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_support_snapshot_evidence() TO bar_local_runtime;
