-- Blind count sheets contain identities and revision tokens only. Quantities,
-- costs and receipt values stay in the authority until a count is posted.
CREATE OR REPLACE FUNCTION bar_local.assert_operation_addon(p_name text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF p_name LIKE 'accounting.%' OR p_name IN ('expense.create','expense.void','expenses.list','expense.get',
      'workforce.shift.schedule','workforce.shift.cancel','workforce.clock.in','workforce.attendance.self.clock.in',
      'workforce.roster','workforce.performance','workforce.attendance.list','workforce.attendance.current',
      'workforce.tip.allocate','workforce.tip.payout') THEN
    PERFORM bar_local.assert_owner_addon('bar_accounting_workforce');
  ELSIF p_name LIKE 'supplier.%' OR p_name LIKE 'supplier_item.%' OR p_name LIKE 'purchase_order.%'
      OR p_name IN ('suppliers.list','supplier_items.list','purchase_orders.list','stock.replenishment',
        'stock.aging','stock.lot_expiry','stock.lot_balances','stock.unit_conversions',
        'stock.blind_count_sheet','stock.lot.waste','stock.liquor_count','stock.unit_conversion.update','stock.case.receive',
        'stock.lot.release','stock.prep_batch.create','stock.prep_batch.post','lot.register','lot.expiry.correct',
        'catalogue.recipe.set','catalogue.combo.save','catalogue.combo.delete','catalogue.prep_item.save',
        'menu.prep_items','menu.prep_batches','reports.recipe_variance','reports.liquor_count_variance',
        'reports.prep_yield_variance','reports.preparation_loss','reports.preparation_loss_by_ingredient') THEN
    PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
  END IF;
END;
$$;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_blind_sheet;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_blind_sheet(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(p_token_hash text,p_device_id uuid,p_authority_id uuid,
  p_authority_epoch bigint,p_query text,p_filters jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; outlet uuid; n integer; data jsonb; more boolean:=false; cursor_value text; watermark bigint;
BEGIN
  IF p_query IS DISTINCT FROM 'stock.blind_count_sheet' THEN
    RETURN bar_local.query_dispatch_before_blind_sheet(p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  c:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities,'inventory.view');
  PERFORM bar_local.assert_operation_addon(p_query);
  outlet:=bar_local.query_outlet(c,COALESCE(p_filters,'{}'::jsonb));
  n:=bar_local.query_limit(COALESCE(p_filters,'{}'::jsonb),100,500);
  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.lot_id),'[]'::jsonb) INTO data FROM (
    SELECT l.id AS lot_id,l.product_id,p.name AS inventory_item_name,p.unit,l.lot_code,l.expires_on,
      p.version AS expected_product_version,COALESCE(sb.version,0) AS expected_stock_version,
      l.version AS expected_lot_version,l.conversion_version AS expected_conversion_version,
      (l.conversion_version IS NOT NULL AND cv.version IS NOT NULL) AS count_uses_bottles,
      (p.active AND p.track_stock AND l.source_kind<>'manual_registration'
        AND (l.origin_movement_id IS NOT NULL OR l.source_kind='legacy_unallocated')
        AND (l.conversion_version IS NULL OR cv.version IS NOT NULL)) AS countable
    FROM bar_local.stock_lots l JOIN bar_local.products p ON p.id=l.product_id AND p.business_id=l.business_id
    LEFT JOIN bar_local.stock_balances sb ON sb.business_id=l.business_id AND sb.outlet_id=l.outlet_id AND sb.product_id=l.product_id
    LEFT JOIN bar_local.stock_unit_conversion_versions cv ON cv.business_id=l.business_id AND cv.outlet_id=l.outlet_id
      AND cv.product_id=l.product_id AND cv.version=l.conversion_version
    WHERE l.business_id=c.business_id AND l.outlet_id=outlet
      AND (p_filters->>'cursor' IS NULL OR l.id::text>p_filters->>'cursor')
    ORDER BY l.id LIMIT n+1
  ) x;
  IF jsonb_array_length(data)>n THEN data:=data-n; more:=true; cursor_value:=data->-1->>'lot_id'; END IF;
  SELECT commit_sequence INTO watermark FROM bar_local.authority_counter WHERE singleton;
  RETURN jsonb_build_object('data',data,'pagination',jsonb_build_object('has_more',more,'next_cursor',cursor_value),
    'snapshot_watermark',COALESCE(watermark,0),'scope',jsonb_build_object('business_id',c.business_id,'outlet_id',outlet,
      'device_id',c.device_id,'actor_staff_id',c.staff_id,'role',c.role),'complete',true,'unavailable','[]'::jsonb,
    'as_of',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
