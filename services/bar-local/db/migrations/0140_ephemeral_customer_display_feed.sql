-- Live customer-display baskets are replaceable presentation state, not
-- durable business operations. Keep committed sale snapshots on the existing
-- operation-backed table and expose the newest live or committed state through
-- the original scoped read contract.

CREATE TABLE bar_local.customer_display_live_state (
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  device_id uuid NOT NULL REFERENCES bar_local.devices(id),
  display_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  table_name text,
  staff_name text,
  items jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(items) = 'array'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (business_id, outlet_id, device_id)
);
ALTER TABLE bar_local.customer_display_live_state OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.customer_display_live_state FROM PUBLIC, bar_local_runtime;

-- Preserve the currently displayed preview across migration without rewriting
-- old operation/audit rows. Only the latest historical live basket per device
-- becomes the bounded live row; committed snapshots remain in their original
-- immutable table.
INSERT INTO bar_local.customer_display_live_state (
  business_id, outlet_id, device_id, display_id, table_name, staff_name, items, updated_at
)
SELECT DISTINCT ON (s.business_id, s.outlet_id, s.device_id)
  s.business_id, s.outlet_id, s.device_id, s.id, s.table_name, s.staff_name, s.items, s.created_at
FROM bar_local.customer_display_snapshots s
WHERE s.source = 'live_basket'
ORDER BY s.business_id, s.outlet_id, s.device_id, s.created_at DESC, s.id DESC
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- customer_display.write: ephemeral live path, durable committed-sale path
-- ---------------------------------------------------------------------------

ALTER FUNCTION bar_local.cmd_customer_display_write(text,uuid,jsonb,text,text)
  RENAME TO cmd_customer_display_write_before_ephemeral;
REVOKE ALL ON FUNCTION bar_local.cmd_customer_display_write_before_ephemeral(text,uuid,jsonb,text,text)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.cmd_customer_display_write(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_payload jsonb := p_envelope->'payload';
  v_source text := COALESCE(NULLIF(v_payload->>'source', ''), 'live_basket');
  v_ctx bar_local.session_context;
  v_items jsonb := COALESCE(v_payload->'items', '[]'::jsonb);
  v_clean_items jsonb := '[]'::jsonb;
  v_item jsonb;
  v_clean_item jsonb;
  v_item_name text;
  v_item_notes text;
  v_quantity numeric;
  v_unit_price numeric;
  v_table text := NULLIF(btrim(COALESCE(v_payload->>'table_name', '')), '');
  v_staff text := NULLIF(btrim(COALESCE(v_payload->>'staff_name', '')), '');
  v_display_id uuid;
  v_updated_at timestamptz;
  v_result jsonb;
  v_error jsonb;
  v_code text;
  v_message text;
BEGIN
  -- Keep the existing exact-sale operation and receipt behavior verbatim.
  -- Unknown sources also reach it so its existing durable refusal remains.
  IF v_source <> 'live_basket' THEN
    RETURN bar_local.cmd_customer_display_write_before_ephemeral(
      p_token_hash, p_device_id, p_envelope, p_payload_hash, p_approval_hash);
  END IF;

  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.view');
  BEGIN
    IF jsonb_typeof(v_payload) IS DISTINCT FROM 'object' THEN
      PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID', 'The live display update is not valid.');
    END IF;
    IF jsonb_typeof(v_items) IS DISTINCT FROM 'array' THEN
      PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID', 'The display item list is not valid.');
    END IF;
    IF jsonb_array_length(v_items) > 200 OR octet_length(v_items::text) > 262144 THEN
      PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID', 'The display item list is too large. Refresh the Till before continuing.');
    END IF;
    IF COALESCE(length(v_table), 0) > 120 OR COALESCE(length(v_staff), 0) > 120
       OR COALESCE(v_table, '') ~ '[[:cntrl:]]' OR COALESCE(v_staff, '') ~ '[[:cntrl:]]' THEN
      PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID', 'The display table or staff label is not valid.');
    END IF;

    FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)
    LOOP
      IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN
        PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID', 'A display item is not valid.');
      END IF;
      v_item_name := NULLIF(btrim(v_item->>'item_name'), '');
      IF jsonb_typeof(v_item->'item_name') IS DISTINCT FROM 'string'
         OR v_item_name IS NULL OR length(v_item_name) > 180 OR v_item_name ~ '[[:cntrl:]]' THEN
        PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID', 'A display item name is incomplete or too long.');
      END IF;
      IF jsonb_typeof(v_item->'quantity') IS DISTINCT FROM 'number'
         OR (v_item->>'quantity') !~ '^[0-9]{1,12}([.][0-9]{1,6})?$' THEN
        PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID', 'A display item quantity is not valid.');
      END IF;
      v_quantity := (v_item->>'quantity')::numeric;
      IF v_quantity <= 0 OR v_quantity > 999999999999 THEN
        PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID', 'A display item quantity must be greater than zero.');
      END IF;

      v_clean_item := jsonb_build_object('item_name', v_item_name, 'quantity', v_quantity);
      IF v_item ? 'unit_price' AND jsonb_typeof(v_item->'unit_price') <> 'null' THEN
        IF jsonb_typeof(v_item->'unit_price') IS DISTINCT FROM 'number'
           OR (v_item->>'unit_price') !~ '^[0-9]{1,12}([.][0-9]{1,6})?$' THEN
          PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID', 'A display item price is not valid.');
        END IF;
        v_unit_price := (v_item->>'unit_price')::numeric;
        IF v_unit_price < 0 OR v_unit_price > 999999999999 THEN
          PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID', 'A display item price is outside its supported range.');
        END IF;
        v_clean_item := v_clean_item || jsonb_build_object('unit_price', v_unit_price);
      END IF;
      IF v_item ? 'modifiers' AND jsonb_typeof(v_item->'modifiers') <> 'null' THEN
        IF jsonb_typeof(v_item->'modifiers') IS DISTINCT FROM 'array' THEN
          PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID', 'The display modifiers are not valid.');
        END IF;
        IF jsonb_array_length(v_item->'modifiers') > 40 OR octet_length((v_item->'modifiers')::text) > 8192 THEN
          PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID', 'The display modifiers are not valid.');
        END IF;
        v_clean_item := v_clean_item || jsonb_build_object('modifiers', v_item->'modifiers');
      ELSE
        v_clean_item := v_clean_item || jsonb_build_object('modifiers', '[]'::jsonb);
      END IF;
      IF v_item ? 'item_notes' AND jsonb_typeof(v_item->'item_notes') <> 'null' THEN
        IF jsonb_typeof(v_item->'item_notes') IS DISTINCT FROM 'string'
           OR length(v_item->>'item_notes') > 500 THEN
          PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID', 'A display item note is too long or invalid.');
        END IF;
        v_item_notes := v_item->>'item_notes';
        v_clean_item := v_clean_item || jsonb_build_object('item_notes', v_item_notes);
      END IF;
      v_clean_items := v_clean_items || jsonb_build_array(v_clean_item);
    END LOOP;

    INSERT INTO bar_local.customer_display_live_state (
      business_id, outlet_id, device_id, display_id, table_name, staff_name, items, updated_at
    ) VALUES (
      v_ctx.business_id, v_ctx.outlet_id, v_ctx.device_id, gen_random_uuid(), v_table, v_staff, v_clean_items, clock_timestamp()
    )
    ON CONFLICT (business_id, outlet_id, device_id) DO UPDATE SET
      display_id = EXCLUDED.display_id,
      table_name = EXCLUDED.table_name,
      staff_name = EXCLUDED.staff_name,
      items = EXCLUDED.items,
      updated_at = EXCLUDED.updated_at
    RETURNING display_id, updated_at INTO v_display_id, v_updated_at;

    v_result := jsonb_build_object(
      'authority_id', (p_envelope->>'authority_id')::uuid,
      'authority_epoch', (p_envelope->>'authority_epoch')::bigint,
      'business_id', v_ctx.business_id, 'outlet_id', v_ctx.outlet_id, 'device_id', v_ctx.device_id,
      'display_id', v_display_id,
      'updated_at', to_char(v_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    );
    RETURN jsonb_build_object('ok', true, 'outcome', 'presentation_updated', 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := jsonb_build_object('code', v_code, 'message', v_message,
      'retry_same_operation', false, 'requires_manager', false);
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
-- Query: pos.customer_display (latest live preview or committed receipt)
-- ---------------------------------------------------------------------------

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_ephemeral_customer_display;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_ephemeral_customer_display(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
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
    RETURN bar_local.query_dispatch_before_ephemeral_customer_display(
      p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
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
      'id', d.display_id, 'source', d.source, 'estimated', d.estimated,
      'table_name', d.table_name, 'staff_name', d.staff_name, 'items', d.items,
      'subtotal', CASE WHEN d.subtotal IS NULL THEN NULL ELSE d.subtotal::text END,
      'discount_total', CASE WHEN d.discount_total IS NULL THEN NULL ELSE d.discount_total::text END,
      'tax_total', CASE WHEN d.tax_total IS NULL THEN NULL ELSE d.tax_total::text END,
      'tip_total', CASE WHEN d.tip_total IS NULL THEN NULL ELSE d.tip_total::text END,
      'total', CASE WHEN d.total IS NULL THEN NULL ELSE d.total::text END,
      'cash_received', CASE WHEN d.cash_received IS NULL THEN NULL ELSE d.cash_received::text END,
      'change_due', CASE WHEN d.change_due IS NULL THEN NULL ELSE d.change_due::text END,
      'message', d.message, 'sale_id', d.sale_id, 'created_at', d.created_at
    ) INTO v_data
    FROM (
      SELECT s.id AS display_id, s.source, s.estimated, s.table_name, s.staff_name, s.items,
        s.subtotal, s.discount_total, s.tax_total, s.tip_total, s.total, s.cash_received,
        s.change_due, s.message, s.sale_id, s.created_at, 1 AS source_priority
      FROM bar_local.customer_display_snapshots s
      WHERE s.business_id = c.business_id AND s.outlet_id = v_outlet AND s.device_id = v_device
        AND s.source = 'committed_sale'
      UNION ALL
      SELECT live.display_id, 'live_basket'::text, true, live.table_name, live.staff_name, live.items,
        NULL::numeric(14,2), NULL::numeric(14,2), NULL::numeric(14,2), NULL::numeric(14,2),
        NULL::numeric(14,2), NULL::numeric(14,2), NULL::numeric(14,2), NULL::text, NULL::uuid,
        live.updated_at, 0 AS source_priority
      FROM bar_local.customer_display_live_state live
      WHERE live.business_id = c.business_id AND live.outlet_id = v_outlet AND live.device_id = v_device
    ) d
   ORDER BY d.created_at DESC, d.source_priority DESC, d.display_id DESC
   LIMIT 1;

  RETURN jsonb_build_object('data', COALESCE(v_data, 'null'::jsonb),
    'pagination', jsonb_build_object('next_cursor', NULL, 'has_more', false),
    'snapshot_watermark', COALESCE(v_watermark, 0), 'scope', v_scope, 'as_of', v_as_of,
    'complete', true, 'unavailable', '[]'::jsonb);
END;
$$;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
