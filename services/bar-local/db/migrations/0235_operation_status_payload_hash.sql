-- F25 (2026-12-13 audit): trading eligibility was checked separately from
-- mutation, so a lost-reply retry after trial expiry/grant replacement was
-- refused LICENSE_REQUIRED before SQL claim_operation could return the
-- original receipt. The service now resolves an exact replay (same command,
-- same payload hash) from service_operation_status before the licence
-- check; expose payload_hash there so the service can verify the replay is
-- bound to the identical payload instead of trusting operation_id alone.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  v_definition := pg_get_functiondef(
    'bar_local.service_operation_status_before_decimal_transport(text,uuid,uuid)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  v_old := $old$    'outcome', v_operation.outcome,$old$;
  v_new := $new$    'outcome', v_operation.outcome,
    'payload_hash', v_operation.payload_hash,$new$;
  IF (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0) <> 1 THEN
    RAISE EXCEPTION 'F25: operation status outcome anchor changed';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.service_operation_status_before_decimal_transport(text,uuid,uuid) FROM PUBLIC, bar_local_runtime';
END;
$migration$;
