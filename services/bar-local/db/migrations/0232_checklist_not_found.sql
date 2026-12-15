-- F35 (2026-12-13 audit): control.checklist.get with a missing/foreign id
-- returned data:null, which result validation rejected as a generic
-- INTERNAL_ERROR. The registry now requires checklist_id; the SQL branch
-- raises a scoped not-found instead (cross-outlet ids are indistinguishable
-- from missing ones, by design).
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
  v_count integer;
  v_target regprocedure;
BEGIN
  v_old := $old$    v_checklist_id := (v_filters->>'checklist_id')::uuid;
    SELECT bar_local.control_checklist_json(c.id) INTO v_data
      FROM bar_local.control_checklists c
     WHERE c.id = v_checklist_id AND c.business_id = v_ctx.business_id AND c.outlet_id = v_ctx.outlet_id;$old$;
  v_new := $new$    v_checklist_id := (v_filters->>'checklist_id')::uuid;
    SELECT bar_local.control_checklist_json(c.id) INTO v_data
      FROM bar_local.control_checklists c
     WHERE c.id = v_checklist_id AND c.business_id = v_ctx.business_id AND c.outlet_id = v_ctx.outlet_id;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('CHECKLIST_NOT_FOUND', 'The checklist could not be found in this outlet.');
    END IF;$new$;
  SELECT p.oid::regprocedure INTO v_target
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'bar_local' AND p.proname LIKE 'query_dispatch%'
     AND strpos(replace(pg_get_functiondef(p.oid), chr(13), ''), v_old) > 0;
  IF v_target IS NULL THEN
    RAISE EXCEPTION 'F35: checklist.get branch not found in any dispatch function';
  END IF;
  v_definition := pg_get_functiondef(v_target);
  v_definition := replace(v_definition, chr(13), '');
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F35: checklist.get anchor count % in %', v_count, v_target;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
END;
$migration$;
