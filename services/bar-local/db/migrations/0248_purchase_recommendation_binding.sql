-- W04: a purchase order created from a reviewed suggestion may pin each
-- line's expected product version, preferred-supplier row version and unit
-- cost. The wrapper delegates to the existing cmd_purchase_order_create
-- body inside a sub-block; the delegate's FOR SHARE locks on the supplier
-- and products keep those rows stable until commit, so the post-delegate
-- comparison is atomic. Any mismatch raises RECOMMENDATION_STALE, rolling
-- back the delegate's claim, approval consumption and order atomically;
-- the refusal is then recorded durably under the same operation id.
-- Payloads without any expected_* fields keep exact legacy behaviour.

ALTER FUNCTION bar_local.cmd_purchase_order_create(text, uuid, jsonb, text, text)
  RENAME TO cmd_purchase_order_create_before_recommendation_binding;
REVOKE ALL ON FUNCTION bar_local.cmd_purchase_order_create_before_recommendation_binding(text, uuid, jsonb, text, text)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_purchase_order_create(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_payload jsonb := p_envelope->'payload';
  v_result jsonb;
  v_ctx bar_local.session_context;
  v_error jsonb;
  v_code text;
  v_message text;
  v_line jsonb;
  v_total integer := 0;
  v_bound integer := 0;
  v_product_version integer;
  v_product_cost numeric;
  v_pref_version integer;
  v_pref_cost numeric;
  v_has_pref boolean;
  v_current_cost numeric;
BEGIN
  BEGIN
    v_result := bar_local.cmd_purchase_order_create_before_recommendation_binding(
      p_token_hash, p_device_id, p_envelope, p_payload_hash, p_approval_hash);
    IF COALESCE(v_result->>'ok', 'false') = 'true'
       AND COALESCE(v_result->>'replayed', 'false') <> 'true' THEN
      FOR v_line IN SELECT value FROM jsonb_array_elements(COALESCE(v_payload->'lines', '[]'::jsonb))
      LOOP
        v_total := v_total + 1;
        IF v_line ? 'expected_product_version' OR v_line ? 'expected_supplier_item_version' OR v_line ? 'expected_unit_cost' THEN
          v_bound := v_bound + 1;
        END IF;
      END LOOP;
      IF v_bound > 0 AND v_bound < v_total THEN
        PERFORM bar_local.raise_business('RECOMMENDATION_STALE',
          'Some lines were not part of the reviewed suggestion. Review the full list before creating this order.');
      END IF;
      IF v_bound = v_total AND v_total > 0 THEN
        v_ctx := bar_local.current_session(p_token_hash, p_device_id,
          (p_envelope->>'authority_id')::uuid, (p_envelope->>'authority_epoch')::bigint,
          (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
        FOR v_line IN SELECT value FROM jsonb_array_elements(v_payload->'lines')
        LOOP
          SELECT version, unit_cost INTO v_product_version, v_product_cost
            FROM bar_local.products
           WHERE id = (v_line->>'product_id')::uuid AND business_id = v_ctx.business_id;
          IF NOT FOUND THEN
            PERFORM bar_local.raise_business('RECOMMENDATION_STALE',
              'A suggested product changed or disappeared. Review the updated suggestion list.');
          END IF;
          IF (v_line->>'expected_product_version') IS NOT NULL
             AND v_product_version <> (v_line->>'expected_product_version')::integer THEN
            PERFORM bar_local.raise_business('RECOMMENDATION_STALE',
              'A suggested product changed since it was reviewed. Review the updated suggestion list.');
          END IF;
          SELECT version, last_unit_cost, true INTO v_pref_version, v_pref_cost, v_has_pref
            FROM bar_local.supplier_items
           WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
             AND product_id = (v_line->>'product_id')::uuid;
          IF NOT FOUND THEN
            v_has_pref := false;
            v_pref_version := NULL;
            v_pref_cost := NULL;
          END IF;
          IF (v_line->>'expected_supplier_item_version') IS NOT NULL
             AND (NOT v_has_pref OR v_pref_version <> (v_line->>'expected_supplier_item_version')::integer) THEN
            PERFORM bar_local.raise_business('RECOMMENDATION_STALE',
              'A preferred-supplier record changed since it was reviewed. Review the updated suggestion list.');
          END IF;
          IF (v_line->>'expected_unit_cost') IS NOT NULL THEN
            v_current_cost := CASE WHEN v_has_pref THEN v_pref_cost ELSE v_product_cost END;
            IF v_current_cost IS NULL OR v_current_cost <> (v_line->>'expected_unit_cost')::numeric THEN
              PERFORM bar_local.raise_business('RECOMMENDATION_STALE',
                'A unit cost changed since the suggestion was reviewed. Review the updated suggestion list.');
            END IF;
          END IF;
        END LOOP;
      END IF;
    END IF;
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    IF v_code <> 'RECOMMENDATION_STALE' THEN RAISE; END IF;
    v_ctx := bar_local.current_session(p_token_hash, p_device_id,
      (p_envelope->>'authority_id')::uuid, (p_envelope->>'authority_epoch')::bigint,
      (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
    INSERT INTO bar_local.operations
      (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id,
       actor_staff_id, command, payload_hash, payload, status)
    VALUES ((p_envelope->>'operation_id')::uuid,
      (p_envelope->>'authority_id')::uuid, (p_envelope->>'authority_epoch')::bigint,
      v_ctx.business_id, v_ctx.outlet_id, v_ctx.device_id, v_ctx.staff_id,
      p_envelope->>'command', p_payload_hash, v_payload, 'executing')
    ON CONFLICT (operation_id) DO NOTHING;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
  RETURN v_result;
END;
$$;
GRANT EXECUTE ON FUNCTION bar_local.cmd_purchase_order_create(text, uuid, jsonb, text, text) TO bar_local_runtime;
