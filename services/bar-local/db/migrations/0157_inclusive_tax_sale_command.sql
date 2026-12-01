CREATE OR REPLACE FUNCTION bar_local.assign_sale_tax_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_original bar_local.sales%ROWTYPE;
  v_inclusive boolean;
  v_version integer;
BEGIN
  IF NEW.original_sale_id IS NOT NULL THEN
    SELECT * INTO v_original FROM bar_local.sales WHERE id=NEW.original_sale_id FOR SHARE;
    IF NOT FOUND OR v_original.tax_mode='unknown' THEN
      PERFORM bar_local.raise_business('TAX_ALLOCATION_UNAVAILABLE','The original sale tax allocation is unverified. Ask a manager to reconcile it before posting a return or correction.');
    END IF;
    NEW.tax_mode:=v_original.tax_mode;
    NEW.tax_config_version:=v_original.tax_config_version;
    NEW.gross_subtotal:=COALESCE(NEW.gross_subtotal,0);
    NEW.gross_discount:=COALESCE(NEW.gross_discount,0);
    RETURN NEW;
  END IF;
  SELECT CASE WHEN jsonb_typeof(value)='boolean' THEN (value #>> '{}')::boolean END,version
    INTO v_inclusive,v_version FROM bar_local.settings WHERE key='tax_inclusive';
  IF v_inclusive IS NULL OR v_version IS NULL OR v_version<1 THEN
    PERFORM bar_local.raise_business('LOCAL_CONFIGURATION_UNAVAILABLE','The tax mode could not be verified. Refresh local Settings before posting a sale.');
  END IF;
  NEW.tax_mode:=CASE WHEN v_inclusive THEN 'inclusive' ELSE 'exclusive' END;
  NEW.tax_config_version:=v_version;
  NEW.gross_subtotal:=COALESCE(NEW.gross_subtotal,0);
  NEW.gross_discount:=COALESCE(NEW.gross_discount,0);
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.assign_sale_tax_snapshot() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.assign_sale_tax_snapshot() FROM PUBLIC,bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.assign_sale_line_tax_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_sale bar_local.sales%ROWTYPE;
  v_original bar_local.sale_lines%ROWTYPE;
  v_returned_qty numeric(14,3):=0;
  v_returned_discount numeric(14,2):=0;
  v_next_qty numeric(14,3);
BEGIN
  SELECT * INTO v_sale FROM bar_local.sales WHERE id=NEW.sale_id FOR SHARE;
  IF NOT FOUND OR v_sale.tax_mode='unknown'
     OR (v_sale.tax_mode='inclusive' AND v_sale.tax_config_version IS NULL) THEN
    PERFORM bar_local.raise_business('TAX_ALLOCATION_UNAVAILABLE','The sale tax configuration is unverified. No sale line was posted.');
  END IF;
  IF v_sale.original_sale_id IS NOT NULL THEN
    SELECT * INTO v_original FROM bar_local.sale_lines WHERE id=NEW.original_sale_line_id FOR SHARE;
    IF NOT FOUND OR v_original.tax_included IS NULL OR v_original.gross_subtotal IS NULL
       OR v_original.gross_discount IS NULL THEN
      PERFORM bar_local.raise_business('TAX_ALLOCATION_UNAVAILABLE','The original line tax allocation is unverified. Reconcile it before returning this item.');
    END IF;
    NEW.tax_included:=v_original.tax_included;
    NEW.tax_config_version:=v_original.tax_config_version;
    IF NEW.tax_included THEN
      SELECT COALESCE(sum(-sl.quantity),0),COALESCE(sum(-sl.gross_discount),0)
        INTO v_returned_qty,v_returned_discount
        FROM bar_local.sale_lines sl WHERE sl.original_sale_line_id=v_original.id;
      v_next_qty:=v_returned_qty+(-NEW.quantity);
      IF v_next_qty>v_original.quantity THEN
        PERFORM bar_local.raise_business('RETURN_QUANTITY_EXCEEDED','The returned quantity exceeds the remaining saved sale line.');
      END IF;
      NEW.gross_discount:=CASE WHEN v_next_qty=v_original.quantity
        THEN -(v_original.gross_discount-v_returned_discount)
        ELSE -round(v_original.gross_discount*((-NEW.quantity)/v_original.quantity),2) END;
      -- The stored return total is the exact saved customer amount. Derive
      -- this returned gross price from it and the cumulative saved discount
      -- so penny rounding cannot make gross less discount disagree with due.
      NEW.gross_subtotal:=NEW.line_total+NEW.gross_discount;
    ELSE
      NEW.gross_subtotal:=NEW.line_subtotal;
      NEW.gross_discount:=NEW.line_discount;
    END IF;
    RETURN NEW;
  END IF;
  NEW.tax_included:=(v_sale.tax_mode='inclusive');
  NEW.tax_config_version:=v_sale.tax_config_version;
  IF NEW.tax_included THEN
    NEW.gross_subtotal:=COALESCE(NEW.gross_subtotal,round(NEW.unit_price * abs(NEW.quantity),2));
    NEW.gross_discount:=COALESCE(NEW.gross_discount,NEW.gross_subtotal-NEW.line_total);
  ELSE
    NEW.gross_subtotal:=COALESCE(NEW.gross_subtotal,NEW.line_subtotal);
    NEW.gross_discount:=COALESCE(NEW.gross_discount,NEW.line_discount);
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.assign_sale_line_tax_snapshot() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.assign_sale_line_tax_snapshot() FROM PUBLIC,bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.assign_tab_line_tax_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_inclusive boolean;
  v_version integer;
  v_allocation jsonb;
BEGIN
  SELECT CASE WHEN jsonb_typeof(value)='boolean' THEN (value #>> '{}')::boolean END,version
    INTO v_inclusive,v_version FROM bar_local.settings WHERE key='tax_inclusive';
  IF v_inclusive IS NULL OR v_version IS NULL OR v_version<1 THEN
    PERFORM bar_local.raise_business('LOCAL_CONFIGURATION_UNAVAILABLE','The tax mode could not be verified. Refresh before adding this tab line.');
  END IF;
  IF EXISTS (SELECT 1 FROM bar_local.tab_lines tl WHERE tl.tab_id=NEW.tab_id AND tl.status='open'
      AND tl.tax_included IS DISTINCT FROM v_inclusive) THEN
    PERFORM bar_local.raise_business('OPEN_TAB_TAX_MODE_CHANGE','The price mode changed while this tab was being updated. Refresh it before adding more lines.');
  END IF;
  IF v_inclusive THEN
    v_allocation:=bar_local.allocate_tax_snapshot(NEW.line_subtotal,0,NEW.tax_rate,true,v_version);
    NEW.tax_included:=true;
    NEW.tax_config_version:=v_version;
    NEW.gross_subtotal:=(v_allocation->>'gross_subtotal')::numeric;
    NEW.gross_discount:=0;
    NEW.line_subtotal:=(v_allocation->>'net_subtotal')::numeric;
    NEW.line_tax:=(v_allocation->>'tax')::numeric;
    NEW.line_total:=(v_allocation->>'total')::numeric;
  ELSE
    NEW.tax_included:=false;
    NEW.tax_config_version:=v_version;
    NEW.gross_subtotal:=NEW.line_subtotal;
    NEW.gross_discount:=0;
    NEW.line_total:=round(NEW.line_subtotal+NEW.line_tax,2);
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.assign_tab_line_tax_snapshot() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.assign_tab_line_tax_snapshot() FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.apply_saved_tax_snapshot_to_lines(p_lines jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_result jsonb:='[]'::jsonb;
  v_line jsonb;
  v_allocation jsonb;
  v_basis numeric(14,2);
  v_discount numeric(14,2);
BEGIN
  IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The saved tab tax allocation is unavailable. Refresh the tab before settlement.');
  END IF;
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines)
  LOOP
    IF jsonb_typeof(v_line->'tax_included') IS DISTINCT FROM 'boolean'
       OR COALESCE((v_line->>'tax_config_version')::integer,0)<1 THEN
      PERFORM bar_local.raise_business('TAX_ALLOCATION_UNAVAILABLE','A tab line has no verified tax snapshot. Do not settle this tab until its saved price is reconciled.');
    END IF;
    v_basis:=(v_line->>'gross_subtotal')::numeric;
    v_discount:=(v_line->>'line_discount')::numeric;
    IF (v_line->>'tax_included')::boolean THEN
      v_allocation:=bar_local.allocate_tax_snapshot(v_basis,v_discount,(v_line->>'tax_rate')::numeric,true,(v_line->>'tax_config_version')::integer);
      v_line:=v_line || jsonb_build_object(
        'gross_subtotal',v_basis::text,'gross_discount',v_discount::text,
        'line_subtotal',(v_allocation->>'net_subtotal')::numeric,
        'line_discount',(v_allocation->>'net_discount')::numeric,
        'line_tax',(v_allocation->>'tax')::numeric,'line_total',(v_allocation->>'total')::numeric);
    ELSE
      v_line:=v_line || jsonb_build_object(
        'gross_subtotal',v_basis::text,'gross_discount',v_discount::text,
        'line_total',round((v_line->>'line_subtotal')::numeric-v_discount+(v_line->>'line_tax')::numeric,2));
    END IF;
    v_result:=v_result||jsonb_build_array(v_line);
  END LOOP;
  RETURN v_result;
END;
$$;
ALTER FUNCTION bar_local.apply_saved_tax_snapshot_to_lines(jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.apply_saved_tax_snapshot_to_lines(jsonb) FROM PUBLIC,bar_local_runtime;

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
ALTER FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) TO bar_local_runtime;
