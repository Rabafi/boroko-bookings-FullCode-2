-- Enforce the Stock Pro entitlement at the local database boundary for recipes.
-- Keep operation replay ahead of the entitlement check so a committed command
-- remains safely recoverable if access changes after an uncertain reply.
CREATE OR REPLACE FUNCTION bar_local.cmd_catalogue_recipe_set(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_product_id uuid := NULLIF(v_payload->>'product_id', '')::uuid;
  v_recipe bar_local.product_recipes%ROWTYPE;
  v_has_recipe boolean := false;
  v_removed boolean := false;
  v_expected integer;
  v_lines jsonb := COALESCE(v_payload->'lines', '[]'::jsonb);
  v_line jsonb;
  v_ingredient uuid;
  v_quantity numeric(18,6);
  v_unit_cost numeric(14,2);
  v_seen uuid[] := ARRAY[]::uuid[];
  v_line_no integer := 0;
  v_catalogue bigint;
  v_result jsonb;
  v_result_lines jsonb;
  v_cost numeric(18,6);
  v_code_error text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.menu_manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    PERFORM bar_local.assert_feature('inventory_advanced');
    IF v_product_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM bar_local.products WHERE id = v_product_id AND business_id = v_ctx.business_id
    ) THEN
      PERFORM bar_local.raise_business('PRODUCT_NOT_FOUND', 'The product was not found in this business.');
    END IF;
    IF jsonb_typeof(v_lines) IS DISTINCT FROM 'array' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Recipe lines must be an array.');
    END IF;

    SELECT * INTO v_recipe FROM bar_local.product_recipes
     WHERE business_id = v_ctx.business_id AND product_id = v_product_id FOR UPDATE;
    v_has_recipe := FOUND;
    v_expected := NULLIF(v_payload->>'expected_version', '')::integer;
    IF v_has_recipe THEN
      IF v_expected IS NULL OR v_expected <> v_recipe.version THEN
        PERFORM bar_local.raise_business('RECIPE_VERSION_CONFLICT', 'The recipe changed on another device. Refresh before saving.');
      END IF;
    ELSIF v_expected IS NOT NULL AND v_expected <> 0 THEN
      PERFORM bar_local.raise_business('RECIPE_VERSION_CONFLICT', 'No recipe exists with that version. Refresh before saving.');
    END IF;

    IF jsonb_array_length(v_lines) = 0 THEN
      IF NOT v_has_recipe THEN
        PERFORM bar_local.raise_business('RECIPE_NOT_FOUND', 'No recipe exists for this product.');
      END IF;
      DELETE FROM bar_local.product_recipes WHERE id = v_recipe.id;
      v_removed := true;
      v_recipe.id := NULL;
      v_recipe.version := 0;
    ELSE
      FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)
      LOOP
        v_ingredient := COALESCE(NULLIF(v_line->>'ingredient_product_id', '')::uuid, NULLIF(v_line->>'product_id', '')::uuid);
        v_quantity := (v_line->>'quantity')::numeric;
        v_unit_cost := COALESCE((v_line->>'unit_cost')::numeric, 0);
        IF v_ingredient IS NULL OR v_ingredient = v_product_id THEN
          PERFORM bar_local.raise_business('RECIPE_INVALID', 'A recipe ingredient must be a different product.');
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM bar_local.products
           WHERE id = v_ingredient AND business_id = v_ctx.business_id AND active
        ) THEN
          PERFORM bar_local.raise_business('RECIPE_INGREDIENT_UNAVAILABLE', 'A recipe ingredient is not active in this business.');
        END IF;
        IF v_quantity IS NULL OR v_quantity <= 0 THEN
          PERFORM bar_local.raise_business('RECIPE_INVALID', 'Recipe ingredient quantities must be greater than zero.');
        END IF;
        IF v_unit_cost < 0 THEN
          PERFORM bar_local.raise_business('RECIPE_INVALID', 'Recipe ingredient unit cost cannot be negative.');
        END IF;
        IF v_ingredient = ANY(v_seen) THEN
          PERFORM bar_local.raise_business('RECIPE_INVALID', 'A recipe can only contain one line per ingredient.');
        END IF;
        v_seen := v_seen || v_ingredient;
      END LOOP;

      IF v_has_recipe THEN
        UPDATE bar_local.product_recipes
           SET version = version + 1, updated_by = v_ctx.staff_id, updated_at = now(),
               updated_operation_id = (p_envelope->>'operation_id')::uuid
         WHERE id = v_recipe.id
        RETURNING * INTO v_recipe;
        DELETE FROM bar_local.product_recipe_lines WHERE recipe_id = v_recipe.id;
      ELSE
        INSERT INTO bar_local.product_recipes
          (business_id, product_id, created_by, updated_by, created_operation_id, updated_operation_id)
        VALUES
          (v_ctx.business_id, v_product_id, v_ctx.staff_id, v_ctx.staff_id,
           (p_envelope->>'operation_id')::uuid, (p_envelope->>'operation_id')::uuid)
        RETURNING * INTO v_recipe;
      END IF;

      v_line_no := 0;
      FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)
      LOOP
        v_line_no := v_line_no + 1;
        v_ingredient := COALESCE(NULLIF(v_line->>'ingredient_product_id', '')::uuid, NULLIF(v_line->>'product_id', '')::uuid);
        INSERT INTO bar_local.product_recipe_lines
          (recipe_id, line_number, ingredient_product_id, quantity, unit_cost)
        VALUES
          (v_recipe.id, v_line_no, v_ingredient, (v_line->>'quantity')::numeric,
           COALESCE((v_line->>'unit_cost')::numeric, 0));
      END LOOP;
    END IF;

    UPDATE bar_local.authority SET catalogue_version = catalogue_version + 1
     WHERE singleton RETURNING catalogue_version INTO v_catalogue;
    IF v_removed THEN
      v_result_lines := '[]'::jsonb;
      v_cost := 0;
    ELSE
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'ingredient_product_id', rl.ingredient_product_id, 'name', p.name, 'sku', p.sku,
               'quantity', rl.quantity, 'unit_cost', rl.unit_cost,
               'line_cost', round(rl.quantity * rl.unit_cost, 6)
             ) ORDER BY rl.line_number), '[]'::jsonb),
             COALESCE(sum(rl.quantity * rl.unit_cost), 0)
        INTO v_result_lines, v_cost
        FROM bar_local.product_recipe_lines rl
        JOIN bar_local.products p ON p.id = rl.ingredient_product_id
       WHERE rl.recipe_id = v_recipe.id;
    END IF;
    v_result := jsonb_build_object(
      'product_id', v_product_id, 'recipe_id', v_recipe.id, 'version', v_recipe.version,
      'removed', v_removed, 'lines', v_result_lines, 'cost', v_cost,
      'catalogue_version', v_catalogue
    );
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'catalogue.recipe.set', (p_envelope->>'operation_id')::uuid, NULL, v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result, jsonb_build_array(jsonb_build_object('event_type','catalogue.recipe.set','payload',v_result)),
      bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code_error = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code_error, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_catalogue_recipe_set(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_catalogue_recipe_set(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_catalogue_recipe_set(text,uuid,jsonb,text,text) TO bar_local_runtime;
