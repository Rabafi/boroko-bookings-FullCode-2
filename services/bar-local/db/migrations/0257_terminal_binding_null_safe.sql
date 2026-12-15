-- F05 residual (independent audit 2026-12-14): 0233 required the stored
-- intent fields to be NOT NULL and compared them with `=`, but a payload that
-- OMITS terminal_approval_ref or quote_hash yields NULL on the right side, so
-- the conjunction is NULL, NOT(NULL) never fires, and the sale commits with
-- the approval evidence absent — the exact original failure. Switch both
-- payload comparisons to IS NOT DISTINCT FROM so an omitted header (NULL)
-- never equals a recorded non-null approval reference / quote hash. The
-- stored-field NOT NULL conjuncts from 0233 stay as defence in depth.
DO $migration$
DECLARE
  v_definition text;
  v_count integer;
BEGIN
  -- Counter sale (cmd_sale_commit, post-0233 body)
  v_definition := pg_get_functiondef(
    'bar_local.cmd_sale_commit(text,uuid,jsonb,text,text)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  v_count := (length(v_definition)
    - length(replace(v_definition,
        'v_intent.approval_ref = v_payload->>''terminal_approval_ref''', '')))
    / nullif(length('v_intent.approval_ref = v_payload->>''terminal_approval_ref'''), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F05-null-safe: sale approval_ref anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition,
    'v_intent.approval_ref = v_payload->>''terminal_approval_ref''',
    'v_intent.approval_ref IS NOT DISTINCT FROM v_payload->>''terminal_approval_ref''');
  v_count := (length(v_definition)
    - length(replace(v_definition,
        'v_intent.quote_hash = v_payload->>''quote_hash''', '')))
    / nullif(length('v_intent.quote_hash = v_payload->>''quote_hash'''), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F05-null-safe: sale quote_hash anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition,
    'v_intent.quote_hash = v_payload->>''quote_hash''',
    'v_intent.quote_hash IS NOT DISTINCT FROM v_payload->>''quote_hash''');
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) FROM PUBLIC';
  EXECUTE 'GRANT EXECUTE ON FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) TO bar_local_runtime';

  -- Tab settlement (cmd_tab_settle, post-0233 body)
  v_definition := pg_get_functiondef(
    'bar_local.cmd_tab_settle(text,uuid,jsonb,text,text)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  v_count := (length(v_definition)
    - length(replace(v_definition,
        'v_intent.approval_ref = v_payload->>''terminal_approval_ref''', '')))
    / nullif(length('v_intent.approval_ref = v_payload->>''terminal_approval_ref'''), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F05-null-safe: tab approval_ref anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition,
    'v_intent.approval_ref = v_payload->>''terminal_approval_ref''',
    'v_intent.approval_ref IS NOT DISTINCT FROM v_payload->>''terminal_approval_ref''');
  v_count := (length(v_definition)
    - length(replace(v_definition,
        'v_intent.quote_hash = v_payload->>''quote_hash''', '')))
    / nullif(length('v_intent.quote_hash = v_payload->>''quote_hash'''), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F05-null-safe: tab quote_hash anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition,
    'v_intent.quote_hash = v_payload->>''quote_hash''',
    'v_intent.quote_hash IS NOT DISTINCT FROM v_payload->>''quote_hash''');
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) FROM PUBLIC';
  EXECUTE 'GRANT EXECUTE ON FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) TO bar_local_runtime';
END;
$migration$;
