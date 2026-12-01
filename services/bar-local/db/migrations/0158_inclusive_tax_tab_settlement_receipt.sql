-- Keep each open tab on a single operator-selected price mode. Existing saved
-- line allocations still settle from their own immutable tax_rate/version.
CREATE FUNCTION bar_local.prevent_tax_mode_change_with_open_tabs()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF NEW.key='tax_inclusive' AND (TG_OP='INSERT' OR OLD.value IS DISTINCT FROM NEW.value)
     AND EXISTS (SELECT 1 FROM bar_local.tabs t JOIN bar_local.tab_lines tl ON tl.tab_id=t.id
                  WHERE t.business_id=NEW.business_id AND t.status='open' AND tl.status='open') THEN
    PERFORM bar_local.raise_business('OPEN_TAB_TAX_MODE_CHANGE','Settle or safely close all open tabs before changing whether product prices include tax. Existing tab line prices remain frozen.');
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.prevent_tax_mode_change_with_open_tabs() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.prevent_tax_mode_change_with_open_tabs() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER settings_prevent_open_tab_tax_mode_change
  BEFORE INSERT OR UPDATE ON bar_local.settings FOR EACH ROW
  EXECUTE FUNCTION bar_local.prevent_tax_mode_change_with_open_tabs();

CREATE OR REPLACE FUNCTION bar_local.accumulate_sale_tax_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF NEW.gross_subtotal IS NULL OR NEW.gross_discount IS NULL OR NEW.tax_included IS NULL THEN
    PERFORM bar_local.raise_business('TAX_ALLOCATION_UNAVAILABLE','The sale line has no complete tax allocation snapshot.');
  END IF;
  UPDATE bar_local.sales s
     SET gross_subtotal=COALESCE((SELECT sum(sl.gross_subtotal) FROM bar_local.sale_lines sl WHERE sl.sale_id=NEW.sale_id),0),
         gross_discount=COALESCE((SELECT sum(sl.gross_discount) FROM bar_local.sale_lines sl WHERE sl.sale_id=NEW.sale_id),0)
   WHERE s.id=NEW.sale_id;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.accumulate_sale_tax_snapshot() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.accumulate_sale_tax_snapshot() FROM PUBLIC,bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.enforce_sale_discount_capability()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_capabilities text[];
  v_discount numeric(14,2);
  v_max numeric(7,2):=25;
  v_gross numeric(14,2);
  v_percent numeric(9,4);
BEGIN
  v_discount:=COALESCE(NEW.gross_discount,GREATEST(COALESCE(NEW.discount,0),COALESCE(NEW.promotion_discount,0)));
  IF v_discount>0 THEN
    SELECT capabilities INTO v_capabilities FROM bar_local.staff
     WHERE id=NEW.actor_staff_id AND business_id=NEW.business_id AND status='active';
    IF NOT COALESCE('pos.discount'=ANY(v_capabilities),false) THEN
      PERFORM bar_local.raise_business('CAPABILITY_DENIED','This staff member is not authorised to apply a discount or promotion discount.');
    END IF;
    SELECT COALESCE((value #>> '{}')::numeric,25) INTO v_max FROM bar_local.settings WHERE key='discount_max_percent';
    v_gross:=COALESCE(NEW.gross_subtotal,COALESCE(NEW.subtotal,0)+v_discount);
    IF v_gross<=0 OR v_discount>v_gross THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','The saved discount allocation is outside the sale gross amount.');
    END IF;
    v_percent:=(v_discount/v_gross)*100;
    IF v_percent>COALESCE(v_max,25) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED',format('Discount of %s%% exceeds the configured maximum of %s%%.',round(v_percent,2),round(COALESCE(v_max,25),2)));
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.enforce_sale_discount_capability() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.enforce_sale_discount_capability() FROM PUBLIC,bar_local_runtime;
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
CREATE OR REPLACE FUNCTION bar_local.build_receipt(p_sale_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
  SELECT jsonb_build_object(
    'sale_id', s.id, 'receipt_number', s.receipt_number, 'receipt_series', s.receipt_series,
    'business_date', s.business_date, 'status', s.status, 'subtotal', s.subtotal,
    'discount', s.discount, 'tax', s.tax, 'tip', s.tip, 'total', s.total,
    'tax_mode',s.tax_mode,'tax_config_version',s.tax_config_version,
    'gross_subtotal',s.gross_subtotal,'gross_discount',s.gross_discount,
    'promotion_code', s.promotion_code, 'promotion_discount', s.promotion_discount,
    'promotion_snapshot', s.promotion_snapshot,
    'created_at', s.created_at, 'original_sale_id', s.original_sale_id,
    'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'sale_line_id', l.id, 'name', l.name_snapshot, 'sku', l.sku_snapshot,
        'quantity', l.quantity, 'unit_price', l.unit_price, 'line_subtotal', l.line_subtotal,
        'line_discount', l.line_discount, 'line_tax', l.line_tax, 'line_total', l.line_total,
        'tax_included',l.tax_included,'tax_config_version',l.tax_config_version,
        'gross_subtotal',l.gross_subtotal,'gross_discount',l.gross_discount,
        'notes', l.notes, 'modifiers', l.modifier_snapshot, 'recipe_cost', l.recipe_cost,
        'recipe', l.recipe_snapshot, 'promotion_code', l.promotion_code,
        'promotion_discount', l.promotion_discount
      ) ORDER BY l.line_number) FROM bar_local.sale_lines l WHERE l.sale_id = s.id), '[]'::jsonb),
    'tenders', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'method', t.method, 'amount', t.amount, 'tendered', t.tendered,
        'change', t.change_amount, 'reference', t.reference, 'provider_status', t.provider_status
      ) ORDER BY t.id) FROM bar_local.sale_tenders t WHERE t.sale_id = s.id), '[]'::jsonb)
  ) FROM bar_local.sales s WHERE s.id = p_sale_id;
$$;
ALTER FUNCTION bar_local.build_receipt(uuid) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.build_receipt(uuid) SECURITY DEFINER;
ALTER FUNCTION bar_local.build_receipt(uuid) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.build_receipt(uuid) FROM PUBLIC,bar_local_runtime;
ALTER FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) TO bar_local_runtime;
