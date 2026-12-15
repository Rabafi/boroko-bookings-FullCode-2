-- F05 (2026-12-13 audit): terminal approval and stored tender reference can
-- disagree. The 0222 binding check used three-valued logic: an omitted
-- terminal_approval_ref header made the comparison NULL, NOT(NULL) did not
-- fire, and the sale committed with the approval header absent; a correct
-- header with a different tender reference stored the wrong reference
-- (apply_tenders trusts the client field). Now, for intents recorded with a
-- binding (binding_kind NOT NULL), complete evidence is required with
-- null-safe equality on approval_ref, currency, binding kind, tab and
-- quote hash, and every card tender's reference must equal the recorded
-- approval reference — all checked before the intent is consumed, so a
-- refusal never burns the approval. Pre-binding intents (binding_kind NULL)
-- keep the legacy amount/scope/consumed checks only.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
  v_count integer;
BEGIN
  ------------------------------------------------------------------------
  -- Counter sale (cmd_sale_commit, 0222 body)
  ------------------------------------------------------------------------
  v_definition := pg_get_functiondef(
    'bar_local.cmd_sale_commit(text,uuid,jsonb,text,text)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  v_old := $old$      IF v_intent.binding_kind IS NOT NULL AND NOT (
           v_intent.approval_ref = v_payload->>'terminal_approval_ref'
           AND v_intent.currency = upper(COALESCE(v_payload->>'terminal_currency', ''))
           AND v_intent.binding_kind = CASE WHEN v_tab_id IS NOT NULL THEN 'tab' ELSE 'sale' END
           AND (v_intent.tab_id IS NULL OR v_intent.tab_id = v_tab_id)
           AND (v_intent.quote_hash IS NULL OR v_intent.quote_hash = v_payload->>'quote_hash')
         ) THEN$old$;
  v_new := $new$      IF v_intent.binding_kind IS NOT NULL AND NOT (
           v_intent.approval_ref IS NOT NULL
           AND v_intent.approval_ref = v_payload->>'terminal_approval_ref'
           AND v_intent.currency IS NOT NULL
           AND v_intent.currency = upper(COALESCE(v_payload->>'terminal_currency', ''))
           AND v_intent.binding_kind = CASE WHEN v_tab_id IS NOT NULL THEN 'tab' ELSE 'sale' END
           AND v_intent.tab_id IS NOT DISTINCT FROM v_tab_id
           AND v_intent.quote_hash IS NOT NULL
           AND v_intent.quote_hash = v_payload->>'quote_hash'
         ) THEN$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F05: sale binding check anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $old$      UPDATE bar_local.terminal_intents$old$;
  v_new := $new$      IF v_intent.binding_kind IS NOT NULL AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(v_payload->'tenders', '[]'::jsonb)) tender_row
         WHERE tender_row->>'method' = 'card'
           AND tender_row->>'reference' IS DISTINCT FROM v_intent.approval_ref
      ) THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This card tender does not match a recorded terminal approval for this operator, device and amount. Do not charge again — check the existing approval receipt or reconcile with a manager.');
      END IF;
      UPDATE bar_local.terminal_intents$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F05: sale consume anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) FROM PUBLIC';
  EXECUTE 'GRANT EXECUTE ON FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) TO bar_local_runtime';

  ------------------------------------------------------------------------
  -- Tab settlement (cmd_tab_settle, 0222 body)
  ------------------------------------------------------------------------
  v_definition := pg_get_functiondef(
    'bar_local.cmd_tab_settle(text,uuid,jsonb,text,text)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  v_old := $old$      IF v_intent.binding_kind IS NOT NULL AND NOT (
           v_intent.approval_ref = v_payload->>'terminal_approval_ref'
           AND v_intent.currency = upper(COALESCE(v_payload->>'terminal_currency', ''))
           AND v_intent.binding_kind = 'tab'
           AND v_intent.tab_id = v_tab.id
           AND (v_intent.quote_hash IS NULL OR v_intent.quote_hash = v_payload->>'quote_hash')
         ) THEN$old$;
  v_new := $new$      IF v_intent.binding_kind IS NOT NULL AND NOT (
           v_intent.approval_ref IS NOT NULL
           AND v_intent.approval_ref = v_payload->>'terminal_approval_ref'
           AND v_intent.currency IS NOT NULL
           AND v_intent.currency = upper(COALESCE(v_payload->>'terminal_currency', ''))
           AND v_intent.binding_kind = 'tab'
           AND v_intent.tab_id IS NOT DISTINCT FROM v_tab.id
           AND v_intent.quote_hash IS NOT NULL
           AND v_intent.quote_hash = v_payload->>'quote_hash'
         ) THEN$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F05: tab binding check anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $old$      UPDATE bar_local.terminal_intents$old$;
  v_new := $new$      IF v_intent.binding_kind IS NOT NULL AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(v_payload->'tenders', '[]'::jsonb)) tender_row
         WHERE tender_row->>'method' = 'card'
           AND tender_row->>'reference' IS DISTINCT FROM v_intent.approval_ref
      ) THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This card tender does not match a recorded terminal approval for this operator, device and amount. Do not charge again — check the existing approval receipt or reconcile with a manager.');
      END IF;
      UPDATE bar_local.terminal_intents$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F05: tab consume anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) FROM PUBLIC';
  EXECUTE 'GRANT EXECUTE ON FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) TO bar_local_runtime';
END;
$migration$;
