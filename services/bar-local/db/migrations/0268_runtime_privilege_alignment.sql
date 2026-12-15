-- Runtime privilege alignment (proven by the physical-recovery drill's
-- verifyRestoredDatabase catalog checks, which the 900s drill hang had
-- never allowed to run):
--   1. cloud_sync_mark_uploading(uuid) is a dead pre-0221 overload: the
--      allowlist check joins by function NAME, so the unexecutable 1-arg
--      overload counts as a violation even though the live (uuid,text)
--      overload is correctly granted. No caller uses the 1-arg form
--      (service calls the 2-arg receiver-bound claim). Drop it.
--   2. sha256_hex must NOT be executable by the runtime role (internal
--      helper; the live-denial probe in backup.ts asserts this). It was
--      created with default PUBLIC execute and never revoked. All real
--      callers run as owner (SECURITY DEFINER bodies / admin connections),
--      which are unaffected by revoking PUBLIC/runtime.
REVOKE ALL ON FUNCTION bar_local.sha256_hex(text) FROM PUBLIC, bar_local_runtime;
DROP FUNCTION IF EXISTS bar_local.cloud_sync_mark_uploading(uuid);

-- Legitimate runtime entry points that were granted EXECUTE deliberately
-- (0179 query_cashier_promotions, 0175 close_of_night_report, capabilities
-- service_migration_info via the runtime pool in app.ts) but never added
-- to the allowlist, so the catalog check counted them as helper leaks.
INSERT INTO bar_local.runtime_function_allowlist (function_name) VALUES
  ('service_migration_info'),
  ('query_cashier_promotions'),
  ('close_of_night_report'),
  ('service_staff_pin_verifiers'),
  ('slow_movers_report'),
  ('stock_lot_balances_report')
ON CONFLICT DO NOTHING;

-- Internal helpers still executable by the runtime role through historic
-- PUBLIC defaults: revoke. Every real caller is a SECURITY DEFINER body
-- (executes as owner) or an admin/owner connection; no runtime-pool direct
-- caller exists for these names (verified in service sources). The
-- runtime_helper_function_denied catalog check requires exactly this.
DO $revoke$
DECLARE
  v_proc record;
BEGIN
  FOR v_proc IN
    SELECT p.oid::regprocedure AS sig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'bar_local'
       AND p.proname IN (
         'assert_capability', 'assert_feature', 'audit_row', 'canonical_jsonb_text',
         'consume_drawer_approval', 'current_business_date', 'current_session',
         'dining_table_occupied', 'drawer_expected_cash', 'raise_business',
         'record_refusal',
         'service_cloud_recovery_cutoff_ack', 'service_cloud_recovery_cutoff_ack_direct',
         'service_cloud_recovery_cutoff_count', 'service_cloud_recovery_cutoff_enqueue_desktop_quit',
         'service_cloud_recovery_cutoff_enqueue_shutdown', 'service_cloud_recovery_cutoff_mark',
         'service_cloud_recovery_cutoff_next', 'service_cloud_recovery_cutoff_read',
         'service_cloud_recovery_schedule_cas', 'service_cloud_recovery_schedule_read'
       )
  LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || v_proc.sig::text || ' FROM PUBLIC, bar_local_runtime';
  END LOOP;
END;
$revoke$;
