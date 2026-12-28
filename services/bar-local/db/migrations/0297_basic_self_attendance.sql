-- Ordinary POS operators may record and read their own attendance without
-- enabling the workforce add-on. Delegated attendance and repair remain
-- protected by staff.manage and their existing feature checks.
-- Preserve the existing functions' session, scope, PIN approval, audit and
-- idempotency checks. Fail migration if the expected definitions have drifted.
DO $migration$
DECLARE
  v_query oid;
  v_target oid;
  v_definition text;
  v_assertion constant text := 'PERFORM bar_local.assert_feature(''bar_accounting_workforce'');';
  v_count integer;
BEGIN
  SELECT p.oid INTO STRICT v_query
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='bar_local' AND p.prokind='f' AND p.proname LIKE 'query_dispatch%'
     AND strpos(p.prosrc, 'IF p_query<>''workforce.attendance.self'' THEN') > 0;

  FOREACH v_target IN ARRAY ARRAY[
    'bar_local.cmd_workforce_attendance_self_clock_in(text,uuid,jsonb,text,text)'::regprocedure::oid,
    'bar_local.cmd_workforce_attendance_self_clock_out(text,uuid,jsonb,text,text)'::regprocedure::oid,
    v_query
  ] LOOP
    v_definition := pg_get_functiondef(v_target);
    v_count := (length(v_definition)-length(replace(v_definition,v_assertion,''))) / length(v_assertion);
    IF v_count <> 1 OR strpos(v_definition, '''pos.view''') = 0
       OR strpos(v_definition, 'v_ctx.staff_id') = 0 THEN
      RAISE EXCEPTION '0297 unexpected self attendance definition for %', v_target::regprocedure;
    END IF;
    EXECUTE replace(v_definition,v_assertion,'');
  END LOOP;
END;
$migration$;
