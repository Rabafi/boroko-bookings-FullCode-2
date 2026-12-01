-- Convert the existing price/promotion allocator's displayed-price amounts to
-- immutable net/tax/gross line snapshots. Combo/modifier price deltas are
-- already included by price_and_deplete_items, so they use the same allocation.
CREATE FUNCTION bar_local.apply_tax_snapshot_to_lines(p_lines jsonb,p_tax_included boolean,p_config_version integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_result jsonb := '[]'::jsonb;
  v_line jsonb;
  v_allocation jsonb;
  v_gross numeric(14,2);
  v_discount numeric(14,2);
BEGIN
  IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR p_config_version IS NULL OR p_config_version < 1 THEN
    PERFORM bar_local.raise_business('LOCAL_CONFIGURATION_UNAVAILABLE','The saved tax configuration version is unavailable. Refresh the Till before taking payment.');
  END IF;
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines)
  LOOP
    v_gross := (v_line->>'line_subtotal')::numeric;
    v_discount := (v_line->>'line_discount')::numeric;
    IF p_tax_included THEN
      v_allocation := bar_local.allocate_tax_snapshot(v_gross,v_discount,(v_line->>'tax_rate')::numeric,true,p_config_version);
      v_line := v_line || jsonb_build_object(
        'tax_included',true,'tax_config_version',p_config_version,
        'gross_subtotal',v_gross::text,'gross_discount',v_discount::text,
        'line_subtotal',(v_allocation->>'net_subtotal')::numeric,
        'line_discount',(v_allocation->>'net_discount')::numeric,
        'line_tax',(v_allocation->>'tax')::numeric,
        'line_total',(v_allocation->>'total')::numeric
      );
    ELSE
      v_line := v_line || jsonb_build_object(
        'tax_included',false,'tax_config_version',p_config_version,
        'gross_subtotal',v_gross::text,'gross_discount',v_discount::text,
        'line_total',round(v_gross-v_discount+(v_line->>'line_tax')::numeric,2)
      );
    END IF;
    v_result := v_result || jsonb_build_array(v_line);
  END LOOP;
  RETURN v_result;
END;
$$;
ALTER FUNCTION bar_local.apply_tax_snapshot_to_lines(jsonb,boolean,integer) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.apply_tax_snapshot_to_lines(jsonb,boolean,integer) FROM PUBLIC,bar_local_runtime;
CREATE OR REPLACE FUNCTION bar_local.calculate_sale_quote(
  p_ctx bar_local.session_context,
  p_shift_id uuid,
  p_items jsonb,
  p_promotion_id uuid,
  p_tip numeric DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_shift bar_local.shifts%ROWTYPE;
  v_lines jsonb := '[]'::jsonb;
  v_line jsonb;
  v_promo_code text;
  v_promotion_result jsonb;
  v_promotion jsonb;
  v_promotion_discount numeric(14,2) := 0;
  v_subtotal numeric(14,2) := 0;
  v_gross_subtotal numeric(14,2) := 0;
  v_gross_discount numeric(14,2) := 0;
  v_net_discount numeric(14,2) := 0;
  v_allocation jsonb;
  v_tax numeric(14,2) := 0;
  v_discount numeric(14,2) := 0;
  v_total numeric(14,2) := 0;
  v_tax_inclusive boolean;
  v_tax_inclusive_version integer;
  v_default_tax_rate numeric(7,4);
  v_default_tax_version integer;
  v_products jsonb := '[]'::jsonb;
  v_modifiers jsonb := '[]'::jsonb;
  v_combos jsonb := '[]'::jsonb;
  v_stock jsonb := '[]'::jsonb;
  v_quote_basis jsonb;
  v_quote_hash text;
  v_snapshot_watermark bigint;
BEGIN
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A local sale quote requires sale items in a list.');
  END IF;
  IF jsonb_array_length(p_items) < 1 OR jsonb_array_length(p_items) > 50 THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A local sale quote requires between one and fifty sale lines.');
  END IF;
  IF p_tip IS NULL OR p_tip < 0 OR p_tip <> round(p_tip, 2) THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The tip must be a non-negative amount in whole cents.');
  END IF;

  PERFORM bar_local.assert_capability(p_ctx.capabilities, 'pos.manage');
  v_shift := bar_local.require_open_shift(p_ctx.business_id, p_ctx.outlet_id, p_shift_id, p_ctx.staff_id, true);


  SELECT (value #>> '{}')::boolean, version INTO v_tax_inclusive, v_tax_inclusive_version
    FROM bar_local.settings WHERE key='tax_inclusive' FOR SHARE;
  SELECT (value #>> '{}')::numeric, version INTO v_default_tax_rate, v_default_tax_version
    FROM bar_local.settings WHERE key='default_tax_rate' FOR SHARE;
  IF v_tax_inclusive IS NULL OR v_tax_inclusive_version IS NULL
     OR v_default_tax_rate IS NULL OR v_default_tax_version IS NULL
     OR v_default_tax_rate < 0 OR v_default_tax_rate > 1 THEN
    PERFORM bar_local.raise_business('LOCAL_CONFIGURATION_UNAVAILABLE', 'Tax settings could not be verified. Refresh local Settings before taking payment.');
  END IF;

  -- Stabilize the price graph for the remainder of the quote/commit
  -- transaction. Locks are ordered by identity so competing menu edits and
  -- sale preflights fail/retry cleanly instead of observing mixed versions.
  PERFORM 1 FROM bar_local.products p
   WHERE p.business_id=p_ctx.business_id AND p.id IN (
     SELECT (item->>'product_id')::uuid FROM jsonb_array_elements(p_items) AS rows(item) WHERE item ? 'product_id'
     UNION
     SELECT (selection->>'menu_item_id')::uuid
       FROM jsonb_array_elements(p_items) AS rows(item)
       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(item->'selections','[]'::jsonb)) AS selections(selection)
   ) ORDER BY p.id FOR SHARE;
  PERFORM 1 FROM bar_local.product_modifier_links pml
   WHERE pml.business_id=p_ctx.business_id AND pml.product_id IN (
     SELECT (item->>'product_id')::uuid FROM jsonb_array_elements(p_items) AS rows(item) WHERE item ? 'product_id'
     UNION
     SELECT (selection->>'menu_item_id')::uuid
       FROM jsonb_array_elements(p_items) AS rows(item)
       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(item->'selections','[]'::jsonb)) AS selections(selection)
   ) ORDER BY pml.product_id,pml.group_id FOR SHARE;
  PERFORM 1 FROM bar_local.modifier_groups mg
   WHERE mg.business_id=p_ctx.business_id AND mg.id IN (
     SELECT pml.group_id FROM bar_local.product_modifier_links pml
      WHERE pml.business_id=p_ctx.business_id AND pml.product_id IN (
        SELECT (item->>'product_id')::uuid FROM jsonb_array_elements(p_items) AS rows(item) WHERE item ? 'product_id'
        UNION
        SELECT (selection->>'menu_item_id')::uuid
          FROM jsonb_array_elements(p_items) AS rows(item)
          CROSS JOIN LATERAL jsonb_array_elements(COALESCE(item->'selections','[]'::jsonb)) AS selections(selection)))
   ORDER BY mg.id FOR SHARE;
  PERFORM 1 FROM bar_local.modifier_options mo
   WHERE mo.business_id=p_ctx.business_id AND mo.id IN (
     SELECT CASE WHEN jsonb_typeof(option)='string' THEN (option #>> '{}')::uuid
                 ELSE (option->>'option_id')::uuid END
       FROM jsonb_array_elements(p_items) AS rows(item)
       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(item->'modifiers','[]'::jsonb)) AS mods(option)
     UNION
     SELECT CASE WHEN jsonb_typeof(option)='string' THEN (option #>> '{}')::uuid
                 ELSE (option->>'option_id')::uuid END
       FROM jsonb_array_elements(p_items) AS rows(item)
       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(item->'selections','[]'::jsonb)) AS selections(selection)
       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(selection->'modifiers','[]'::jsonb)) AS mods(option)
   ) ORDER BY mo.id FOR SHARE;
  PERFORM 1 FROM bar_local.combos c
   WHERE c.business_id=p_ctx.business_id
     AND c.id IN (SELECT (item->>'combo_id')::uuid FROM jsonb_array_elements(p_items) AS rows(item) WHERE item ? 'combo_id')
   ORDER BY c.id FOR SHARE;
  PERFORM 1 FROM bar_local.combo_slots s
   WHERE s.combo_id IN (SELECT (item->>'combo_id')::uuid FROM jsonb_array_elements(p_items) AS rows(item) WHERE item ? 'combo_id')
   ORDER BY s.id FOR SHARE;
  PERFORM 1 FROM bar_local.combo_slot_items si
   WHERE si.slot_id IN (SELECT s.id FROM bar_local.combo_slots s
     WHERE s.combo_id IN (SELECT (item->>'combo_id')::uuid FROM jsonb_array_elements(p_items) AS rows(item) WHERE item ? 'combo_id'))
   ORDER BY si.id FOR SHARE;
  PERFORM 1 FROM bar_local.product_availability pa
   WHERE pa.business_id=p_ctx.business_id AND pa.outlet_id=p_ctx.outlet_id
     AND pa.product_id IN (SELECT (item->>'product_id')::uuid FROM jsonb_array_elements(p_items) AS rows(item) WHERE item ? 'product_id'
       UNION SELECT (selection->>'menu_item_id')::uuid
         FROM jsonb_array_elements(p_items) AS rows(item)
         CROSS JOIN LATERAL jsonb_array_elements(COALESCE(item->'selections','[]'::jsonb)) AS selections(selection))
   ORDER BY pa.product_id FOR SHARE;
  PERFORM 1 FROM bar_local.promotions p
   WHERE p.business_id=p_ctx.business_id AND p.id=p_promotion_id FOR SHARE;

  IF p_promotion_id IS NOT NULL THEN
    SELECT code INTO v_promo_code FROM bar_local.promotions
     WHERE id=p_promotion_id AND business_id=p_ctx.business_id FOR SHARE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('PROMOTION_NOT_FOUND', 'The selected promotion is no longer available in this business. Refresh promotions.');
    END IF;
  END IF;

  -- Use the exact item pricer used by sale.commit. This validates active
  -- products, outlet availability, modifier rules, bundle versions and stock
  -- without depleting inventory. In the commit preflight, the held row locks
  -- carry through the subsequent atomic sale command.
  SELECT COALESCE(jsonb_agg(to_jsonb(priced) - 'line_order' ORDER BY priced.line_order), '[]'::jsonb)
    INTO v_lines
    FROM bar_local.price_and_deplete_items(
      p_ctx.business_id, p_ctx.outlet_id, p_items, gen_random_uuid(), v_shift.business_date, false
    ) WITH ORDINALITY AS priced(
      product_id, name, sku, quantity, unit_price, tax_rate, line_subtotal, line_tax,
      line_total, notes, category, modifier_snapshot, recipe_cost, recipe_snapshot, line_order
    );

  IF p_promotion_id IS NOT NULL THEN
    v_promotion_result := bar_local.allocate_promotion_discount(
      v_promo_code, p_ctx.business_id, v_shift.business_date, v_lines
    );
    v_lines := v_promotion_result->'lines';
    v_promotion := v_promotion_result->'promotion';
    v_promotion_discount := (v_promotion_result->>'discount')::numeric;
  END IF;
  v_lines := bar_local.finalize_line_discounts(v_lines, 0);
  v_lines := bar_local.apply_tax_snapshot_to_lines(v_lines, v_tax_inclusive, v_tax_inclusive_version);
  v_discount := v_promotion_discount;

  FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)
  LOOP
    v_subtotal := v_subtotal + ((v_line->>'line_subtotal')::numeric - (v_line->>'line_discount')::numeric);
    v_tax := v_tax + (v_line->>'line_tax')::numeric;
    v_gross_subtotal := v_gross_subtotal + COALESCE((v_line->>'gross_subtotal')::numeric,(v_line->>'line_subtotal')::numeric);
    v_gross_discount := v_gross_discount + COALESCE((v_line->>'gross_discount')::numeric,(v_line->>'line_discount')::numeric);
    v_net_discount := v_net_discount + (v_line->>'line_discount')::numeric;
  END LOOP;
  IF v_tax_inclusive THEN v_discount := v_gross_discount; END IF;
  v_total := v_subtotal + v_tax + p_tip;
  IF v_total < 0 OR v_total > 999999999999.99 THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The quoted sale total is outside the supported local receipt range.');
  END IF;

  -- Bind the quote to current versions and operational state as well as the
  -- normalized priced lines. A fresh quote is required if stock, product,
  -- modifier, combo, promotion or tax settings change before commit.
  WITH product_ids AS (
    SELECT DISTINCT (item->>'product_id')::uuid AS id
      FROM jsonb_array_elements(v_lines) AS rows(item)
    UNION
    SELECT DISTINCT (recipe->>'ingredient_product_id')::uuid
      FROM jsonb_array_elements(v_lines) AS rows(item)
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(item->'recipe_snapshot','[]'::jsonb)) AS recipes(recipe)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'product_id',p.id,'version',p.version,'price',p.price::text,'tax_rate',p.tax_rate::text,
      'active',p.active,'track_stock',p.track_stock,
      'outlet_available',NOT EXISTS(SELECT 1 FROM bar_local.product_availability pa
        WHERE pa.business_id=p_ctx.business_id AND pa.outlet_id=p_ctx.outlet_id
          AND pa.product_id=p.id AND NOT pa.available),
      'stock_version',COALESCE(sb.version,0),'stock_quantity',COALESCE(sb.quantity,0)::text
    ) ORDER BY p.id),'[]'::jsonb)
    INTO v_products
    FROM product_ids ids
    JOIN bar_local.products p ON p.id=ids.id AND p.business_id=p_ctx.business_id
    LEFT JOIN bar_local.stock_balances sb
      ON sb.business_id=p_ctx.business_id AND sb.outlet_id=p_ctx.outlet_id AND sb.product_id=p.id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'option_id',mo.id,'option_version',mo.version,'option_price_delta',mo.price_delta::text,
      'group_id',mg.id,'group_version',mg.version,'link_version',pml.version
    ) ORDER BY mo.id),'[]'::jsonb)
    INTO v_modifiers
    FROM (
      SELECT DISTINCT (modifier->>'option_id')::uuid AS option_id,(line->>'product_id')::uuid AS product_id
        FROM jsonb_array_elements(v_lines) AS lines(line)
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(line->'modifier_snapshot','[]'::jsonb)) AS mods(modifier)
       WHERE modifier->>'group_code' IS DISTINCT FROM 'combo'
         AND modifier->>'option_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    ) selected
    JOIN bar_local.modifier_options mo ON mo.id=selected.option_id AND mo.business_id=p_ctx.business_id
    JOIN bar_local.modifier_groups mg ON mg.id=mo.group_id AND mg.business_id=p_ctx.business_id
    JOIN bar_local.product_modifier_links pml
      ON pml.business_id=p_ctx.business_id AND pml.product_id=selected.product_id AND pml.group_id=mg.id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'combo_id',c.id,'version',c.version,'base_price',c.base_price::text,
      'slots',COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'slot_id',s.id,'slot_name',s.slot_name,'min_selections',s.min_selections,
          'max_selections',s.max_selections,'required',s.required,'sort_order',s.sort_order,
          'items',COALESCE((SELECT jsonb_agg(jsonb_build_object(
              'menu_product_id',si.menu_product_id,'price_delta',si.price_delta::text,
              'default_selected',si.default_selected) ORDER BY si.menu_product_id)
            FROM bar_local.combo_slot_items si WHERE si.slot_id=s.id),'[]'::jsonb)
        ) ORDER BY s.sort_order,s.id) FROM bar_local.combo_slots s WHERE s.combo_id=c.id),'[]'::jsonb)
    ) ORDER BY c.id),'[]'::jsonb)
    INTO v_combos
    FROM bar_local.combos c
   WHERE c.business_id=p_ctx.business_id
     AND c.id IN (SELECT (item->>'combo_id')::uuid FROM jsonb_array_elements(p_items) AS rows(item) WHERE item ? 'combo_id');

  WITH product_ids AS (
    SELECT DISTINCT (item->>'product_id')::uuid AS id FROM jsonb_array_elements(v_lines) AS rows(item)
    UNION
    SELECT DISTINCT (recipe->>'ingredient_product_id')::uuid
      FROM jsonb_array_elements(v_lines) AS rows(item)
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(item->'recipe_snapshot','[]'::jsonb)) AS recipes(recipe)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'product_id',sb.product_id,'version',sb.version,'quantity',sb.quantity::text
    ) ORDER BY sb.product_id),'[]'::jsonb)
    INTO v_stock
    FROM bar_local.stock_balances sb
   WHERE sb.business_id=p_ctx.business_id AND sb.outlet_id=p_ctx.outlet_id
     AND sb.product_id IN (SELECT id FROM product_ids);

  v_quote_basis := jsonb_build_object(
    'contract',CASE WHEN v_tax_inclusive THEN 'bar-local-sale-quote-v2' ELSE 'bar-local-sale-quote-v1' END,
    'scope',jsonb_build_object('business_id',p_ctx.business_id,'outlet_id',p_ctx.outlet_id,
      'device_id',p_ctx.device_id,'actor_staff_id',p_ctx.staff_id),
    'shift_id',v_shift.id,'business_date',v_shift.business_date,
    'items',p_items,'promotion',COALESCE(v_promotion,'null'::jsonb),
    'tax_settings',jsonb_build_object('tax_inclusive',v_tax_inclusive,
      'tax_inclusive_version',v_tax_inclusive_version,'tax_mode',CASE WHEN v_tax_inclusive THEN 'inclusive' ELSE 'exclusive' END,'default_tax_rate',v_default_tax_rate::text,
      'default_tax_rate_version',v_default_tax_version),
    'products',v_products,'modifiers',v_modifiers,'combos',v_combos,'stock',v_stock,
    'lines',v_lines,
    'totals',jsonb_build_object('subtotal_cents',(v_subtotal*100)::bigint,
      'discount_cents',(v_discount*100)::bigint,'net_discount_cents',(v_net_discount*100)::bigint,'gross_discount_cents',(v_gross_discount*100)::bigint,
      'promotion_discount_cents',(v_promotion_discount*100)::bigint,
      'tax_cents',(v_tax*100)::bigint,'tip_cents',(p_tip*100)::bigint,
      'total_cents',(v_total*100)::bigint)
  );
  v_quote_hash := bar_local.sha256_hex(bar_local.canonical_jsonb_text(v_quote_basis));
  SELECT commit_sequence INTO v_snapshot_watermark FROM bar_local.authority_counter WHERE singleton;

  RETURN jsonb_build_object(
    'quote_hash',v_quote_hash,'quote_version',CASE WHEN v_tax_inclusive THEN 2 ELSE 1 END,'shift_id',v_shift.id,'business_date',v_shift.business_date,
    'tax_mode',CASE WHEN v_tax_inclusive THEN 'inclusive' ELSE 'exclusive' END,'tax_inclusive',v_tax_inclusive,'tax_config_version',v_tax_inclusive_version,'default_tax_rate',v_default_tax_rate::text,
    'subtotal_cents',(v_subtotal*100)::bigint,'gross_subtotal_cents',
      (v_gross_subtotal*100)::bigint,
    'gross_discount_cents',(v_gross_discount*100)::bigint,'net_discount_cents',(v_net_discount*100)::bigint,
    'discount_cents',(v_discount*100)::bigint,
    'promotion_discount_cents',(v_promotion_discount*100)::bigint,
    'tax_cents',(v_tax*100)::bigint,'tip_cents',(p_tip*100)::bigint,
    'total_cents',(v_total*100)::bigint,'lines',v_lines,
    'snapshot_watermark',COALESCE(v_snapshot_watermark,0)
  );
END;
$$;

ALTER FUNCTION bar_local.calculate_sale_quote(bar_local.session_context,uuid,jsonb,uuid,numeric) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.calculate_sale_quote(bar_local.session_context,uuid,jsonb,uuid,numeric) FROM PUBLIC,bar_local_runtime;
