-- Device-scoped customer-display snapshot feed for the original Customer
-- Display. This is a presentation feed, not a ledger: a live basket carries
-- items only (estimated = true, no money totals), and authoritative totals can
-- only be written from a committed local sale receipt in the same outlet. No
-- client-supplied total is trusted for a committed snapshot.

CREATE TABLE bar_local.customer_display_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  device_id uuid NOT NULL REFERENCES bar_local.devices(id),
  source text NOT NULL CHECK (source IN ('live_basket','committed_sale')),
  estimated boolean NOT NULL DEFAULT true,
  table_name text,
  staff_name text,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal numeric(14,2),
  discount_total numeric(14,2),
  tax_total numeric(14,2),
  tip_total numeric(14,2),
  total numeric(14,2),
  cash_received numeric(14,2),
  change_due numeric(14,2),
  message text,
  sale_id uuid REFERENCES bar_local.sales(id),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE bar_local.customer_display_snapshots OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.customer_display_snapshots FROM PUBLIC, bar_local_runtime;
CREATE INDEX customer_display_snapshots_feed_idx
  ON bar_local.customer_display_snapshots (business_id, outlet_id, device_id, created_at DESC, id DESC);

-- ---------------------------------------------------------------------------
-- customer_display.write
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION bar_local.cmd_customer_display_write(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_source text := COALESCE(NULLIF(v_payload->>'source', ''), 'live_basket');
  v_items jsonb := COALESCE(v_payload->'items', '[]'::jsonb);
  v_item jsonb;
  v_sale_id uuid := NULLIF(v_payload->>'sale_id', '')::uuid;
  v_sale bar_local.sales%ROWTYPE;
  v_table text := NULLIF(btrim(COALESCE(v_payload->>'table_name', '')), '');
  v_staff text := NULLIF(btrim(COALESCE(v_payload->>'staff_name', '')), '');
  v_message text := NULLIF(btrim(COALESCE(v_payload->>'message', '')), '');
  v_cash numeric(14,2) := NULLIF(v_payload->>'cash_received', '')::numeric;
  v_change numeric(14,2) := NULLIF(v_payload->>'change_due', '')::numeric;
  v_subtotal numeric(14,2);
  v_discount numeric(14,2);
  v_tax numeric(14,2);
  v_tip numeric(14,2);
  v_total numeric(14,2);
  v_estimated boolean := true;
  v_row jsonb;
  v_error jsonb;
  v_code text;
  v_message_text text;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.view');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF v_source NOT IN ('live_basket','committed_sale') THEN
      PERFORM bar_local.raise_business('DISPLAY_SOURCE_INVALID', 'The customer display source is not recognised.');
    END IF;
    IF jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) > 200 THEN
      PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID', 'The display item list is not valid.');
    END IF;
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
      IF jsonb_typeof(v_item) <> 'object' OR NULLIF(btrim(COALESCE(v_item->>'item_name', '')), '') IS NULL
         OR COALESCE((v_item->>'quantity')::numeric, 0) <= 0 THEN
        PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID', 'A display item is incomplete. Refresh the Till before continuing.');
      END IF;
    END LOOP;
    IF v_cash IS NOT NULL AND v_cash < 0 OR v_change IS NOT NULL AND v_change < 0 THEN
      PERFORM bar_local.raise_business('DISPLAY_TOTALS_INVALID', 'Display cash values cannot be negative.');
    END IF;

    IF v_source = 'committed_sale' THEN
      IF v_sale_id IS NULL THEN
        PERFORM bar_local.raise_business('DISPLAY_SOURCE_INVALID', 'A committed sale is required before showing authoritative totals.');
      END IF;
      SELECT * INTO v_sale FROM bar_local.sales
       WHERE id = v_sale_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
         AND status = 'completed';
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('DISPLAY_SOURCE_INVALID', 'The sale is not a committed sale in this outlet. No totals were shown.');
      END IF;
      -- Totals come only from the committed receipt, never from the payload.
      v_subtotal := v_sale.subtotal;
      v_discount := v_sale.discount;
      v_tax := v_sale.tax;
      v_tip := v_sale.tip;
      v_total := v_sale.total;
      v_estimated := false;
    ELSE
      -- A live basket is a preview. It carries items, but no authoritative
      -- money totals may be published from it.
      v_subtotal := NULL;
      v_discount := NULL;
      v_tax := NULL;
      v_tip := NULL;
      v_total := NULL;
      v_cash := NULL;
      v_change := NULL;
      v_message := NULL;
      v_sale_id := NULL;
      v_estimated := true;
    END IF;

    INSERT INTO bar_local.customer_display_snapshots (business_id, outlet_id, device_id, source, estimated,
      table_name, staff_name, items, subtotal, discount_total, tax_total, tip_total, total,
      cash_received, change_due, message, sale_id, operation_id)
    VALUES (v_ctx.business_id, v_ctx.outlet_id, v_ctx.device_id, v_source, v_estimated,
      v_table, v_staff, v_items, v_subtotal, v_discount, v_tax, v_tip, v_total,
      v_cash, v_change, v_message, v_sale_id, (p_envelope->>'operation_id')::uuid)
    RETURNING to_jsonb(customer_display_snapshots.*) INTO v_row;
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'customer_display.written', (p_envelope->>'operation_id')::uuid, NULL, v_row);
    v_row := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_row, v_row, NULL, bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_row, 'result', v_row);
  EXCEPTION
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message_text = MESSAGE_TEXT;
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message_text);
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_customer_display_write(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_customer_display_write(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_customer_display_write(text,uuid,jsonb,text,text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_customer_display_write(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_customer_display_write(text,uuid,jsonb,text,text) TO bar_local_runtime;

INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_customer_display_write')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Query: pos.customer_display
-- ---------------------------------------------------------------------------

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_displays;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_displays(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  v_outlet uuid;
  v_watermark bigint;
  v_scope jsonb;
  v_as_of text;
  v_device uuid;
  v_data jsonb;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
BEGIN
  IF p_query IS DISTINCT FROM 'pos.customer_display' THEN
    RETURN bar_local.query_dispatch_before_displays(p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
  END IF;
  c := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities, 'pos.view');
  v_outlet := bar_local.query_outlet(c, v_filters);
  v_device := COALESCE(NULLIF(v_filters->>'device_id', '')::uuid, c.device_id);
  IF v_device <> c.device_id THEN
    PERFORM bar_local.raise_business('DEVICE_SCOPE_MISMATCH', 'A display may only read its own device snapshot.');
  END IF;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope := jsonb_build_object('business_id', c.business_id, 'outlet_id', v_outlet,
    'actor_staff_id', c.staff_id, 'role', c.role, 'device_id', v_device);

  SELECT jsonb_build_object(
      'id', s.id, 'source', s.source, 'estimated', s.estimated,
      'table_name', s.table_name, 'staff_name', s.staff_name, 'items', s.items,
      'subtotal', CASE WHEN s.subtotal IS NULL THEN NULL ELSE s.subtotal::text END,
      'discount_total', CASE WHEN s.discount_total IS NULL THEN NULL ELSE s.discount_total::text END,
      'tax_total', CASE WHEN s.tax_total IS NULL THEN NULL ELSE s.tax_total::text END,
      'tip_total', CASE WHEN s.tip_total IS NULL THEN NULL ELSE s.tip_total::text END,
      'total', CASE WHEN s.total IS NULL THEN NULL ELSE s.total::text END,
      'cash_received', CASE WHEN s.cash_received IS NULL THEN NULL ELSE s.cash_received::text END,
      'change_due', CASE WHEN s.change_due IS NULL THEN NULL ELSE s.change_due::text END,
      'message', s.message, 'sale_id', s.sale_id, 'created_at', s.created_at
    ) INTO v_data
    FROM bar_local.customer_display_snapshots s
   WHERE s.business_id = c.business_id AND s.outlet_id = v_outlet AND s.device_id = v_device
   ORDER BY s.created_at DESC, s.id DESC LIMIT 1;

  RETURN jsonb_build_object('data', COALESCE(v_data, 'null'::jsonb),
    'pagination', jsonb_build_object('next_cursor', NULL, 'has_more', false),
    'snapshot_watermark', COALESCE(v_watermark, 0), 'scope', v_scope, 'as_of', v_as_of,
    'complete', true, 'unavailable', '[]'::jsonb);
END;
$$;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
