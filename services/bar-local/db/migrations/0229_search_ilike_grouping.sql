-- F21 (2026-12-13 audit): suppliers.list and customers.list error even with
-- empty filters. The search predicates were written as
--   name ILIKE '%' || search || '%'
-- and PostgreSQL parses ILIKE '%' first, then tries to apply || to the JSON
-- hunk, failing with "invalid input syntax for json" even when search is
-- absent. Parenthesise the concatenated pattern in every dispatch-chain
-- copy of both branches (suppliers from 0012, customers from 0128; the
-- earlier 0084 repair of customers was superseded by 0128). Read-only
-- queries: no payload/hash impact, ordering and pagination unchanged.
DO $migration$
DECLARE
  v_proc record;
  v_definition text;
  v_patched integer := 0;
BEGIN
  FOR v_proc IN
    SELECT p.oid::regprocedure AS signature
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'bar_local' AND p.proname LIKE 'query_dispatch%'
  LOOP
    v_definition := pg_get_functiondef(v_proc.signature);
    IF strpos(v_definition, $old$s.name ILIKE '%' || v_filters->>'search' || '%'$old$) = 0
       AND strpos(v_definition, $old$cst.name ILIKE '%' || f->>'search' || '%'$old$) = 0 THEN
      CONTINUE;
    END IF;
    v_definition := replace(v_definition,
      $old$s.name ILIKE '%' || v_filters->>'search' || '%'$old$,
      $new$s.name ILIKE ('%' || v_filters->>'search' || '%')$new$);
    v_definition := replace(v_definition,
      $old$COALESCE(s.contact_name, '') ILIKE '%' || v_filters->>'search' || '%'$old$,
      $new$COALESCE(s.contact_name, '') ILIKE ('%' || v_filters->>'search' || '%')$new$);
    v_definition := replace(v_definition,
      $old$cst.name ILIKE '%' || f->>'search' || '%'$old$,
      $new$cst.name ILIKE ('%' || f->>'search' || '%')$new$);
    v_definition := replace(v_definition,
      $old$COALESCE(cst.phone, '') ILIKE '%' || f->>'search' || '%'$old$,
      $new$COALESCE(cst.phone, '') ILIKE ('%' || f->>'search' || '%')$new$);
    v_definition := replace(v_definition,
      $old$COALESCE(cst.email, '') ILIKE '%' || f->>'search' || '%'$old$,
      $new$COALESCE(cst.email, '') ILIKE ('%' || f->>'search' || '%')$new$);
    EXECUTE v_definition;
    v_patched := v_patched + 1;
  END LOOP;
  IF v_patched = 0 THEN
    RAISE EXCEPTION 'F21: no query_dispatch copy contained the broken search predicates';
  END IF;
END;
$migration$;
