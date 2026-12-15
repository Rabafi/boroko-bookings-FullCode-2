-- Claim-refusal fall-through (found during 0258 evidence work, 2026-12-14):
-- the claim chain (0241/0242) records quote/discount refusals by returning
-- (replayed=false, operation_status='refused', error=record_refusal(...))
-- instead of raising, so the claimed operation row survives. But
-- cmd_sale_commit / cmd_tab_settle only branch on v_claim.replayed: a
-- non-replayed 'refused' claim fell through into execution. For
-- SALE_QUOTE_STALE the sale body has no quote-freshness revalidation, so a
-- stale-quote sale could commit and overwrite the recorded refusal.
-- Guard both bodies: a fresh refused claim returns the recorded refusal
-- envelope immediately, exactly like the replayed-refused path.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
  v_count integer;
BEGIN
  v_old := $old$  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;$old$;
  v_new := $new$  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  IF v_claim.operation_status = 'refused' THEN
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_claim.error);
  END IF;$new$;

  -- Counter sale (cmd_sale_commit, 0222 body as patched by 0233/0257)
  v_definition := pg_get_functiondef(
    'bar_local.cmd_sale_commit(text,uuid,jsonb,text,text)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'claim-refused guard: sale claim anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) FROM PUBLIC';
  EXECUTE 'GRANT EXECUTE ON FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) TO bar_local_runtime';

  -- Tab settlement (cmd_tab_settle, 0222 body as patched by 0233/0257)
  v_definition := pg_get_functiondef(
    'bar_local.cmd_tab_settle(text,uuid,jsonb,text,text)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'claim-refused guard: tab claim anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) FROM PUBLIC';
  EXECUTE 'GRANT EXECUTE ON FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) TO bar_local_runtime';
END;
$migration$;
