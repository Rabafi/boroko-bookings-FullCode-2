-- F01/F11 (2026-12-13 audit): one sale, one GL identity.
--
-- The automatic source posting (post_sale_source_journal, source_type
-- 'sale') and the explicit POS posting (cmd_accounting_pos_order_post,
-- source_type 'pos.sale') deduplicated only against their own tables, so one
-- P25 receipt produced P50 of cash and revenue and period preparation still
-- reported ready. Both writers now share one identity per
-- (business, economic event, sale): the explicit path takes the same
-- advisory lock as the automatic path and adopts the existing journal
-- (returning it as a replay) instead of posting a second one; the automatic
-- path adopts an existing explicit journal symmetrically. Creating a NEW
-- explicit journal consumes the independent accounting.approve approval the
-- registry declares (adoption needs none — nothing new is posted).
-- Period-close assessment gains a duplicate_sale_gl_postings blocker so
-- overlaps posted before this migration block preparation and close until a
-- manager reconciles them with a correcting journal. Existing journals are
-- never deleted or restated.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
  v_count integer;
BEGIN
  ------------------------------------------------------------------------
  -- 1. Automatic writer adopts an explicit pos.sale journal.
  ------------------------------------------------------------------------
  v_definition := pg_get_functiondef(
    'bar_local.post_sale_source_journal(bar_local.session_context,uuid,text,uuid)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  v_old := $old$  IF v_existing IS NOT NULL THEN
    RETURN v_existing;
  END IF;$old$;
  v_new := $new$  IF v_existing IS NOT NULL THEN
    RETURN v_existing;
  END IF;

  -- F01: an explicit POS posting may already have journalled this sale
  -- under source_type 'pos.sale' (e.g. accounting was off at sale time and
  -- enabled later). Adopt that journal instead of posting a second one.
  IF p_source_type = 'sale' THEN
    SELECT id INTO v_existing FROM bar_local.journal_entries
     WHERE source_type = 'pos.sale' AND source_id = p_sale_id AND business_id = p_session.business_id;
    IF v_existing IS NOT NULL THEN
      INSERT INTO bar_local.source_gl_postings
        (source_type, source_id, business_id, outlet_id, journal_entry_id, operation_id, business_date)
      VALUES ('sale', p_sale_id, v_sale.business_id, v_sale.outlet_id, v_existing, p_operation_id, v_sale.business_date)
      ON CONFLICT DO NOTHING;
      RETURN v_existing;
    END IF;
  END IF;$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F01: post_sale_source_journal dedupe block changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.post_sale_source_journal(bar_local.session_context,uuid,text,uuid) FROM PUBLIC, bar_local_runtime';

  ------------------------------------------------------------------------
  -- 2. Explicit writer: same advisory lock, adopt existing, approval on
  --    genuinely new journals only.
  ------------------------------------------------------------------------
  v_definition := pg_get_functiondef(
    'bar_local.cmd_accounting_pos_order_post_before_comp_cost(text,uuid,jsonb,text,text)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');

  v_old := $old$    SELECT * INTO v_sale FROM bar_local.sales$old$;
  v_new := $new$    PERFORM pg_advisory_xact_lock(hashtextextended('sale:' || v_sale_id::text, 0));
    SELECT * INTO v_sale FROM bar_local.sales$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F01: explicit writer sale lock anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $old$    SELECT * INTO v_prior FROM bar_local.pos_order_postings WHERE sale_id = v_sale_id;
    IF FOUND THEN
      PERFORM bar_local.raise_business('POS_ORDER_ALREADY_POSTED',
        'This sale already has a posted journal. Its original receipt is authoritative; retry the original operation.');
    END IF;$old$;
  v_new := $new$    SELECT * INTO v_prior FROM bar_local.pos_order_postings WHERE sale_id = v_sale_id;
    IF FOUND THEN
      -- F01: the sale already has its one journal. Adopt it (replay-shaped
      -- result) instead of refusing or posting a duplicate.
      v_result := jsonb_build_object('sale_id', v_sale_id, 'journal_entry_id', v_prior.journal_entry_id, 'replayed', true);
      v_result := bar_local.finish_committed(v_operation_id, v_seq.commit_sequence, v_result, v_result,
        jsonb_build_array(jsonb_build_object('event_type', 'accounting.pos_order.post', 'payload', v_result || jsonb_build_object('source_type', 'pos.sale'))),
        v_sale.business_date);
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', v_result, 'result', v_result);
    END IF;
    SELECT journal_entry_id INTO v_entry FROM bar_local.source_gl_postings
     WHERE source_type = 'sale' AND source_id = v_sale_id;
    IF v_entry IS NULL THEN
      SELECT id INTO v_entry FROM bar_local.journal_entries
       WHERE source_type = 'pos.sale' AND source_id = v_sale_id AND business_id = v_ctx.business_id;
    END IF;
    IF v_entry IS NOT NULL THEN
      INSERT INTO bar_local.pos_order_postings(sale_id, business_id, outlet_id, journal_entry_id, operation_id, payload_hash)
      VALUES(v_sale_id, v_ctx.business_id, v_ctx.outlet_id, v_entry, v_operation_id, p_payload_hash)
      ON CONFLICT (sale_id) DO NOTHING;
      v_result := jsonb_build_object('sale_id', v_sale_id, 'journal_entry_id', v_entry, 'replayed', true);
      v_result := bar_local.finish_committed(v_operation_id, v_seq.commit_sequence, v_result, v_result,
        jsonb_build_array(jsonb_build_object('event_type', 'accounting.pos_order.post', 'payload', v_result || jsonb_build_object('source_type', 'pos.sale'))),
        v_sale.business_date);
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', v_result, 'result', v_result);
    END IF;$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F01: explicit writer prior-postings block changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $old$    INSERT INTO bar_local.journal_entries(business_id, entry_date, period, memo, source_type, source_id, operation_id)$old$;
  v_new := $new$    -- Creating a new journal consumes the independent approval
    -- the registry declares (F11). Adoption above posts nothing new.
    PERFORM bar_local.consume_approval((v_payload->>'approval_id')::uuid, p_approval_hash,
      'accounting.approve', v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id);
    INSERT INTO bar_local.journal_entries(business_id, entry_date, period, memo, source_type, source_id, operation_id)$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F01: explicit writer journal insert anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.cmd_accounting_pos_order_post_before_comp_cost(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime';

  ------------------------------------------------------------------------
  -- 3. Period close: duplicate sale journals block prepare and close.
  ------------------------------------------------------------------------
  v_definition := pg_get_functiondef(
    'bar_local.period_close_assessment(uuid,uuid,text)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');

  v_old := $old$  v_entry_evidence_hash text;$old$;
  v_new := $new$  v_entry_evidence_hash text;
  v_duplicate_sales integer;$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F01: period_close_assessment declare anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $old$  IF v_unbalanced > 0 THEN v_blockers := array_append(v_blockers, 'unbalanced_journal_entries'); END IF;$old$;
  v_new := $new$  SELECT count(*) INTO v_duplicate_sales FROM (
    SELECT e.source_id
      FROM bar_local.journal_entries e
     WHERE e.business_id = p_business_id AND e.period = p_period
       AND e.source_type IN ('sale', 'pos.sale') AND e.source_id IS NOT NULL
     GROUP BY e.source_id
    HAVING count(*) > 1
  ) dup;
  IF v_unbalanced > 0 THEN v_blockers := array_append(v_blockers, 'unbalanced_journal_entries'); END IF;
  IF v_duplicate_sales > 0 THEN v_blockers := array_append(v_blockers, 'duplicate_sale_gl_postings'); END IF;$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F01: period_close_assessment blocker anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $old$    jsonb_build_object('key', 'journals_balanced', 'ok', v_unbalanced = 0, 'count', v_unbalanced),$old$;
  v_new := $new$    jsonb_build_object('key', 'journals_balanced', 'ok', v_unbalanced = 0, 'count', v_unbalanced),
    jsonb_build_object('key', 'no_duplicate_sale_gl_postings', 'ok', v_duplicate_sales = 0, 'count', v_duplicate_sales),$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F01: period_close_assessment checks anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $old$    'journal_entries', v_journals, 'unbalanced_entries', v_unbalanced,$old$;
  v_new := $new$    'journal_entries', v_journals, 'unbalanced_entries', v_unbalanced, 'duplicate_sale_gl_postings', v_duplicate_sales,$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F01: period_close_assessment return anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
END;
$migration$;
