-- Add atomic combo-line expansion to the existing local Bar sale pricing
-- contract. Each selected component becomes a receipt line in the same sale
-- operation, while bundle price cents are allocated server-side and tax follows
-- the existing receipt-line rounding rule.

CREATE OR REPLACE FUNCTION bar_local.price_and_deplete_combo(
  p_business_id uuid,p_outlet_id uuid,p_item jsonb,p_operation_id uuid,p_business_date date,p_deplete boolean
) RETURNS TABLE (
  product_id uuid, name text, sku text, quantity numeric, unit_price numeric,
  tax_rate numeric, line_subtotal numeric, line_tax numeric, line_total numeric, notes text,
  category text, modifier_snapshot jsonb, recipe_cost numeric, recipe_snapshot jsonb
) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
#variable_conflict use_column
DECLARE
  v_combo bar_local.combos%ROWTYPE;
  v_combo_id uuid;
  v_expected_version integer;
  v_quantity numeric(18,6);
  v_selections jsonb;
  v_selection_count integer;
  v_matched_count integer;
  v_unavailable_count integer;
  v_slot record;
  v_selected_count integer;
  v_timezone text;
  v_local_now timestamp without time zone;
  v_local_day integer;
  v_local_clock time without time zone;
  v_available_from time without time zone;
  v_available_to time without time zone;
  v_components jsonb:='[]'::jsonb;
  v_prepriced jsonb:='[]'::jsonb;
  v_component jsonb;
  v_normal_items jsonb;
  v_normal record;
  v_tax_rate numeric(7,4);
  v_total_price numeric;
  v_price_adjustment numeric:=0;
  v_total_cents bigint;
  v_allocation jsonb;
  v_normal_json jsonb;
  v_component_price numeric(14,2);
  v_component_subtotal numeric;
  v_component_tax numeric;
BEGIN
  PERFORM bar_local.assert_feature('inventory_advanced');
  IF COALESCE(p_item->>'combo_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR COALESCE(p_item->>'combo_version','') !~ '^[1-9][0-9]{0,8}$'
     OR COALESCE(p_item->>'quantity','') !~ '^[0-9]+([.]0+)?$'
     OR jsonb_typeof(p_item->'selections') IS DISTINCT FROM 'array' THEN
    PERFORM bar_local.raise_business('COMBO_INVALID','Refresh the combo and provide its current version, whole quantity, and selected choices.');
  END IF;
  IF p_item ? 'product_id' OR p_item ? 'unit_price' OR p_item ? 'price' THEN
    PERFORM bar_local.raise_business('COMBO_INVALID','Combo prices and component products are selected by the local catalogue, not the till.');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_item) AS supplied(key)
              WHERE supplied.key NOT IN ('combo_id','combo_version','quantity','selections')) THEN
    PERFORM bar_local.raise_business('COMBO_INVALID','Refresh the combo. Only its identifier, version, quantity and selected choices are accepted.');
  END IF;
  v_combo_id:=(p_item->>'combo_id')::uuid;
  v_expected_version:=(p_item->>'combo_version')::integer;
  v_quantity:=(p_item->>'quantity')::numeric;
  v_selections:=p_item->'selections';
  v_selection_count:=jsonb_array_length(v_selections);
  IF v_quantity<=0 OR v_quantity>1000 OR v_quantity<>trunc(v_quantity)
     OR v_selection_count NOT BETWEEN 1 AND 1000 THEN
    PERFORM bar_local.raise_business('COMBO_INVALID','A combo needs a positive whole quantity and at least one selected menu item.');
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_selections) AS selected(value)
     WHERE jsonb_typeof(selected.value) IS DISTINCT FROM 'object'
        OR COALESCE(selected.value->>'slot_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        OR COALESCE(selected.value->>'menu_item_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        OR (selected.value ? 'modifiers' AND jsonb_typeof(selected.value->'modifiers') IS DISTINCT FROM 'array')
        OR CASE WHEN jsonb_typeof(selected.value)='object' THEN
             EXISTS (SELECT 1 FROM jsonb_object_keys(selected.value) AS supplied(key)
                      WHERE supplied.key NOT IN ('slot_id','menu_item_id','modifiers'))
           ELSE false END
  ) THEN
    PERFORM bar_local.raise_business('COMBO_INVALID','A selected combo choice is malformed. Refresh the combo and select each choice again.');
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_selections) AS selected(value)
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(selected.value->'modifiers','[]'::jsonb)) AS modifier(value)
     WHERE jsonb_typeof(modifier.value) NOT IN ('string','object')
        OR CASE WHEN jsonb_typeof(modifier.value)='object' THEN
            (NOT (modifier.value ? 'option_id') OR EXISTS (
              SELECT 1 FROM jsonb_object_keys(modifier.value) AS supplied(key)
               WHERE supplied.key<>'option_id'))
          ELSE false END
  ) THEN
    PERFORM bar_local.raise_business('COMBO_INVALID','Combo modifiers may contain only catalogue option identifiers.');
  END IF;
  IF EXISTS (
    SELECT 1 FROM (
      SELECT selected.value->>'slot_id' AS slot_id,selected.value->>'menu_item_id' AS menu_item_id
        FROM jsonb_array_elements(v_selections) AS selected(value)
       GROUP BY selected.value->>'slot_id',selected.value->>'menu_item_id'
      HAVING count(*)>1
    ) duplicates
  ) THEN
    PERFORM bar_local.raise_business('COMBO_INVALID','Choose each menu item at most once in a combo slot.');
  END IF;

  SELECT * INTO v_combo FROM bar_local.combos
   WHERE id=v_combo_id AND business_id=p_business_id FOR SHARE;
  IF NOT FOUND OR NOT v_combo.active THEN
    PERFORM bar_local.raise_business('COMBO_UNAVAILABLE','This combo is no longer active in this Bar. Refresh the menu.');
  END IF;
  IF v_combo.version<>v_expected_version THEN
    PERFORM bar_local.raise_business('COMBO_VERSION_CONFLICT','This combo changed after it was added. Refresh it and review the selected choices.');
  END IF;

  SELECT COALESCE(NULLIF(value #>> '{}',''),'Africa/Gaborone') INTO v_timezone
    FROM bar_local.settings WHERE key='timezone';
  v_timezone:=COALESCE(v_timezone,'Africa/Gaborone');
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=v_timezone) THEN
    PERFORM bar_local.raise_business('COMBO_CONFIG_INVALID','The local Bar time zone is invalid. Correct the Bar settings before selling combos.');
  END IF;
  v_local_now:=now() AT TIME ZONE v_timezone;
  v_local_day:=extract(dow FROM v_local_now)::integer;
  v_local_clock:=v_local_now::time;
  v_available_from:=NULLIF(v_combo.available_from,'')::time;
  v_available_to:=NULLIF(v_combo.available_to,'')::time;
  IF v_available_from IS NOT NULL AND v_available_to IS NOT NULL THEN
    IF v_available_from<=v_available_to THEN
      IF v_local_clock<v_available_from OR v_local_clock>v_available_to THEN
        PERFORM bar_local.raise_business('COMBO_OUTSIDE_WINDOW','This combo is outside its local selling-time window.');
      END IF;
    ELSIF NOT (v_local_clock>=v_available_from OR v_local_clock<=v_available_to) THEN
      PERFORM bar_local.raise_business('COMBO_OUTSIDE_WINDOW','This combo is outside its local selling-time window.');
    ELSIF v_local_clock<=v_available_to THEN
      v_local_day:=(v_local_day+6)%7;
    END IF;
  ELSIF v_available_from IS NOT NULL AND v_local_clock<v_available_from THEN
    PERFORM bar_local.raise_business('COMBO_OUTSIDE_WINDOW','This combo is not available yet today.');
  ELSIF v_available_to IS NOT NULL AND v_local_clock>v_available_to THEN
    PERFORM bar_local.raise_business('COMBO_OUTSIDE_WINDOW','This combo is no longer available today.');
  END IF;
  IF NOT (v_combo.days_of_week @> ARRAY[v_local_day::smallint]) THEN
    PERFORM bar_local.raise_business('COMBO_DAY_UNAVAILABLE','This combo is not available on this local day.');
  END IF;

  SELECT count(*),count(*) FILTER (WHERE EXISTS (
           SELECT 1 FROM bar_local.product_availability pa
            WHERE pa.business_id=p_business_id AND pa.outlet_id=p_outlet_id
              AND pa.product_id=product.id AND NOT pa.available
         ))
    INTO v_matched_count,v_unavailable_count
    FROM jsonb_array_elements(v_selections) AS selected(value)
    JOIN bar_local.combo_slots slot ON slot.id=(selected.value->>'slot_id')::uuid AND slot.combo_id=v_combo.id
    JOIN bar_local.combo_slot_items option ON option.slot_id=slot.id
      AND option.menu_product_id=(selected.value->>'menu_item_id')::uuid
    JOIN bar_local.products product ON product.id=option.menu_product_id
      AND product.business_id=p_business_id AND product.active AND product.sellable;
  IF v_matched_count<>v_selection_count THEN
    PERFORM bar_local.raise_business('COMBO_CHOICE_UNAVAILABLE','A selected combo item no longer belongs to this active combo. Refresh the combo.');
  END IF;
  IF v_unavailable_count>0 THEN
    PERFORM bar_local.raise_business('PRODUCT_UNAVAILABLE','A selected combo item is unavailable in this Bar outlet.');
  END IF;
  FOR v_slot IN
    SELECT id,slot_name,min_selections,max_selections,required
      FROM bar_local.combo_slots WHERE combo_id=v_combo.id ORDER BY sort_order,id
  LOOP
    SELECT count(*) INTO v_selected_count
      FROM jsonb_array_elements(v_selections) AS selected(value)
     WHERE selected.value->>'slot_id'=v_slot.id::text;
    IF v_selected_count<v_slot.min_selections OR v_selected_count>v_slot.max_selections
       OR (v_slot.required AND v_selected_count=0) THEN
      PERFORM bar_local.raise_business('COMBO_SELECTION_COUNT','Select the required number of choices for '||v_slot.slot_name||'.');
    END IF;
  END LOOP;

  -- Keep component names and prices stable for the duration of the sale. The
  -- existing product helper performs its normal modifier, recipe and stock
  -- validation/depletion for each selected child in this same transaction.
  PERFORM product.id
    FROM jsonb_array_elements(v_selections) AS selected(value)
    JOIN bar_local.combo_slots slot ON slot.id=(selected.value->>'slot_id')::uuid AND slot.combo_id=v_combo.id
    JOIN bar_local.combo_slot_items option ON option.slot_id=slot.id
      AND option.menu_product_id=(selected.value->>'menu_item_id')::uuid
    JOIN bar_local.products product ON product.id=option.menu_product_id
   ORDER BY product.id FOR SHARE OF product;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'slot_id',slot.id,'slot_name',slot.slot_name,'slot_order',slot.sort_order,
      'combo_option_id',option.id,
      'menu_item_id',product.id,'menu_price',product.price::text,
      'choice_delta',option.price_delta::text,
      'modifiers',COALESCE(selected.value->'modifiers','[]'::jsonb)
    ) ORDER BY slot.sort_order,selected.ordinality),'[]'::jsonb)
    INTO v_components
    FROM jsonb_array_elements(v_selections) WITH ORDINALITY AS selected(value,ordinality)
    JOIN bar_local.combo_slots slot ON slot.id=(selected.value->>'slot_id')::uuid AND slot.combo_id=v_combo.id
    JOIN bar_local.combo_slot_items option ON option.slot_id=slot.id
      AND option.menu_product_id=(selected.value->>'menu_item_id')::uuid
    JOIN bar_local.products product ON product.id=option.menu_product_id AND product.business_id=p_business_id;

  FOR v_component IN SELECT value FROM jsonb_array_elements(v_components) AS components(value)
  LOOP
    v_normal_items:=jsonb_build_array(jsonb_build_object(
      'product_id',v_component->>'menu_item_id','quantity',v_quantity::text,
      'modifiers',v_component->'modifiers'));
    SELECT * INTO v_normal FROM bar_local.price_and_deplete_items(
      p_business_id,p_outlet_id,v_normal_items,p_operation_id,p_business_date,false);
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('COMBO_CHOICE_UNAVAILABLE','A selected combo item could not be priced. Refresh the menu.');
    END IF;
    IF v_tax_rate IS NULL THEN v_tax_rate:=v_normal.tax_rate;
    ELSIF v_tax_rate<>v_normal.tax_rate THEN
      PERFORM bar_local.raise_business('COMBO_MIXED_TAX_RATES','This combo contains different tax rates. Configure a tax allocation policy before selling mixed-rate combos.');
    END IF;
    v_price_adjustment:=v_price_adjustment
      +(v_component->>'choice_delta')::numeric
      +(v_normal.unit_price-(v_component->>'menu_price')::numeric);
    v_prepriced:=v_prepriced||jsonb_build_array(jsonb_build_object(
      'slot_id',v_component->>'slot_id','slot_name',v_component->>'slot_name',
      'combo_option_id',v_component->>'combo_option_id',
      'menu_item_id',v_component->>'menu_item_id','choice_delta',v_component->>'choice_delta',
      'modifiers',v_component->'modifiers',
      'allocation_weight',greatest(v_normal.unit_price+(v_component->>'choice_delta')::numeric,0)::text,
      'normal',jsonb_build_object('product_id',v_normal.product_id,'name',v_normal.name,'sku',v_normal.sku,
        'quantity',v_normal.quantity::text,'unit_price',v_normal.unit_price::text,'tax_rate',v_normal.tax_rate::text,
        'line_subtotal',v_normal.line_subtotal::text,'line_tax',v_normal.line_tax::text,
        'line_total',v_normal.line_total::text,'notes',v_normal.notes,'category',v_normal.category,
        'modifier_snapshot',v_normal.modifier_snapshot,'recipe_cost',v_normal.recipe_cost::text,
        'recipe_snapshot',v_normal.recipe_snapshot)));
  END LOOP;
  v_total_price:=round(v_combo.base_price+v_price_adjustment,2);
  IF v_total_price<0 THEN
    PERFORM bar_local.raise_business('COMBO_PRICE_INVALID','The selected choices produce a negative combo price. Review the combo setup.');
  END IF;
  IF v_total_price*v_quantity*(1+v_tax_rate)>999999999999.99 THEN
    PERFORM bar_local.raise_business('COMBO_PRICE_INVALID','The combo total exceeds the local receipt amount limit. Reduce the quantity or review the combo price.');
  END IF;
  v_total_cents:=(v_total_price*100)::bigint;

  -- Allocate net price cents by largest remainder from server-computed
  -- standalone prices plus configured choice deltas. The POS then applies its
  -- established per-receipt-line tax rounding to these allocated subtotals.
  WITH component AS (
    SELECT ord,value,(value->>'allocation_weight')::numeric AS weight
      FROM jsonb_array_elements(v_prepriced) WITH ORDINALITY AS row(value,ord)
  ), normalized AS (
    SELECT *,CASE WHEN sum(weight) OVER()=0 THEN 1::numeric ELSE weight END AS allocation_weight
      FROM component
  ), weighted AS (
    SELECT *,sum(allocation_weight) OVER() AS total_weight FROM normalized
  ), base_share AS (
    SELECT *,floor(v_total_cents*allocation_weight/total_weight)::bigint AS base_cents,
      (v_total_cents*allocation_weight/total_weight)-floor(v_total_cents*allocation_weight/total_weight) AS fraction
      FROM weighted
  ), ranked AS (
    SELECT *,row_number() OVER(ORDER BY fraction DESC,ord) AS remainder_rank,
      sum(base_cents) OVER() AS assigned_cents FROM base_share
  ), priced AS (
    SELECT *,base_cents+CASE WHEN remainder_rank<=v_total_cents-assigned_cents THEN 1 ELSE 0 END AS price_cents
      FROM ranked
  )
  SELECT jsonb_agg(value||jsonb_build_object('price_cents',price_cents) ORDER BY ord)
    INTO v_components FROM priced;

  FOR v_allocation IN SELECT value FROM jsonb_array_elements(v_components) AS allocated(value)
  LOOP
    v_normal_json:=v_allocation->'normal';
    v_normal_items:=jsonb_build_array(jsonb_build_object(
      'product_id',v_allocation->>'menu_item_id','quantity',v_quantity::text,
      'modifiers',v_allocation->'modifiers'));
    SELECT * INTO v_normal FROM bar_local.price_and_deplete_items(
      p_business_id,p_outlet_id,v_normal_items,p_operation_id,p_business_date,p_deplete);
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('COMBO_PRICE_CHANGED','A combo item became unavailable while the bundle was being sold. Retry with a refreshed combo.');
    END IF;
    IF v_normal.unit_price<>(v_normal_json->>'unit_price')::numeric
       OR v_normal.tax_rate<>(v_normal_json->>'tax_rate')::numeric THEN
      PERFORM bar_local.raise_business('COMBO_PRICE_CHANGED','A combo item changed while the bundle was being sold. Retry with a refreshed combo.');
    END IF;
    v_component_price:=(v_allocation->>'price_cents')::numeric/100;
    IF v_component_price*v_quantity*(1+v_tax_rate)>999999999999.99 THEN
      PERFORM bar_local.raise_business('COMBO_PRICE_INVALID','The combo quantity is too large for the local receipt amount limit. Reduce the quantity and retry.');
    END IF;
    v_component_subtotal:=v_component_price*v_quantity;
    -- Match the established POS rule: tax is rounded per persisted receipt
    -- line, including when the combo quantity is greater than one.
    v_component_tax:=round(v_component_subtotal*v_tax_rate,2);
    product_id:=v_normal.product_id;
    name:=v_combo.name||' — '||v_normal.name;
    sku:=v_normal.sku;
    quantity:=v_quantity;
    unit_price:=v_component_price;
    tax_rate:=v_tax_rate;
    line_subtotal:=v_component_subtotal;
    line_tax:=v_component_tax;
    line_total:=v_component_subtotal+v_component_tax;
    notes:='Combo: '||v_combo.name||' / '||(v_allocation->>'slot_name')||
      ' ['||v_combo.id::text||'@v'||v_combo.version::text||']';
    category:=COALESCE(v_combo.category,v_normal.category);
    modifier_snapshot:=COALESCE(v_normal.modifier_snapshot,'[]'::jsonb)||jsonb_build_array(jsonb_build_object(
      'group_id',NULL,'group_code','combo','group_name',v_combo.name,
      'option_id',v_allocation->>'combo_option_id','option_code',v_allocation->>'slot_id',
      'option_name',(v_allocation->>'slot_name')||': '||v_normal.name,
      'price_delta',(v_allocation->>'choice_delta')::numeric,
      'combo_id',v_combo.id,'combo_version',v_combo.version,
      'slot_id',v_allocation->>'slot_id','slot_name',v_allocation->>'slot_name'));
    recipe_cost:=v_normal.recipe_cost;
    recipe_snapshot:=v_normal.recipe_snapshot;
    RETURN NEXT;
  END LOOP;
END;
$$;

ALTER FUNCTION bar_local.price_and_deplete_combo(uuid,uuid,jsonb,uuid,date,boolean) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.price_and_deplete_combo(uuid,uuid,jsonb,uuid,date,boolean) SECURITY DEFINER;
ALTER FUNCTION bar_local.price_and_deplete_combo(uuid,uuid,jsonb,uuid,date,boolean) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.price_and_deplete_combo(uuid,uuid,jsonb,uuid,date,boolean) FROM PUBLIC,bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.price_and_deplete_items(
  p_business_id uuid,
  p_outlet_id uuid,
  p_items jsonb,
  p_operation_id uuid,
  p_business_date date,
  p_deplete boolean
) RETURNS TABLE (
  product_id uuid, name text, sku text, quantity numeric, unit_price numeric,
  tax_rate numeric, line_subtotal numeric, line_tax numeric, line_total numeric, notes text,
  category text, modifier_snapshot jsonb, recipe_cost numeric, recipe_snapshot jsonb
) LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE
  v_item jsonb;
  v_product bar_local.products%ROWTYPE;
  v_qty numeric(18,6);
  v_on_hand numeric(18,6);
  v_allow_negative boolean := false;
  v_subtotal numeric(14,2);
  v_tax numeric(14,2);
  v_unit_price numeric(14,2);
  v_modifier_input jsonb;
  v_modifier jsonb;
  v_modifier_text text;
  v_modifier_id uuid;
  v_modifier_ids uuid[] := ARRAY[]::uuid[];
  v_modifier_snapshot jsonb := '[]'::jsonb;
  v_modifier_delta numeric(14,2) := 0;
  v_modifier_found integer := 0;
  v_group record;
  v_recipe bar_local.product_recipes%ROWTYPE;
  v_has_recipe boolean := false;
  v_recipe_line record;
  v_recipe_lines integer := 0;
  v_recipe_cost numeric(18,6) := 0;
  v_recipe_snapshot jsonb := '[]'::jsonb;
  v_required_qty numeric(18,6);
BEGIN
  SELECT COALESCE((value #>> '{}')::boolean, false) INTO v_allow_negative
    FROM bar_local.settings WHERE key = 'allow_negative_stock';
  v_allow_negative := COALESCE(v_allow_negative, false);

  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Sale items must be an array.');
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    IF v_item ? 'combo_id' THEN
      IF v_item ? 'product_id' THEN
        PERFORM bar_local.raise_business('COMBO_INVALID','A combo line cannot also identify a standalone product.');
      END IF;
      RETURN QUERY SELECT * FROM bar_local.price_and_deplete_combo(
        p_business_id,p_outlet_id,v_item,p_operation_id,p_business_date,p_deplete);
      CONTINUE;
    END IF;
    v_qty := (v_item->>'quantity')::numeric;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Item quantity must be greater than zero.');
    END IF;
    SELECT * INTO v_product FROM bar_local.products
     WHERE id = (v_item->>'product_id')::uuid AND business_id = p_business_id AND active;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('PRODUCT_UNAVAILABLE', 'A selected product is not available in the local catalogue. Refresh the menu.');
    END IF;
    IF EXISTS (
      SELECT 1 FROM bar_local.product_availability pa
       WHERE pa.business_id = p_business_id
         AND pa.outlet_id = p_outlet_id
         AND pa.product_id = v_product.id
         AND NOT pa.available
    ) THEN
      PERFORM bar_local.raise_business('PRODUCT_UNAVAILABLE', v_product.name || ' is marked unavailable in this outlet.');
    END IF;

    v_modifier_input := COALESCE(v_item->'modifiers', '[]'::jsonb);
    IF jsonb_typeof(v_modifier_input) IS DISTINCT FROM 'array' THEN
      PERFORM bar_local.raise_business('MODIFIER_INVALID', 'Modifier selections must be an array of option identifiers.');
    END IF;
    v_modifier_ids := ARRAY[]::uuid[];
    FOR v_modifier IN SELECT value FROM jsonb_array_elements(v_modifier_input)
    LOOP
      IF jsonb_typeof(v_modifier) = 'string' THEN
        v_modifier_text := v_modifier #>> '{}';
      ELSE
        v_modifier_text := v_modifier->>'option_id';
      END IF;
      IF v_modifier_text IS NULL
         OR v_modifier_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        PERFORM bar_local.raise_business('MODIFIER_INVALID', 'A modifier selection is not a valid option identifier.');
      END IF;
      v_modifier_id := v_modifier_text::uuid;
      IF v_modifier_id = ANY(v_modifier_ids) THEN
        PERFORM bar_local.raise_business('MODIFIER_INVALID', 'A modifier option can only be selected once per item.');
      END IF;
      v_modifier_ids := v_modifier_ids || v_modifier_id;
    END LOOP;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'group_id', mg.id, 'group_code', mg.code, 'group_name', mg.name,
             'option_id', mo.id, 'option_code', mo.code, 'option_name', mo.name,
             'price_delta', mo.price_delta
           ) ORDER BY pml.sort_order, mg.code, mo.sort_order, mo.code, mo.id), '[]'::jsonb),
           COALESCE(sum(mo.price_delta), 0),
           count(*)
      INTO v_modifier_snapshot, v_modifier_delta, v_modifier_found
      FROM bar_local.modifier_options mo
      JOIN bar_local.modifier_groups mg ON mg.id = mo.group_id AND mg.business_id = p_business_id
      JOIN bar_local.product_modifier_links pml
        ON pml.group_id = mg.id AND pml.product_id = v_product.id AND pml.business_id = p_business_id
     WHERE mo.id = ANY(v_modifier_ids)
       AND mo.business_id = p_business_id AND mo.active
       AND mg.active
       AND pml.active;
    IF v_modifier_found <> COALESCE(cardinality(v_modifier_ids), 0) THEN
      PERFORM bar_local.raise_business('MODIFIER_INVALID', 'A selected modifier is not active for this product. Refresh the menu.');
    END IF;

    FOR v_group IN
      SELECT mg.id, mg.code, mg.name, mg.required, mg.min_selections, mg.max_selections,
             (SELECT count(*) FROM bar_local.modifier_options mo
               WHERE mo.group_id = mg.id AND mo.id = ANY(v_modifier_ids)) AS selected
        FROM bar_local.product_modifier_links pml
        JOIN bar_local.modifier_groups mg ON mg.id = pml.group_id AND mg.business_id = p_business_id
       WHERE pml.product_id = v_product.id AND pml.business_id = p_business_id AND pml.active
         AND mg.active
       ORDER BY pml.sort_order, mg.code, mg.id
    LOOP
      IF v_group.selected < v_group.min_selections OR (v_group.required AND v_group.selected = 0) THEN
        PERFORM bar_local.raise_business('MODIFIER_SELECTION_REQUIRED',
          'Select at least ' || v_group.min_selections || ' option(s) for ' || v_group.name || '.');
      END IF;
      IF v_group.selected > v_group.max_selections THEN
        PERFORM bar_local.raise_business('MODIFIER_SELECTION_EXCEEDED',
          'Select no more than ' || v_group.max_selections || ' option(s) for ' || v_group.name || '.');
      END IF;
    END LOOP;

    v_unit_price := round(v_product.price + v_modifier_delta, 2);
    IF v_unit_price < 0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Modifier adjustments produce a negative unit price.');
    END IF;

    v_recipe_cost := 0;
    v_recipe_snapshot := '[]'::jsonb;
    v_recipe_lines := 0;
    SELECT * INTO v_recipe FROM bar_local.product_recipes
     WHERE business_id = p_business_id AND product_id = v_product.id;
    v_has_recipe := FOUND;
    IF v_has_recipe THEN
      FOR v_recipe_line IN
        SELECT rl.ingredient_product_id, rl.quantity, rl.unit_cost, rl.line_number,
               p.sku, p.name, p.track_stock, p.active, p.business_id
          FROM bar_local.product_recipe_lines rl
          JOIN bar_local.products p ON p.id = rl.ingredient_product_id
         WHERE rl.recipe_id = v_recipe.id
         ORDER BY rl.line_number
      LOOP
        v_recipe_lines := v_recipe_lines + 1;
        IF v_recipe_line.business_id <> p_business_id OR NOT v_recipe_line.active THEN
          PERFORM bar_local.raise_business('RECIPE_INGREDIENT_UNAVAILABLE',
            'A recipe ingredient is no longer available in this business.');
        END IF;
        v_required_qty := round(v_recipe_line.quantity * v_qty, 6);
        IF v_required_qty <= 0 THEN
          PERFORM bar_local.raise_business('RECIPE_INVALID', 'A recipe quantity rounds to zero for this sale.');
        END IF;
        IF v_recipe_line.track_stock THEN
          INSERT INTO bar_local.stock_balances (business_id, outlet_id, product_id, quantity)
          VALUES (p_business_id, p_outlet_id, v_recipe_line.ingredient_product_id, 0)
          ON CONFLICT (business_id, outlet_id, product_id) DO NOTHING;
          SELECT quantity INTO v_on_hand FROM bar_local.stock_balances
           WHERE business_id = p_business_id AND outlet_id = p_outlet_id
             AND product_id = v_recipe_line.ingredient_product_id
           FOR UPDATE;
          IF v_on_hand < v_required_qty AND NOT v_allow_negative THEN
            PERFORM bar_local.raise_business('INSUFFICIENT_STOCK',
              'Not enough stock for recipe ingredient ' || v_recipe_line.name || '. Another till may have sold it.');
          END IF;
          IF p_deplete THEN
            UPDATE bar_local.stock_balances
               SET quantity = quantity - v_required_qty, version = version + 1, updated_at = now()
             WHERE business_id = p_business_id AND outlet_id = p_outlet_id
               AND product_id = v_recipe_line.ingredient_product_id;
            INSERT INTO bar_local.stock_movements
              (business_id, outlet_id, product_id, delta, reason, operation_id, business_date, unit_cost, reference)
            VALUES
              (p_business_id, p_outlet_id, v_recipe_line.ingredient_product_id, -v_required_qty,
               'sale.recipe.depletion', p_operation_id, p_business_date, v_recipe_line.unit_cost,
               v_product.id::text);
          END IF;
        END IF;
        v_recipe_cost := v_recipe_cost + round(v_required_qty * v_recipe_line.unit_cost, 6);
        v_recipe_snapshot := v_recipe_snapshot || jsonb_build_array(jsonb_build_object(
          'ingredient_product_id', v_recipe_line.ingredient_product_id,
          'sku', v_recipe_line.sku, 'name', v_recipe_line.name,
          'quantity_per_unit', v_recipe_line.quantity,
          'quantity_total', v_required_qty,
          'unit_cost', v_recipe_line.unit_cost,
          'line_cost', round(v_required_qty * v_recipe_line.unit_cost, 6)
        ));
      END LOOP;
      IF v_recipe_lines = 0 THEN
        PERFORM bar_local.raise_business('RECIPE_INVALID', 'The product recipe has no ingredient lines.');
      END IF;
    ELSIF v_product.track_stock THEN
      INSERT INTO bar_local.stock_balances (business_id, outlet_id, product_id, quantity)
      VALUES (p_business_id, p_outlet_id, v_product.id, 0)
      ON CONFLICT (business_id, outlet_id, product_id) DO NOTHING;
      SELECT quantity INTO v_on_hand FROM bar_local.stock_balances
       WHERE business_id = p_business_id AND outlet_id = p_outlet_id AND product_id = v_product.id
       FOR UPDATE;
      IF v_on_hand < v_qty AND NOT v_allow_negative THEN
        PERFORM bar_local.raise_business('INSUFFICIENT_STOCK', 'Not enough stock for ' || v_product.name || '. Another till may have sold it.');
      END IF;
      IF p_deplete THEN
        UPDATE bar_local.stock_balances
           SET quantity = quantity - v_qty, version = version + 1, updated_at = now()
         WHERE business_id = p_business_id AND outlet_id = p_outlet_id AND product_id = v_product.id;
        INSERT INTO bar_local.stock_movements
          (business_id, outlet_id, product_id, delta, reason, operation_id, business_date)
        VALUES (p_business_id, p_outlet_id, v_product.id, -v_qty, 'sale.depletion', p_operation_id, p_business_date);
      END IF;
    END IF;

    v_subtotal := round(v_unit_price * v_qty, 2);
    v_tax := round(v_subtotal * v_product.tax_rate, 2);
    product_id := v_product.id;
    name := v_product.name;
    sku := v_product.sku;
    quantity := v_qty;
    unit_price := v_unit_price;
    tax_rate := v_product.tax_rate;
    line_subtotal := v_subtotal;
    line_tax := v_tax;
    line_total := v_subtotal + v_tax;
    notes := v_item->>'notes';
    category := v_product.category;
    modifier_snapshot := v_modifier_snapshot;
    recipe_cost := v_recipe_cost;
    recipe_snapshot := v_recipe_snapshot;
    RETURN NEXT;
  END LOOP;
END;
$$;
ALTER FUNCTION bar_local.price_and_deplete_items(uuid,uuid,jsonb,uuid,date,boolean) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.price_and_deplete_items(uuid,uuid,jsonb,uuid,date,boolean) SECURITY DEFINER;
ALTER FUNCTION bar_local.price_and_deplete_items(uuid,uuid,jsonb,uuid,date,boolean) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.price_and_deplete_items(uuid,uuid,jsonb,uuid,date,boolean) FROM PUBLIC,bar_local_runtime;
