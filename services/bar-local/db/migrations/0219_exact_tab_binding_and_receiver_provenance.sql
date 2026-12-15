-- Exact tab/quote binding for recorded card approvals + reporting
-- receiver provenance at send time.
--
-- 1. terminal_intents gains tab_id + quote_hash. New recordings made for a
--    tab must carry tab_id; counter-sale recordings carry the frozen sale
--    quote_hash. Both commit paths enforce, for intents recorded with a
--    binding_kind (post-0218), the exact approval reference, currency,
--    binding kind, tab (when recorded) and quote hash — omitting fields no
--    longer bypasses the comparison. Intents recorded before binding
--    existed (binding_kind NULL, genuinely pre-cutover) keep the 0217
--    request-id/amount/consumption behaviour for queued-payload safety.
-- 2. cloud_sync_next_batch/take_batch project the stamped receiver_url;
--    cloud_sync_config_set explicitly rebinds still-pending batches when
--    the destination changes (preserving batch/outbox IDs), so a queued
--    batch is only ever sent to the receiver stamped on it.

ALTER TABLE bar_local.terminal_intents
  ADD COLUMN IF NOT EXISTS tab_id uuid REFERENCES bar_local.tabs(id),
  ADD COLUMN IF NOT EXISTS quote_hash text CHECK (quote_hash IS NULL OR quote_hash ~ '^[0-9a-f]{64}$');

CREATE OR REPLACE FUNCTION bar_local.cmd_terminal_intent_record(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_existing bar_local.terminal_intents%ROWTYPE;
  v_inserted boolean := false;
  v_result jsonb;
  v_events jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.view');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF COALESCE(v_payload->>'request_id','') !~ '^[0-9a-fA-F-]{36}$'
       OR length(COALESCE(v_payload->>'fingerprint','')) NOT BETWEEN 1 AND 512
       OR COALESCE(v_payload->>'tender_target','') <> 'card'
       OR (v_payload->>'binding_kind' IS NOT NULL AND v_payload->>'binding_kind' NOT IN ('sale', 'tab'))
       OR (v_payload->>'binding_kind' = 'tab' AND COALESCE(v_payload->>'tab_id', '') !~ '^[0-9a-fA-F-]{36}$')
       OR (v_payload->>'quote_hash' IS NOT NULL AND v_payload->>'quote_hash' !~ '^[0-9a-f]{64}$')
       OR length(COALESCE(v_payload->>'approval_ref','')) NOT BETWEEN 1 AND 128
       OR COALESCE(v_payload->>'currency','') !~ '^[A-Za-z0-9]{1,8}$'
       OR COALESCE((v_payload->>'amount')::numeric,0) <= 0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','A card request reference, tender fingerprint, amount, currency and provider approval reference are required.');
    END IF;
    SELECT * INTO v_existing FROM bar_local.terminal_intents
     WHERE business_id=v_ctx.business_id AND request_id=(v_payload->>'request_id')::uuid;
    IF NOT FOUND THEN
      INSERT INTO bar_local.terminal_intents
        (business_id,outlet_id,device_id,staff_id,request_id,fingerprint,amount,currency,approval_ref,binding_kind,tab_id,quote_hash)
      VALUES
        (v_ctx.business_id,v_ctx.outlet_id,v_ctx.device_id,v_ctx.staff_id,
         (v_payload->>'request_id')::uuid,v_payload->>'fingerprint',
         (v_payload->>'amount')::numeric,upper(v_payload->>'currency'),v_payload->>'approval_ref',v_payload->>'binding_kind',
         NULLIF(v_payload->>'tab_id', '')::uuid,v_payload->>'quote_hash');
      v_inserted := true;
      SELECT * INTO v_existing FROM bar_local.terminal_intents
       WHERE business_id=v_ctx.business_id AND request_id=(v_payload->>'request_id')::uuid;
    END IF;
    IF v_existing.outlet_id <> v_ctx.outlet_id
       OR v_existing.device_id <> v_ctx.device_id
       OR v_existing.staff_id <> v_ctx.staff_id
       OR v_existing.fingerprint <> (v_payload->>'fingerprint')
       OR v_existing.amount <> (v_payload->>'amount')::numeric
       OR v_existing.currency <> upper(v_payload->>'currency')
       OR v_existing.approval_ref <> (v_payload->>'approval_ref')
       OR (v_existing.binding_kind IS NOT NULL AND v_payload->>'binding_kind' IS NOT NULL
           AND v_existing.binding_kind <> (v_payload->>'binding_kind'))
       OR (v_existing.tab_id IS NOT NULL AND v_existing.tab_id::text IS DISTINCT FROM v_payload->>'tab_id')
       OR (v_existing.quote_hash IS NOT NULL AND v_existing.quote_hash IS DISTINCT FROM v_payload->>'quote_hash') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','This card request reference is already recorded for a different tender, operator or amount.');
    END IF;
    v_result:=jsonb_build_object('recorded',true,'existing',NOT v_inserted,
      'request_id',v_existing.request_id,'approval_ref',v_existing.approval_ref);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'terminal.intent_record',(p_envelope->>'operation_id')::uuid,NULL,v_result);
    v_events:=jsonb_build_array(jsonb_build_object('event_type','terminal.intent_record','payload',v_result));
    v_result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,
      v_result,v_result,v_events,bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_result,'result',v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cmd_sale_commit(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_shift bar_local.shifts%ROWTYPE;
  v_tab bar_local.tabs%ROWTYPE;
  v_lines jsonb := '[]'::jsonb;
  v_line jsonb;
  v_sale_id uuid;
  v_receipt jsonb;
  v_result jsonb;
  v_series text;
  v_subtotal numeric(14,2) := 0;
  v_tax numeric(14,2) := 0;
  v_discount numeric(14,2) := 0;
  v_tax_inclusive boolean;
  v_tax_version integer;
  v_gross_subtotal numeric(14,2) := 0;
  v_gross_discount numeric(14,2) := 0;
  v_tip numeric(14,2) := 0;
  v_total numeric(14,2) := 0;
  v_change numeric(14,2) := 0;
  v_customer uuid;
  v_line_no integer := 0;
  v_tab_id uuid := NULLIF(v_payload->>'tab_id', '')::uuid;
  v_events jsonb;
  v_promotion_code text := NULLIF(btrim(COALESCE(v_payload->>'promotion_code', '')), '');
  v_promotion_result jsonb;
  v_promotion jsonb;
  v_promotion_discount numeric(14,2) := 0;
  v_card_tender_total numeric(14,2) := 0;
  v_intent bar_local.terminal_intents%ROWTYPE;
  v_line_promo numeric(14,2);
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence(true);
  BEGIN
    SELECT CASE WHEN jsonb_typeof(value)='boolean' THEN (value #>> '{}')::boolean END,version
      INTO v_tax_inclusive,v_tax_version FROM bar_local.settings WHERE key='tax_inclusive';
    IF v_tax_inclusive IS NULL OR v_tax_version IS NULL THEN
      PERFORM bar_local.raise_business('LOCAL_CONFIGURATION_UNAVAILABLE','Refresh local tax settings before taking payment.');
    END IF;
    v_shift := bar_local.require_open_shift(v_ctx.business_id, v_ctx.outlet_id, (v_payload->>'shift_id')::uuid, v_ctx.staff_id, true);
    v_customer := NULLIF(v_payload->>'customer_id', '')::uuid;
    v_discount := COALESCE((v_payload->>'discount_amount')::numeric, 0);
    v_tip := COALESCE((v_payload->>'tip_amount')::numeric, 0);
    IF v_discount < 0 OR v_tip < 0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Discount and tip cannot be negative.');
    END IF;

    IF v_tab_id IS NOT NULL THEN
      SELECT * INTO v_tab FROM bar_local.tabs WHERE id = v_tab_id FOR UPDATE;
      IF NOT FOUND OR v_tab.business_id <> v_ctx.business_id OR v_tab.outlet_id <> v_ctx.outlet_id THEN
        PERFORM bar_local.raise_business('TAB_NOT_FOUND', 'The tab could not be found in this outlet.');
      END IF;
      IF v_tab.status <> 'open' THEN
        PERFORM bar_local.raise_business('TAB_NOT_OPEN', 'This tab is already settled or voided.');
      END IF;
      IF v_tab.version <> (v_payload->>'expected_tab_version')::integer THEN
        PERFORM bar_local.raise_business('TAB_VERSION_CONFLICT', 'The tab changed on another till. Refresh before settling.');
      END IF;
      IF v_tab.owner_staff_id <> v_ctx.staff_id AND v_ctx.role NOT IN ('owner', 'manager') THEN
        PERFORM bar_local.raise_business('TAB_NOT_OWNED', 'This tab belongs to another operator.');
      END IF;
      IF jsonb_array_length(COALESCE(v_payload->'items', '[]'::jsonb)) > 0 THEN
        SELECT COALESCE(jsonb_agg(to_jsonb(p)), '[]'::jsonb) INTO v_lines
          FROM bar_local.price_and_deplete_items(v_ctx.business_id, v_ctx.outlet_id, v_payload->'items',
               (p_envelope->>'operation_id')::uuid, v_shift.business_date, true) p;
        SELECT COALESCE(MAX(line_number), 0) INTO v_line_no FROM bar_local.tab_lines WHERE tab_id = v_tab_id;
        FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)
        LOOP
          v_line_no := v_line_no + 1;
          INSERT INTO bar_local.tab_lines
            (tab_id, line_number, product_id, name_snapshot, sku_snapshot, quantity, unit_price, tax_rate,
             line_subtotal, line_tax, line_total, notes, modifier_snapshot, recipe_cost, recipe_snapshot, operation_id,
             tax_included, tax_config_version, gross_subtotal, gross_discount)
          VALUES (v_tab_id, v_line_no, (v_line->>'product_id')::uuid, v_line->>'name', v_line->>'sku',
                  (v_line->>'quantity')::numeric, (v_line->>'unit_price')::numeric, (v_line->>'tax_rate')::numeric,
                  (v_line->>'line_subtotal')::numeric, (v_line->>'line_tax')::numeric, (v_line->>'line_total')::numeric,
                  v_line->>'notes', COALESCE(v_line->'modifier_snapshot', '[]'::jsonb),
                  COALESCE((v_line->>'recipe_cost')::numeric, 0), COALESCE(v_line->'recipe_snapshot', '[]'::jsonb),
                  (p_envelope->>'operation_id')::uuid,
         (v_line->>'tax_included')::boolean,(v_line->>'tax_config_version')::integer,
         (v_line->>'gross_subtotal')::numeric,(v_line->>'gross_discount')::numeric);
        END LOOP;
      END IF;
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'tab_line_id', tl.id, 'line_number', tl.line_number, 'product_id', tl.product_id,
        'name', tl.name_snapshot, 'sku', tl.sku_snapshot, 'quantity', tl.quantity,
        'unit_price', tl.unit_price, 'tax_rate', tl.tax_rate, 'line_subtotal', tl.line_subtotal,
        'line_tax', tl.line_tax, 'line_total', tl.line_total, 'notes', tl.notes,
        'category', p.category, 'modifier_snapshot', tl.modifier_snapshot,
        'recipe_cost', tl.recipe_cost, 'recipe_snapshot', tl.recipe_snapshot,
        'promotion_code', tl.promotion_code, 'promotion_discount', 0
        ) ORDER BY tl.line_number), '[]'::jsonb) INTO v_lines
        FROM bar_local.tab_lines tl
        JOIN bar_local.products p ON p.id = tl.product_id
       WHERE tl.tab_id = v_tab_id AND tl.status = 'open';
      IF jsonb_array_length(v_lines) = 0 THEN
        PERFORM bar_local.raise_business('TAB_NOT_OPEN', 'This tab has no lines to settle.');
      END IF;
    ELSE
      SELECT COALESCE(jsonb_agg(to_jsonb(p)), '[]'::jsonb) INTO v_lines
        FROM bar_local.price_and_deplete_items(v_ctx.business_id, v_ctx.outlet_id, v_payload->'items',
             (p_envelope->>'operation_id')::uuid, v_shift.business_date, true) p;
    END IF;

    IF v_promotion_code IS NOT NULL THEN
      v_promotion_result := bar_local.allocate_promotion_discount(
        v_promotion_code, v_ctx.business_id, v_shift.business_date, v_lines);
      v_lines := v_promotion_result->'lines';
      v_promotion := v_promotion_result->'promotion';
      v_promotion_discount := (v_promotion_result->>'discount')::numeric;
    END IF;
    v_lines := bar_local.finalize_line_discounts(v_lines, v_discount);
    v_lines := bar_local.apply_tax_snapshot_to_lines(v_lines,v_tax_inclusive,v_tax_version);
    v_discount := 0;
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)
    LOOP
      v_subtotal := v_subtotal + ((v_line->>'line_subtotal')::numeric - (v_line->>'line_discount')::numeric);
      v_tax := v_tax + (v_line->>'line_tax')::numeric;
      v_discount := v_discount + (v_line->>'line_discount')::numeric;
      v_gross_subtotal := v_gross_subtotal + (v_line->>'gross_subtotal')::numeric;
      v_gross_discount := v_gross_discount + (v_line->>'gross_discount')::numeric;
    END LOOP;
    v_total := v_subtotal + v_tax + v_tip;

    -- Automatic card tenders carry terminal_request_id (recorded by
    -- terminal.intent_record before submission). When present, the commit
    -- proceeds only with an unconsumed recorded intent matching this
    -- session business/outlet/device/operator and the exact card tender
    -- total; the intent is consumed by this operation inside the same
    -- transaction, so a second sale cannot reuse the same approval.
    -- Manual-entry sales omit the field and are unaffected.
    IF NULLIF(v_payload->>'terminal_request_id', '') IS NOT NULL THEN
      SELECT COALESCE(SUM((tender_row->>'amount')::numeric), 0) INTO v_card_tender_total
        FROM jsonb_array_elements(COALESCE(v_payload->'tenders', '[]'::jsonb)) tender_row
       WHERE tender_row->>'method' = 'card';
      IF v_card_tender_total <= 0 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A recorded card approval was supplied, but this sale has no card tender.');
      END IF;
      SELECT * INTO v_intent FROM bar_local.terminal_intents intent_row
       WHERE intent_row.business_id = v_ctx.business_id
         AND intent_row.outlet_id = v_ctx.outlet_id
         AND intent_row.device_id = v_ctx.device_id
         AND intent_row.staff_id = v_ctx.staff_id
         AND intent_row.request_id = (v_payload->>'terminal_request_id')::uuid
         AND intent_row.amount = v_card_tender_total
         AND (intent_row.binding_kind IS NULL OR (
           intent_row.approval_ref = v_payload->>'terminal_approval_ref'
           AND intent_row.currency = upper(COALESCE(v_payload->>'terminal_currency', ''))
           AND intent_row.binding_kind = v_payload->>'terminal_binding_kind'
           AND (intent_row.tab_id IS NULL OR intent_row.tab_id::text = v_payload->>'terminal_tab_id')
           AND (intent_row.quote_hash IS NULL OR intent_row.quote_hash = v_payload->>'quote_hash')
         ))
       FOR UPDATE;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This card tender does not match a recorded terminal approval for this operator, device and amount. Send the total to the card machine again or reconcile with a manager.');
      END IF;
      IF v_intent.consumed_by_operation_id IS NOT NULL AND v_intent.consumed_by_operation_id <> (p_envelope->>'operation_id')::uuid THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This card approval has already been used for another sale. Send the total to the card machine again for this sale.');
      END IF;
      UPDATE bar_local.terminal_intents
         SET consumed_by_operation_id = (p_envelope->>'operation_id')::uuid, consumed_at = clock_timestamp()
       WHERE business_id = v_ctx.business_id AND request_id = v_intent.request_id;
    END IF;

    PERFORM bar_local.assert_discount_policy(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id,
      v_gross_subtotal, v_gross_discount, NULLIF(v_payload->>'approval_id', '')::uuid, p_approval_hash);

    SELECT COALESCE(value #>> '{}', 'BAR') INTO v_series FROM bar_local.settings WHERE key = 'receipt_series';
    v_series := COALESCE(v_series, 'BAR');

    INSERT INTO bar_local.sales
      (business_id, outlet_id, shift_id, device_id, actor_staff_id, tab_id, receipt_number,
       receipt_series, business_date, subtotal, discount, tax, tip, total, customer_id,
       walk_in_name, note, promotion_code, promotion_discount, promotion_snapshot, operation_id,
       gross_subtotal, gross_discount)
    VALUES
      (v_ctx.business_id, v_ctx.outlet_id, v_shift.id, v_ctx.device_id, v_ctx.staff_id, v_tab_id,
       v_seq.receipt_sequence, v_series, v_shift.business_date, v_subtotal, v_discount, v_tax, v_tip, v_total,
       v_customer, v_payload->>'walk_in_name', v_payload->>'note',
       v_promotion_code, v_promotion_discount, v_promotion, (p_envelope->>'operation_id')::uuid,
       v_gross_subtotal, v_gross_discount)
    RETURNING id INTO v_sale_id;

    v_line_no := 0;
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)
    LOOP
      v_line_no := v_line_no + 1;
      v_line_promo := COALESCE((v_line->>'promotion_discount')::numeric, 0);
      INSERT INTO bar_local.sale_lines
        (sale_id, line_number, product_id, name_snapshot, sku_snapshot, quantity, unit_price, tax_rate,
         line_subtotal, line_discount, line_tax, line_total, notes, modifier_snapshot, recipe_cost,
         recipe_snapshot, promotion_code, promotion_discount, promotion_snapshot, operation_id,
         tax_included, tax_config_version, gross_subtotal, gross_discount)
      VALUES
        (v_sale_id, v_line_no, (v_line->>'product_id')::uuid, v_line->>'name', v_line->>'sku',
         (v_line->>'quantity')::numeric, (v_line->>'unit_price')::numeric, (v_line->>'tax_rate')::numeric,
         (v_line->>'line_subtotal')::numeric, (v_line->>'line_discount')::numeric,
         (v_line->>'line_tax')::numeric, (v_line->>'line_total')::numeric,
         v_line->>'notes', COALESCE(v_line->'modifier_snapshot', '[]'::jsonb),
         COALESCE((v_line->>'recipe_cost')::numeric, 0), COALESCE(v_line->'recipe_snapshot', '[]'::jsonb),
         CASE WHEN v_promotion_code IS NOT NULL AND v_line_promo > 0 THEN v_promotion_code END,
         v_line_promo,
         CASE WHEN v_promotion_code IS NOT NULL AND v_line_promo > 0 THEN v_promotion END,
         (p_envelope->>'operation_id')::uuid,
         (v_line->>'tax_included')::boolean,(v_line->>'tax_config_version')::integer,
         (v_line->>'gross_subtotal')::numeric,(v_line->>'gross_discount')::numeric);
    END LOOP;

    IF v_promotion_code IS NOT NULL THEN
      INSERT INTO bar_local.promotion_redemptions
        (business_id, promotion_id, sale_id, code_snapshot, discount, operation_id)
      VALUES
        (v_ctx.business_id, (v_promotion->>'promotion_id')::uuid, v_sale_id,
         v_promotion_code, v_promotion_discount, (p_envelope->>'operation_id')::uuid);
    END IF;

    v_change := bar_local.apply_tenders(v_ctx, v_sale_id, v_shift.id, v_shift.business_date,
      v_payload->'tenders', v_total, v_customer, (p_envelope->>'operation_id')::uuid);

    IF v_tab_id IS NOT NULL THEN
      FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)
      LOOP
        v_line_promo := COALESCE((v_line->>'promotion_discount')::numeric, 0);
        UPDATE bar_local.tab_lines
           SET promotion_code = CASE WHEN v_promotion_code IS NOT NULL AND v_line_promo > 0 THEN v_promotion_code END,
               promotion_discount = v_line_promo,
               promotion_snapshot = CASE WHEN v_promotion_code IS NOT NULL AND v_line_promo > 0 THEN v_promotion END
         WHERE id = (v_line->>'tab_line_id')::uuid;
      END LOOP;
      UPDATE bar_local.tab_lines SET status = 'settled' WHERE tab_id = v_tab_id AND status = 'open';
      UPDATE bar_local.tabs
         SET status = 'settled', closed_at = now(), version = version + 1, settled_sale_id = v_sale_id
       WHERE id = v_tab_id;
    END IF;

    v_receipt := bar_local.build_receipt(v_sale_id) || jsonb_build_object('change', v_change, 'replayed', false);
    INSERT INTO bar_local.print_jobs (business_id, outlet_id, operation_id, sale_id, payload)
    VALUES (v_ctx.business_id, v_ctx.outlet_id, (p_envelope->>'operation_id')::uuid, v_sale_id, v_receipt);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'sale.committed', (p_envelope->>'operation_id')::uuid, NULL, v_receipt);
    v_events := jsonb_build_array(jsonb_build_object(
      'event_type', 'sale.committed',
      'payload', jsonb_build_object('sale_id', v_sale_id, 'receipt', v_receipt, 'shift_id', v_shift.id, 'tab_id', v_tab_id)
    ));
    v_result := jsonb_build_object('sale_id', v_sale_id, 'receipt', v_receipt, 'change', v_change,
      'promotion_code', v_promotion_code, 'promotion_discount', v_promotion_discount);
    v_receipt := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_receipt, v_events, v_shift.business_date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_receipt, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cmd_tab_settle(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_tab bar_local.tabs%ROWTYPE;
  v_shift bar_local.shifts%ROWTYPE;
  v_lines jsonb;
  v_line jsonb;
  v_quote jsonb;
  v_sale_id uuid;
  v_receipt jsonb;
  v_series text;
  v_subtotal numeric(14,2) := 0;
  v_tax numeric(14,2) := 0;
  v_discount numeric(14,2) := COALESCE((v_payload->>'discount_amount')::numeric, 0);
  v_gross_subtotal numeric(14,2) := 0;
  v_gross_discount numeric(14,2) := 0;
  v_tip numeric(14,2) := COALESCE((v_payload->>'tip_amount')::numeric, 0);
  v_total numeric(14,2) := 0;
  v_change numeric(14,2) := 0;
  v_customer uuid := NULLIF(v_payload->>'customer_id', '')::uuid;
  v_line_no integer := 0;
  v_promotion_code text := NULLIF(btrim(COALESCE(v_payload->>'promotion_code', '')), '');
  v_promotion_result jsonb;
  v_promotion jsonb;
  v_promotion_discount numeric(14,2) := 0;
  v_card_tender_total numeric(14,2) := 0;
  v_intent bar_local.terminal_intents%ROWTYPE;
  v_line_promo numeric(14,2);
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence(true);
  BEGIN
    SELECT * INTO v_tab FROM bar_local.tabs WHERE id = (v_payload->>'tab_id')::uuid FOR UPDATE;
    IF NOT FOUND OR v_tab.business_id <> v_ctx.business_id OR v_tab.outlet_id <> v_ctx.outlet_id THEN
      PERFORM bar_local.raise_business('TAB_NOT_FOUND', 'The tab could not be found in this outlet.');
    END IF;
    IF v_tab.status <> 'open' THEN
      PERFORM bar_local.raise_business('DUPLICATE_SETTLEMENT', 'This tab has already been settled.');
    END IF;
    IF v_tab.version <> (v_payload->>'expected_version')::integer THEN
      PERFORM bar_local.raise_business('TAB_VERSION_CONFLICT', 'The tab changed on another till. Refresh before settling.');
    END IF;
    IF v_tab.owner_staff_id <> v_ctx.staff_id AND v_ctx.role NOT IN ('owner', 'manager') THEN
      PERFORM bar_local.raise_business('TAB_NOT_OWNED', 'This tab belongs to another operator.');
    END IF;
    IF v_discount<>0 OR v_promotion_code IS NOT NULL THEN
      PERFORM bar_local.raise_business('TAB_QUOTE_REQUIRED','Saved-tab discounts are not supported by the current settlement quote. Clear them and refresh the tab before payment.');
    END IF;
    v_quote:=bar_local.calculate_tab_settlement_quote(v_ctx,v_tab.id,v_tab.version,v_tip);
    IF COALESCE(v_payload->>'quote_hash','') !~ '^[0-9a-f]{64}$'
       OR v_payload->>'quote_hash' IS DISTINCT FROM v_quote->>'quote_hash' THEN
      PERFORM bar_local.raise_business('TAB_QUOTE_STALE','The saved tab or tax allocation changed after the settlement quote. Refresh the tab and review the total before payment.');
    END IF;
    SELECT * INTO v_shift FROM bar_local.shifts
     WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id AND staff_id = v_ctx.staff_id AND status = 'open'
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('SHIFT_REQUIRED', 'Open a shift before settling tabs.');
    END IF;
    IF v_discount < 0 OR v_tip < 0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Discount and tip cannot be negative.');
    END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'tab_line_id', tl.id, 'line_number', tl.line_number, 'product_id', tl.product_id,
        'name', tl.name_snapshot, 'sku', tl.sku_snapshot, 'quantity', tl.quantity,
        'unit_price', tl.unit_price, 'tax_rate', tl.tax_rate,
        'line_subtotal', CASE WHEN tl.tax_included THEN tl.gross_subtotal ELSE tl.line_subtotal END,
        'line_discount',0,'tax_included',tl.tax_included,'tax_config_version',tl.tax_config_version,
        'gross_subtotal',tl.gross_subtotal,'gross_discount',0,'line_tax', tl.line_tax, 'line_total', tl.line_total, 'notes', tl.notes,
        'category', p.category, 'modifier_snapshot', tl.modifier_snapshot,
        'recipe_cost', tl.recipe_cost, 'recipe_snapshot', tl.recipe_snapshot,
        'promotion_code', tl.promotion_code, 'promotion_discount', 0
      ) ORDER BY tl.line_number), '[]'::jsonb) INTO v_lines
      FROM bar_local.tab_lines tl
      JOIN bar_local.products p ON p.id = tl.product_id
     WHERE tl.tab_id = v_tab.id AND tl.status = 'open';
    IF jsonb_array_length(v_lines) = 0 THEN
      PERFORM bar_local.raise_business('TAB_NOT_OPEN', 'This tab has no lines to settle.');
    END IF;

    IF v_promotion_code IS NOT NULL THEN
      v_promotion_result := bar_local.allocate_promotion_discount(
        v_promotion_code, v_ctx.business_id, v_shift.business_date, v_lines);
      v_lines := v_promotion_result->'lines';
      v_promotion := v_promotion_result->'promotion';
      v_promotion_discount := (v_promotion_result->>'discount')::numeric;
    END IF;
    v_lines := bar_local.finalize_line_discounts(v_lines, v_discount);
    v_lines := bar_local.apply_saved_tax_snapshot_to_lines(v_lines);
    v_discount := 0;
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)
    LOOP
      v_subtotal := v_subtotal + ((v_line->>'line_subtotal')::numeric - (v_line->>'line_discount')::numeric);
      v_tax := v_tax + (v_line->>'line_tax')::numeric;
      v_discount := v_discount + (v_line->>'line_discount')::numeric;
      v_gross_subtotal := v_gross_subtotal + (v_line->>'gross_subtotal')::numeric;
      v_gross_discount := v_gross_discount + (v_line->>'gross_discount')::numeric;
    END LOOP;
    v_total := v_subtotal + v_tax + v_tip;

    -- Automatic card tenders carry terminal_request_id (recorded by
    -- terminal.intent_record before submission). When present, the commit
    -- proceeds only with an unconsumed recorded intent matching this
    -- session business/outlet/device/operator and the exact card tender
    -- total; the intent is consumed by this operation inside the same
    -- transaction, so a second sale cannot reuse the same approval.
    -- Manual-entry sales omit the field and are unaffected.
    IF NULLIF(v_payload->>'terminal_request_id', '') IS NOT NULL THEN
      SELECT COALESCE(SUM((tender_row->>'amount')::numeric), 0) INTO v_card_tender_total
        FROM jsonb_array_elements(COALESCE(v_payload->'tenders', '[]'::jsonb)) tender_row
       WHERE tender_row->>'method' = 'card';
      IF v_card_tender_total <= 0 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A recorded card approval was supplied, but this sale has no card tender.');
      END IF;
      SELECT * INTO v_intent FROM bar_local.terminal_intents intent_row
       WHERE intent_row.business_id = v_ctx.business_id
         AND intent_row.outlet_id = v_ctx.outlet_id
         AND intent_row.device_id = v_ctx.device_id
         AND intent_row.staff_id = v_ctx.staff_id
         AND intent_row.request_id = (v_payload->>'terminal_request_id')::uuid
         AND intent_row.amount = v_card_tender_total
         AND (intent_row.binding_kind IS NULL OR (
           intent_row.approval_ref = v_payload->>'terminal_approval_ref'
           AND intent_row.currency = upper(COALESCE(v_payload->>'terminal_currency', ''))
           AND intent_row.binding_kind = v_payload->>'terminal_binding_kind'
           AND (intent_row.tab_id IS NULL OR intent_row.tab_id::text = v_payload->>'terminal_tab_id')
           AND (intent_row.quote_hash IS NULL OR intent_row.quote_hash = v_payload->>'quote_hash')
         ))
       FOR UPDATE;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This card tender does not match a recorded terminal approval for this operator, device and amount. Send the total to the card machine again or reconcile with a manager.');
      END IF;
      IF v_intent.consumed_by_operation_id IS NOT NULL AND v_intent.consumed_by_operation_id <> (p_envelope->>'operation_id')::uuid THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This card approval has already been used for another sale. Send the total to the card machine again for this sale.');
      END IF;
      UPDATE bar_local.terminal_intents
         SET consumed_by_operation_id = (p_envelope->>'operation_id')::uuid, consumed_at = clock_timestamp()
       WHERE business_id = v_ctx.business_id AND request_id = v_intent.request_id;
    END IF;

    PERFORM bar_local.assert_discount_policy(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id,
      v_gross_subtotal, v_gross_discount, NULLIF(v_payload->>'approval_id', '')::uuid, p_approval_hash);

    SELECT COALESCE(value #>> '{}', 'BAR') INTO v_series FROM bar_local.settings WHERE key = 'receipt_series';
    INSERT INTO bar_local.sales
      (business_id, outlet_id, shift_id, device_id, actor_staff_id, tab_id, receipt_number,
       receipt_series, business_date, subtotal, discount, tax, tip, total, customer_id,
       promotion_code, promotion_discount, promotion_snapshot, operation_id, gross_subtotal, gross_discount)
    VALUES
      (v_ctx.business_id, v_ctx.outlet_id, v_shift.id, v_ctx.device_id, v_ctx.staff_id, v_tab.id,
       v_seq.receipt_sequence, COALESCE(v_series, 'BAR'), v_shift.business_date, v_subtotal, v_discount,
       v_tax, v_tip, v_total, v_customer, v_promotion_code, v_promotion_discount, v_promotion,
       (p_envelope->>'operation_id')::uuid, v_gross_subtotal, v_gross_discount)
    RETURNING id INTO v_sale_id;

    v_line_no := 0;
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)
    LOOP
      v_line_no := v_line_no + 1;
      v_line_promo := COALESCE((v_line->>'promotion_discount')::numeric, 0);
      INSERT INTO bar_local.sale_lines
        (sale_id, line_number, product_id, name_snapshot, sku_snapshot, quantity, unit_price, tax_rate,
         line_subtotal, line_discount, line_tax, line_total, notes, modifier_snapshot, recipe_cost,
         recipe_snapshot, promotion_code, promotion_discount, promotion_snapshot, operation_id,
         tax_included, tax_config_version, gross_subtotal, gross_discount)
      VALUES
        (v_sale_id, v_line_no, (v_line->>'product_id')::uuid, v_line->>'name', v_line->>'sku',
         (v_line->>'quantity')::numeric, (v_line->>'unit_price')::numeric, (v_line->>'tax_rate')::numeric,
         (v_line->>'line_subtotal')::numeric, (v_line->>'line_discount')::numeric,
         (v_line->>'line_tax')::numeric, (v_line->>'line_total')::numeric,
         v_line->>'notes', COALESCE(v_line->'modifier_snapshot', '[]'::jsonb),
         COALESCE((v_line->>'recipe_cost')::numeric, 0), COALESCE(v_line->'recipe_snapshot', '[]'::jsonb),
         CASE WHEN v_promotion_code IS NOT NULL AND v_line_promo > 0 THEN v_promotion_code END,
         v_line_promo,
         CASE WHEN v_promotion_code IS NOT NULL AND v_line_promo > 0 THEN v_promotion END,
         (p_envelope->>'operation_id')::uuid,
         (v_line->>'tax_included')::boolean,(v_line->>'tax_config_version')::integer,
         (v_line->>'gross_subtotal')::numeric,(v_line->>'gross_discount')::numeric);
      UPDATE bar_local.tab_lines
         SET promotion_code = CASE WHEN v_promotion_code IS NOT NULL AND v_line_promo > 0 THEN v_promotion_code END,
             promotion_discount = v_line_promo,
             promotion_snapshot = CASE WHEN v_promotion_code IS NOT NULL AND v_line_promo > 0 THEN v_promotion END
       WHERE id = (v_line->>'tab_line_id')::uuid;
    END LOOP;

    IF v_promotion_code IS NOT NULL THEN
      INSERT INTO bar_local.promotion_redemptions
        (business_id, promotion_id, sale_id, code_snapshot, discount, operation_id)
      VALUES
        (v_ctx.business_id, (v_promotion->>'promotion_id')::uuid, v_sale_id,
         v_promotion_code, v_promotion_discount, (p_envelope->>'operation_id')::uuid);
    END IF;

    v_change := bar_local.apply_tenders(v_ctx, v_sale_id, v_shift.id, v_shift.business_date,
      v_payload->'tenders', v_total, v_customer, (p_envelope->>'operation_id')::uuid);
    UPDATE bar_local.tab_lines SET status = 'settled' WHERE tab_id = v_tab.id AND status = 'open';
    UPDATE bar_local.tabs SET status = 'settled', closed_at = now(), version = version + 1, settled_sale_id = v_sale_id
     WHERE id = v_tab.id;
    v_receipt := bar_local.build_receipt(v_sale_id) || jsonb_build_object('change', v_change, 'replayed', false);
    INSERT INTO bar_local.print_jobs (business_id, outlet_id, operation_id, sale_id, payload)
    VALUES (v_ctx.business_id, v_ctx.outlet_id, (p_envelope->>'operation_id')::uuid, v_sale_id, v_receipt);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'tab.settled', (p_envelope->>'operation_id')::uuid, NULL, v_receipt);
    v_receipt := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      jsonb_build_object('sale_id', v_sale_id, 'receipt', v_receipt,
        'promotion_code', v_promotion_code, 'promotion_discount', v_promotion_discount),
      v_receipt, jsonb_build_array(jsonb_build_object('event_type','sale.committed','payload',v_receipt)), v_shift.business_date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_receipt,
      'result', jsonb_build_object('sale_id', v_sale_id, 'receipt', v_receipt,
        'promotion_code', v_promotion_code, 'promotion_discount', v_promotion_discount));
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cloud_sync_next_batch()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_config bar_local.cloud_sync_config%ROWTYPE;
  v_batch bar_local.export_batches%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('bar_local.cloud_sync.take', 0));
  SELECT * INTO v_config FROM bar_local.cloud_sync_config WHERE singleton;
  IF NOT FOUND OR v_config.business_id IS NULL THEN
    PERFORM bar_local.raise_business('CLOUD_SYNC_NOT_CONFIGURED', 'Cloud synchronisation has not been configured on this local authority.');
  END IF;
  IF NOT v_config.enabled THEN
    PERFORM bar_local.raise_business('CLOUD_SYNC_DISABLED', 'Cloud synchronisation is disabled on this local authority.');
  END IF;

  SELECT * INTO v_batch
    FROM bar_local.export_batches b
   WHERE b.business_id = v_config.business_id
     AND b.outlet_id = v_config.linked_outlet_id
     AND b.acknowledged_at IS NULL
     AND b.status IN ('ready', 'integration_disabled')
     AND b.manifest_hash IS NOT NULL
     AND b.manifest ? 'schema'
   ORDER BY b.from_sequence, b.created_at, b.batch_id
   LIMIT 1
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'no_pending_batch', 'batch_id', NULL);
  END IF;

  RETURN jsonb_build_object(
    'status', 'batch_pending',
    'batch_id', v_batch.batch_id,
    'business_id', v_batch.business_id,
    'outlet_id', v_batch.outlet_id,
    'authority_id', v_batch.authority_id,
    'authority_epoch', v_batch.authority_epoch,
    'from_sequence', v_batch.from_sequence,
    'to_sequence', v_batch.to_sequence,
    'event_count', v_batch.event_count,
    'manifest_hash', v_batch.manifest_hash,
    'manifest', v_batch.manifest,
    'manifest_text', bar_local.canonical_jsonb_text(v_batch.manifest),
    'attempts', v_batch.attempts,
    'status_detail', v_batch.status,
    'transport_status', v_batch.transport_status,
    'last_error', v_batch.last_error,
    'receiver_url', v_batch.receiver_url
  );
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cloud_sync_take_batch(p_limit integer DEFAULT 200)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_authority bar_local.authority%ROWTYPE;
  v_config bar_local.cloud_sync_config%ROWTYPE;
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 200), 1), 1000);
  v_outlet uuid;
  v_batch_id uuid := gen_random_uuid();
  v_created_ts timestamptz := clock_timestamp();
  v_events jsonb;
  v_from bigint;
  v_to bigint;
  v_count integer;
  v_manifest jsonb;
  v_hash text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('bar_local.cloud_sync.take', 0));
  SELECT * INTO v_authority FROM bar_local.authority WHERE singleton;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('AUTHORITY_NOT_COMMISSIONED', 'The local Bar authority has not been commissioned.');
  END IF;
  SELECT * INTO v_config FROM bar_local.cloud_sync_config WHERE singleton;
  IF NOT FOUND OR v_config.business_id IS NULL THEN
    PERFORM bar_local.raise_business('CLOUD_SYNC_NOT_CONFIGURED', 'Cloud synchronisation has not been configured on this local authority.');
  END IF;
  IF NOT v_config.enabled THEN
    PERFORM bar_local.raise_business('CLOUD_SYNC_DISABLED', 'Cloud synchronisation is disabled on this local authority.');
  END IF;

  SELECT o.outlet_id INTO v_outlet
    FROM bar_local.outbox o
   WHERE o.business_id = v_config.business_id
     AND o.export_batch_id IS NULL
   ORDER BY o.commit_sequence, o.event_index
   LIMIT 1;
  IF v_outlet IS NULL THEN
    RETURN jsonb_build_object(
      'status', 'no_pending_events',
      'batch_id', NULL,
      'event_count', 0,
      'pending_events', 0
    );
  END IF;

  WITH group_sizes AS (
    SELECT o.commit_sequence, count(*)::bigint AS group_events
      FROM bar_local.outbox o
     WHERE o.business_id = v_config.business_id
       AND o.outlet_id = v_outlet
       AND o.export_batch_id IS NULL
     GROUP BY o.commit_sequence
  ), page_groups AS (
    SELECT commit_sequence
      FROM (
        SELECT commit_sequence,
               COALESCE(sum(group_events) OVER (
                 ORDER BY commit_sequence
                 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
               ), 0) AS events_before
          FROM group_sizes
      ) sized
     WHERE events_before < v_limit
  ), picked AS (
    SELECT o.*
      FROM bar_local.outbox o
      JOIN page_groups g USING (commit_sequence)
     WHERE o.business_id = v_config.business_id
       AND o.outlet_id = v_outlet
       AND o.export_batch_id IS NULL
     ORDER BY o.commit_sequence, o.event_index
     FOR UPDATE
  ), updated AS (
    UPDATE bar_local.outbox o
       SET export_batch_id = v_batch_id
      FROM picked p
     WHERE o.commit_sequence = p.commit_sequence
       AND o.event_index = p.event_index
    RETURNING o.commit_sequence, o.event_index, o.event_id, o.event_type, o.operation_id,
              o.authority_epoch, o.payload, o.payload_hash, o.created_at
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'event_id', u.event_id,
           'commit_sequence', u.commit_sequence,
           'event_index', u.event_index,
           'event_type', u.event_type,
           'operation_id', u.operation_id,
           'authority_epoch', u.authority_epoch,
           'payload', u.payload,
           'payload_hash', u.payload_hash,
           'created_at', to_char(u.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
         ) ORDER BY u.commit_sequence, u.event_index), '[]'::jsonb),
         min(u.commit_sequence), max(u.commit_sequence), count(*)::integer
    INTO v_events, v_from, v_to, v_count
    FROM updated u;

  IF v_count = 0 THEN
    RETURN jsonb_build_object(
      'status', 'no_pending_events',
      'batch_id', NULL,
      'event_count', 0,
      'pending_events', 0
    );
  END IF;

  v_manifest := jsonb_build_object(
    'schema', 'bar-local-export-bundle',
    'schema_version', 1,
    'batch_id', v_batch_id,
    'authority_id', v_authority.authority_id,
    'authority_epoch', v_authority.authority_epoch,
    'business_id', v_config.business_id,
    'outlet_id', v_outlet,
    'from_sequence', v_from,
    'to_sequence', v_to,
    'checkpoint', v_to,
    'event_count', v_count,
    'created_at', to_char(v_created_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'events', v_events
  );
  v_hash := bar_local.sha256_hex(bar_local.canonical_jsonb_text(v_manifest));

  INSERT INTO bar_local.export_batches
    (batch_id, from_sequence, to_sequence, event_count, manifest_hash, signature, key_id,
     file_name, status, checkpoint, payload_hash, signature_key_id, signature_status,
     signature_algorithm, signed_at, transport_status, manifest, business_id, outlet_id,
     authority_id, authority_epoch, created_by, created_at, updated_at, receiver_url)
  VALUES
    (v_batch_id, v_from, v_to, v_count, v_hash, NULL, NULL,
     'bar-export-' || v_batch_id::text || '.json', 'ready', v_to,
     v_hash, v_config.signing_key_id, 'unavailable', NULL, NULL, 'prepared', v_manifest,
     v_config.business_id, v_outlet, v_authority.authority_id, v_authority.authority_epoch,
     NULL, v_created_ts, v_created_ts, v_config.receiver_url);

  INSERT INTO bar_local.export_batch_items (batch_id, commit_sequence, event_index, event_id, payload_hash)
  SELECT v_batch_id, o.commit_sequence, o.event_index, o.event_id, o.payload_hash
    FROM bar_local.outbox o
   WHERE o.export_batch_id = v_batch_id
   ORDER BY o.commit_sequence, o.event_index;

  RETURN jsonb_build_object(
    'status', 'batch_created',
    'batch_id', v_batch_id,
    'event_count', v_count,
    'from_sequence', v_from,
    'to_sequence', v_to,
    'manifest_hash', v_hash,
    'manifest', v_manifest,
    -- The raw canonical text is the transport source of truth. Re-encoding a
    -- jsonb-derived JavaScript object can change numeric scale (12.50 -> 12.5)
    -- and would no longer hash to the manifest hash the receiver verifies.
    'manifest_text', bar_local.canonical_jsonb_text(v_manifest),
    'receiver_url', v_config.receiver_url,
    'pending_events', (
      SELECT count(*) FROM bar_local.outbox o
       WHERE o.business_id = v_config.business_id AND o.export_batch_id IS NULL
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cloud_sync_config_set(
  p_token_hash text,
  p_device_id uuid,
  p_config jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_existing bar_local.cloud_sync_config%ROWTYPE;
  v_enabled boolean;
  v_receiver text;
  v_schedule text;
  v_daily time;
  v_limit integer;
  v_key_id text;
  v_business uuid;
BEGIN
  v_ctx := bar_local.service_session(p_token_hash, p_device_id);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'settings.manage');
  IF p_config IS NULL OR jsonb_typeof(p_config) <> 'object' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The cloud synchronisation configuration must be a JSON object.');
  END IF;
  SELECT * INTO v_business FROM bar_local.business WHERE id = v_ctx.business_id;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('TENANT_SCOPE_MISMATCH', 'The authenticated business does not exist.');
  END IF;
  SELECT * INTO v_existing FROM bar_local.cloud_sync_config WHERE singleton;
  -- Reject wrong JSON types before casting so a malformed body cannot surface as
  -- a raw PostgreSQL cast error instead of an actionable validation message.
  IF p_config ? 'enabled' AND jsonb_typeof(p_config->'enabled') <> 'boolean' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'enabled must be true or false.');
  END IF;
  IF p_config ? 'batch_limit'
     AND (jsonb_typeof(p_config->'batch_limit') NOT IN ('number', 'string')
          OR (p_config->>'batch_limit') !~ '^[0-9]{1,4}$') THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'batch_limit must be a whole number between 1 and 1000.');
  END IF;
  -- Omitted keys keep their committed value. Only an explicit null or empty
  -- string clears a nullable field, so an operator cannot silently drop a
  -- receiver address or signing key by saving a partial form.
  v_enabled := COALESCE((p_config->>'enabled')::boolean, v_existing.enabled, false);
  v_receiver := CASE
    WHEN p_config ? 'receiver_url' THEN NULLIF(btrim(COALESCE(p_config->>'receiver_url', '')), '')
    ELSE v_existing.receiver_url
  END;
  v_schedule := COALESCE(NULLIF(p_config->>'schedule_mode', ''), v_existing.schedule_mode, 'fifteen_minutes');
  v_limit := COALESCE((p_config->>'batch_limit')::integer, v_existing.batch_limit, 200);
  v_key_id := CASE
    WHEN p_config ? 'signing_key_id' THEN NULLIF(btrim(COALESCE(p_config->>'signing_key_id', '')), '')
    ELSE v_existing.signing_key_id
  END;
  IF v_schedule NOT IN ('fifteen_minutes', 'daily') THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'schedule_mode must be fifteen_minutes or daily.');
  END IF;
  IF v_limit IS NULL OR v_limit < 1 OR v_limit > 1000 THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'batch_limit must be a whole number between 1 and 1000.');
  END IF;
  BEGIN
    IF p_config ? 'daily_at' THEN
      v_daily := COALESCE(NULLIF(p_config->>'daily_at', '')::time, '23:30'::time);
    ELSE
      v_daily := COALESCE(v_existing.daily_at, '23:30'::time);
    END IF;
  EXCEPTION WHEN others THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'daily_at must be a 24-hour time such as 23:30.');
  END;
  IF v_enabled AND v_receiver IS NULL THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A receiver URL is required before cloud synchronisation can be enabled.');
  END IF;
  IF v_enabled AND v_key_id IS NULL THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A signing key identifier is required before cloud synchronisation can be enabled.');
  END IF;

  UPDATE bar_local.cloud_sync_config
     SET enabled = v_enabled,
         business_id = v_ctx.business_id,
         receiver_url = v_receiver,
         schedule_mode = v_schedule,
         daily_at = v_daily,
         batch_limit = v_limit,
         signing_key_id = v_key_id,
         updated_at = now(),
         updated_by = v_ctx.staff_id
   WHERE singleton;

  -- An explicit destination change rebinds only still-pending batches to
  -- the new receiver (same batch/outbox IDs; the signed manifest hash does
  -- not include the receiver). Acknowledged batches keep their stamp and
  -- evidence. Unsent batches are therefore never uploaded to a receiver
  -- other than the one stamped on them.
  IF v_receiver IS DISTINCT FROM v_existing.receiver_url THEN
    UPDATE bar_local.export_batches
       SET receiver_url = v_receiver
     WHERE business_id = v_ctx.business_id
       AND acknowledged_at IS NULL
       AND status IN ('ready', 'integration_disabled');
  END IF;

  PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
    'cloud_sync.config.updated', NULL, NULL,
    jsonb_build_object('enabled', v_enabled, 'receiver_url', v_receiver,
      'schedule_mode', v_schedule, 'daily_at', to_char(v_daily, 'HH24:MI'),
      'batch_limit', v_limit, 'signing_key_id', v_key_id));
  RETURN bar_local.cloud_sync_status();
END;
$$;

ALTER FUNCTION bar_local.cmd_terminal_intent_record(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_terminal_intent_record(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_terminal_intent_record(text,uuid,jsonb,text,text) TO bar_local_runtime;
ALTER FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) TO bar_local_runtime;
ALTER FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) TO bar_local_runtime;
REVOKE ALL ON FUNCTION bar_local.cloud_sync_next_batch() FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cloud_sync_next_batch() TO bar_local_runtime;
REVOKE ALL ON FUNCTION bar_local.cloud_sync_take_batch(integer) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cloud_sync_take_batch(integer) TO bar_local_runtime;
REVOKE ALL ON FUNCTION bar_local.cloud_sync_config_set(text,uuid,jsonb) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cloud_sync_config_set(text,uuid,jsonb) TO bar_local_runtime;
