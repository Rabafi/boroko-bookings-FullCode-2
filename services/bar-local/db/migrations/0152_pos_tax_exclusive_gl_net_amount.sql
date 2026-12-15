-- Correct the original Accounting Pro POS journal for the supported
-- tax-exclusive sale contract. Sale line_subtotal is the pre-tax price; tax is
-- stored separately in line_tax. Do not subtract that tax from revenue again.
-- Tax-inclusive sales remain fenced until their pricing, receipt, return and
-- reporting snapshots are designed as one contract.

CREATE OR REPLACE FUNCTION bar_local.cmd_accounting_pos_order_post(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_sale_id uuid := (v_payload->>'sale_id')::uuid;
  v_sale bar_local.sales%ROWTYPE;
  v_prior bar_local.pos_order_postings%ROWTYPE;
  v_tender record;
  v_line record;
  v_account text;
  v_period text;
  v_entry uuid;
  v_operation_id uuid := (p_envelope->>'operation_id')::uuid;
  v_debits numeric(14,2) := 0;
  v_credits numeric(14,2) := 0;
  v_net numeric(14,2) := 0;
  v_tax numeric(14,2) := 0;
  v_tips numeric(14,2) := 0;
  v_result jsonb;
  v_evidence jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'accounting.manage');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true,
        'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF v_sale_id IS NULL THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A POS sale identifier is required.');
    END IF;
    SELECT * INTO v_sale FROM bar_local.sales
     WHERE id = v_sale_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('POS_ORDER_NOT_FOUND', 'The POS sale was not found in this outlet.');
    END IF;
    SELECT * INTO v_prior FROM bar_local.pos_order_postings WHERE sale_id = v_sale_id;
    IF FOUND THEN
      PERFORM bar_local.raise_business('POS_ORDER_ALREADY_POSTED',
        'This sale already has a posted journal. Its original receipt is authoritative; retry the original operation.');
    END IF;
    v_period := to_char(v_sale.business_date, 'YYYY-MM');
    PERFORM 1 FROM bar_local.accounting_periods WHERE period = v_period FOR UPDATE;
    PERFORM bar_local.assert_period_open(v_sale.business_date);
    IF v_sale.status <> 'completed' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Only a completed POS sale can be posted to the ledger.');
    END IF;

    FOR v_line IN SELECT * FROM bar_local.sale_lines WHERE sale_id = v_sale_id ORDER BY line_number
    LOOP
      -- For tax-exclusive unit prices the untaxed revenue is the pre-tax line
      -- value less its stored discount. The tax liability is its own journal
      -- credit below; subtracting line_tax here would count it twice.
      v_net := v_net + (v_line.line_subtotal - COALESCE(v_line.line_discount, 0));
      v_tax := v_tax + v_line.line_tax;
    END LOOP;
    v_tips := COALESCE(v_sale.tip, 0);
    IF v_net < 0 OR v_tax < 0 OR v_tips < 0 OR (v_net + v_tax + v_tips) <= 0
       OR v_net <> v_sale.subtotal OR v_tax <> v_sale.tax THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The sale lines do not match the authoritative sale totals. No journal was posted.');
    END IF;

    INSERT INTO bar_local.journal_entries(business_id, entry_date, period, memo, source_type, source_id, operation_id)
      VALUES(v_ctx.business_id, v_sale.business_date, v_period,
        'POS receipt ' || v_sale.receipt_series || '-' || v_sale.receipt_number,
        'pos.sale', v_sale_id, v_operation_id)
      RETURNING id INTO v_entry;

    FOR v_tender IN SELECT method, sum(amount) AS amount
       FROM bar_local.sale_tenders WHERE sale_id = v_sale_id GROUP BY method ORDER BY method
    LOOP
      IF v_tender.amount <= 0 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A POS tender has a non-positive total.');
      END IF;
      v_account := bar_local.pos_mapping_account(v_ctx.business_id, v_ctx.outlet_id,
        'tender', v_tender.method, v_tender.method);
      INSERT INTO bar_local.journal_lines(entry_id, account_code, debit, credit, description)
        VALUES(v_entry, v_account, v_tender.amount, 0, 'POS tender ' || v_tender.method);
      v_debits := v_debits + v_tender.amount;
    END LOOP;

    IF v_net > 0 THEN
      v_account := bar_local.pos_mapping_account(v_ctx.business_id, v_ctx.outlet_id,
        'category', COALESCE((SELECT sku_snapshot FROM bar_local.sale_lines WHERE sale_id = v_sale_id ORDER BY line_number LIMIT 1), ''), 'revenue');
      INSERT INTO bar_local.journal_lines(entry_id, account_code, debit, credit, description)
        VALUES(v_entry, v_account, 0, v_net, 'POS net sales');
      v_credits := v_credits + v_net;
    END IF;
    IF v_tax > 0 THEN
      v_account := bar_local.pos_mapping_account(v_ctx.business_id, v_ctx.outlet_id, 'tax', 'vat', 'tax');
      INSERT INTO bar_local.journal_lines(entry_id, account_code, debit, credit, description)
        VALUES(v_entry, v_account, 0, v_tax, 'POS tax');
      v_credits := v_credits + v_tax;
    END IF;
    IF v_tips > 0 THEN
      v_account := bar_local.pos_mapping_account(v_ctx.business_id, v_ctx.outlet_id, 'tips', 'tips', 'tips');
      INSERT INTO bar_local.journal_lines(entry_id, account_code, debit, credit, description)
        VALUES(v_entry, v_account, 0, v_tips, 'POS tips');
      v_credits := v_credits + v_tips;
    END IF;
    IF v_debits <> v_credits OR v_debits <> v_sale.total THEN
      PERFORM bar_local.raise_business('POS_JOURNAL_UNBALANCED',
        'The tender total does not match the mapped sale lines. The sale was not posted.');
    END IF;

    INSERT INTO bar_local.pos_order_postings(sale_id, business_id, outlet_id, journal_entry_id, operation_id, payload_hash)
      VALUES(v_sale_id, v_ctx.business_id, v_ctx.outlet_id, v_entry, v_operation_id, p_payload_hash);

    v_result := jsonb_build_object('sale_id', v_sale_id, 'journal_entry_id', v_entry,
      'receipt_number', v_sale.receipt_number, 'entry_date', v_sale.business_date,
      'debits', v_debits, 'credits', v_credits);
    v_evidence := v_result || jsonb_build_object('source_type', 'pos.sale');
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'accounting.pos_order.post', v_operation_id, NULL, v_evidence);
    v_result := bar_local.finish_committed(v_operation_id, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'accounting.pos_order.post', 'payload', v_evidence)),
      v_sale.business_date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal(v_operation_id, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_pos_order_post(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_pos_order_post(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_pos_order_post(text,uuid,jsonb,text,text) TO bar_local_runtime;
