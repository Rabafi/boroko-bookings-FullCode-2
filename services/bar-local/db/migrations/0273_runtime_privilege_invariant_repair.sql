-- Restore the runtime privilege invariants proven by the physical drill:
-- bar_local_runtime must hold NO direct table/sequence privileges and may
-- EXECUTE only allowlisted SECURITY DEFINER functions. Later migrations had
-- eroded both halves (0270 granted direct SELECT/INSERT on support_snapshots;
-- many migrations granted EXECUTE on helper functions outside the allowlist),
-- so every recovered clone failed runtime_table_write_denied and
-- runtime_helper_function_denied. Re-apply the 0031 pattern in full, extend
-- the allowlist with the functions the service runtime genuinely calls
-- directly, and move snapshot storage behind definer functions.

CREATE OR REPLACE FUNCTION bar_local.service_allocate_support_snapshot_revision(p_authority_id uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
  SELECT COALESCE(max(revision), 0) + 1 FROM bar_local.support_snapshots WHERE authority_id = p_authority_id;
$$;
ALTER FUNCTION bar_local.service_allocate_support_snapshot_revision(uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_allocate_support_snapshot_revision(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION bar_local.service_create_support_snapshot(p_payload jsonb, p_payload_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_authority uuid;
  v_business uuid;
  v_revision bigint;
BEGIN
  SELECT authority_id, business_id INTO v_authority, v_business
    FROM bar_local.authority WHERE singleton;
  IF v_authority IS NULL THEN
    PERFORM bar_local.raise_business('BAR_NOT_COMMISSIONED', 'This Bar authority has not been commissioned yet.');
  END IF;
  IF (p_payload->>'authority_id')::uuid IS DISTINCT FROM v_authority
     OR (p_payload->>'business_id')::uuid IS DISTINCT FROM v_business THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Support snapshot scope does not match the commissioned authority.');
  END IF;
  SELECT COALESCE(max(revision), 0) + 1 INTO v_revision
    FROM bar_local.support_snapshots WHERE authority_id = v_authority;
  IF (p_payload->>'revision')::bigint IS DISTINCT FROM v_revision THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Support snapshot revision was not allocated under the producer lock.');
  END IF;
  INSERT INTO bar_local.support_snapshots (authority_id, business_id, revision, generation, payload, payload_hash, complete)
  VALUES (v_authority, v_business, v_revision, (p_payload->>'generation')::bigint, p_payload, p_payload_hash, true);
  RETURN jsonb_build_object('revision', v_revision, 'payload_hash', p_payload_hash);
END;
$$;
ALTER FUNCTION bar_local.service_create_support_snapshot(jsonb, text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_create_support_snapshot(jsonb, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION bar_local.service_latest_support_snapshot()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
  SELECT COALESCE((
    SELECT jsonb_build_object('revision', revision, 'payload_hash', payload_hash, 'payload', payload, 'created_at', created_at)
      FROM bar_local.support_snapshots ORDER BY revision DESC LIMIT 1
  ), 'null'::jsonb);
$$;
ALTER FUNCTION bar_local.service_latest_support_snapshot() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_latest_support_snapshot() FROM PUBLIC;

INSERT INTO bar_local.runtime_function_allowlist (function_name) VALUES
  ('cloud_sync_acknowledge'),
  ('cloud_sync_config_set'),
  ('cloud_sync_mark_failure'),
  ('cloud_sync_mark_signed'),
  ('service_allocate_support_snapshot_revision'),
  ('service_cloud_recovery_cutoff_ack'),
  ('service_cloud_recovery_cutoff_ack_direct'),
  ('service_cloud_recovery_cutoff_count'),
  ('service_cloud_recovery_cutoff_enqueue_desktop_quit'),
  ('service_cloud_recovery_cutoff_enqueue_shutdown'),
  ('service_cloud_recovery_cutoff_mark'),
  ('service_cloud_recovery_cutoff_next'),
  ('service_cloud_recovery_cutoff_read'),
  ('service_cloud_recovery_schedule_cas'),
  ('service_cloud_recovery_schedule_read'),
  ('service_create_support_snapshot'),
  ('service_latest_support_snapshot'),
  ('service_support_snapshot_evidence')
ON CONFLICT (function_name) DO NOTHING;

DO $runtime_allowlist_repair$
DECLARE
  v_fn regprocedure;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bar_local_runtime') THEN
    RAISE EXCEPTION 'The bar_local_runtime role must exist before the runtime allowlist repair runs.';
  END IF;

  FOR v_fn IN
    SELECT p.oid::regprocedure
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'bar_local'
       AND p.proname IN (SELECT function_name FROM bar_local.runtime_function_allowlist)
  LOOP
    EXECUTE format('ALTER FUNCTION %s SECURITY DEFINER', v_fn);
    EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, bar_local', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM bar_local_runtime', v_fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO bar_local_runtime', v_fn);
  END LOOP;

  FOR v_fn IN
    SELECT p.oid::regprocedure
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'bar_local'
       AND p.proname NOT IN (SELECT function_name FROM bar_local.runtime_function_allowlist)
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM bar_local_runtime', v_fn);
  END LOOP;

  EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA bar_local FROM bar_local_runtime';
  EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA bar_local FROM bar_local_runtime';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA bar_local REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA bar_local REVOKE ALL ON TABLES FROM PUBLIC';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA bar_local REVOKE ALL ON SEQUENCES FROM PUBLIC';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA bar_local REVOKE EXECUTE ON FUNCTIONS FROM bar_local_runtime';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA bar_local REVOKE ALL ON TABLES FROM bar_local_runtime';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA bar_local REVOKE ALL ON SEQUENCES FROM bar_local_runtime';
END;
$runtime_allowlist_repair$;
