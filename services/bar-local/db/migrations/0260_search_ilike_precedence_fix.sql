-- F21 residual (proven by db-purchasing/db-loyalty regressions, 2026-12-14):
-- 0229 parenthesised the concatenated pattern as ('%' || v_filters->>'search'
-- || '%'), but in PostgreSQL || binds TIGHTER than ->>, so this parses as
-- (('%' || v_filters)->>'search' || '%') — casting '%' to jsonb and throwing
-- 22P02 "invalid input syntax for type json" on suppliers.list /
-- customers.list even with empty filters. Parenthesise the extraction
-- itself: ('%' || (v_filters->>'search') || '%'). Same loop shape as 0229
-- across every query_dispatch% copy. Read-only queries: no payload/hash
-- impact, ordering and pagination unchanged.
DO $migration$
DECLARE
  v_proc record;
  v_definition text;
  v_patched integer := 0;
  v_replaced integer := 0;
BEGIN
  FOR v_proc IN
    SELECT p.oid::regprocedure AS signature
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'bar_local' AND p.proname LIKE 'query_dispatch%'
  LOOP
    v_definition := pg_get_functiondef(v_proc.signature);
    IF strpos(v_definition, $old$('%' || v_filters->>'search' || '%')$old$) = 0
       AND strpos(v_definition, $old$('%' || f->>'search' || '%')$old$) = 0 THEN
      CONTINUE;
    END IF;
    v_definition := replace(v_definition,
      $old$('%' || v_filters->>'search' || '%')$old$,
      $new$('%' || (v_filters->>'search') || '%')$new$);
    v_definition := replace(v_definition,
      $old$('%' || f->>'search' || '%')$old$,
      $new$('%' || (f->>'search') || '%')$new$);
    v_replaced := v_replaced + 1;
    EXECUTE v_definition;
    v_patched := v_patched + 1;
  END LOOP;
  IF v_patched = 0 THEN
    RAISE EXCEPTION 'F21 precedence fix: no query_dispatch copy contained the mis-parenthesised predicates';
  END IF;
END;
$migration$;
