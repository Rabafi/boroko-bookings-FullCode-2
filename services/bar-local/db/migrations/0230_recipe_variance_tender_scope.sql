-- F23 (2026-12-13 audit): reports.recipe_variance fails with an internal
-- error. The comp-evidence branch patched in by 0185 counts tenders with
-- tender.business_id / tender.outlet_id predicates, but sale_tenders has no
-- such columns (0001_schema.sql:282 — tenders link only via sale_id), so the
-- branch blows up at runtime (42703). Tenancy is already enforced through
-- the parent sale (s.business_id / s.outlet_id in the outer query), so the
-- tender count only needs the sale_id link.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
  v_count integer;
  v_target regprocedure;
BEGIN
  v_old := $old$           OR (SELECT count(*) FROM bar_local.sale_tenders tender
                WHERE tender.sale_id=s.id AND tender.business_id=s.business_id
                  AND tender.outlet_id=s.outlet_id)<>0$old$;
  v_new := $new$           OR (SELECT count(*) FROM bar_local.sale_tenders tender
                WHERE tender.sale_id=s.id)<>0$new$;
  SELECT p.oid::regprocedure INTO v_target
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'bar_local' AND p.proname LIKE 'query_dispatch%'
     AND strpos(replace(pg_get_functiondef(p.oid), chr(13), ''), v_old) > 0;
  IF v_target IS NULL THEN
    RAISE EXCEPTION 'F23: recipe variance tender predicate not found in any dispatch function';
  END IF;
  v_definition := pg_get_functiondef(v_target);
  v_definition := replace(v_definition, chr(13), '');
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F23: recipe variance tender predicate count % in %', v_count, v_target;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
END;
$migration$;
