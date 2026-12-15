-- Manager-approved blind liquor count reconciliations for local Stock Pro.
-- The counter submits only the physical quantity, exact lot/product identity,
-- and the versions hidden from the counting form. The server reads the
-- authoritative lot cost and balances, writes one movement and audit record,
-- and preserves the exact operation result for retry.

CREATE TABLE bar_local.liquor_count_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  product_id uuid NOT NULL REFERENCES bar_local.products(id),
  lot_id uuid NOT NULL REFERENCES bar_local.stock_lots(id),
  operation_id uuid NOT NULL UNIQUE,
  stock_movement_id uuid REFERENCES bar_local.stock_movements(id),
  approval_id uuid NOT NULL UNIQUE REFERENCES bar_local.approvals(id),
  business_date date NOT NULL,
  counted_by uuid NOT NULL REFERENCES bar_local.staff(id),
  approved_by uuid NOT NULL REFERENCES bar_local.staff(id),
  product_version integer NOT NULL CHECK (product_version > 0),
  expected_quantity numeric(18,6) NOT NULL CHECK (expected_quantity >= 0),
  counted_quantity numeric(18,6) NOT NULL CHECK (counted_quantity >= 0),
  variance_quantity numeric(18,6) NOT NULL,
  unit_cost numeric(18,6) CHECK (unit_cost >= 0),
  variance_value numeric(18,2) CHECK (variance_value >= 0),
  cost_complete boolean NOT NULL,
  disposition_code text NOT NULL CHECK (disposition_code IN ('waste','comp','unexplained')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (counted_by <> approved_by),
  CHECK (variance_quantity=counted_quantity-expected_quantity),
  CHECK ((cost_complete AND unit_cost IS NOT NULL AND variance_value IS NOT NULL)
      OR (NOT cost_complete AND unit_cost IS NULL AND variance_value IS NULL))
);
CREATE INDEX liquor_count_records_scope_date_idx
  ON bar_local.liquor_count_records (business_id,outlet_id,business_date,created_at,id);
ALTER TABLE bar_local.liquor_count_records OWNER TO bar_local_migrator;
REVOKE ALL ON TABLE bar_local.liquor_count_records FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.cmd_stock_liquor_count(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_product bar_local.products%ROWTYPE;
  v_lot bar_local.stock_lots%ROWTYPE;
  v_balance numeric(18,6);
  v_lot_total numeric(18,6);
  v_balance_version integer;
  v_counted numeric(18,6);
  v_delta numeric(18,6);
  v_unit_cost numeric(18,6);
  v_variance_value numeric(18,2);
  v_cost_complete boolean;
  v_approval_id uuid;
  v_approver uuid;
  v_count_id uuid:=gen_random_uuid();
  v_movement_id uuid;
  v_result jsonb;
  v_error jsonb;
  v_code text;
  v_message text;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_feature('inventory_advanced');
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'inventory.manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF v_payload->>'disposition_code' IS NULL OR v_payload->>'disposition_code' NOT IN ('waste','comp','unexplained')
       OR length(btrim(COALESCE(v_payload->>'reason',''))) NOT BETWEEN 1 AND 500 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose a manager disposition and enter a reason of 1 to 500 characters.');
    END IF;
    v_counted:=NULLIF(v_payload->>'counted_quantity','')::numeric;
    IF v_counted IS NULL OR v_counted<0 OR v_counted<>round(v_counted,6)
       OR v_counted>999999999999.999999
       OR NULLIF(v_payload->>'expected_product_version','') IS NULL
       OR NULLIF(v_payload->>'expected_lot_version','') IS NULL
       OR NULLIF(v_payload->>'expected_stock_version','') IS NULL THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter a valid physical quantity and refresh the item, lot and stock versions before counting.');
    END IF;

    v_approval_id:=bar_local.consume_approval((v_payload->>'approval_id')::uuid,p_approval_hash,'inventory.approve',
      v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id);
    SELECT approved_by INTO v_approver FROM bar_local.approvals WHERE id=v_approval_id;
    IF v_approver IS NULL OR v_approver=v_ctx.staff_id THEN
      PERFORM bar_local.raise_business('MAKER_CHECKER_VIOLATION','A different active manager must approve this physical stock count.');
    END IF;

    SELECT * INTO v_product FROM bar_local.products
     WHERE id=(v_payload->>'product_id')::uuid AND business_id=v_ctx.business_id FOR SHARE;
    IF NOT FOUND OR v_product.active IS NOT TRUE OR v_product.track_stock IS NOT TRUE THEN
      PERFORM bar_local.raise_business('STOCK_ITEM_NOT_FOUND','This active stock item is unavailable in the authenticated Bar. Refresh Stock Pro.');
    END IF;
    IF v_product.version IS DISTINCT FROM (v_payload->>'expected_product_version')::integer THEN
      PERFORM bar_local.raise_business('STALE_VERSION','The stock item settings or unit changed during this count. Refresh the lot and recount before requesting approval.');
    END IF;

    -- Sales and other stock commands lock product, balance, then its lots.
    -- Keep the same order so a busy till cannot deadlock the count.
    INSERT INTO bar_local.stock_balances(business_id,outlet_id,product_id,quantity)
    VALUES(v_ctx.business_id,v_ctx.outlet_id,v_product.id,0) ON CONFLICT DO NOTHING;
    SELECT quantity,version INTO v_balance,v_balance_version FROM bar_local.stock_balances
     WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id FOR UPDATE;
    IF v_balance_version IS DISTINCT FROM (v_payload->>'expected_stock_version')::integer THEN
      PERFORM bar_local.raise_business('STOCK_VERSION_CONFLICT','Stock changed during the blind count. Refresh the lot and repeat the physical count; nothing was posted.');
    END IF;

    PERFORM 1 FROM bar_local.stock_lots
     WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id
     ORDER BY expires_on ASC NULLS LAST,created_at,id FOR UPDATE;
    SELECT COALESCE(sum(remaining_quantity) FILTER(WHERE source_kind<>'manual_registration'),0)
      INTO v_lot_total FROM bar_local.stock_lots
     WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id;
    IF v_lot_total IS DISTINCT FROM v_balance THEN
      PERFORM bar_local.raise_business('STOCK_LOT_BALANCE_MISMATCH','The outlet balance does not match its traceable lot ledger. Stop and reconcile stock before posting a physical count.');
    END IF;

    SELECT * INTO v_lot FROM bar_local.stock_lots
     WHERE id=(v_payload->>'lot_id')::uuid AND business_id=v_ctx.business_id
       AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('LOT_NOT_FOUND','The counted lot is no longer available in this Bar outlet. Refresh the lot list.');
    END IF;
    IF v_lot.version IS DISTINCT FROM (v_payload->>'expected_lot_version')::integer THEN
      PERFORM bar_local.raise_business('STALE_VERSION','This lot changed during the blind count. Refresh it and recount before requesting approval.');
    END IF;
    v_delta:=v_counted-v_lot.remaining_quantity;
    IF v_delta>=0 AND v_payload->>'disposition_code'<>'unexplained' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','A zero or positive count difference cannot be recorded as waste or a comp. Use unexplained variance and describe the evidence.');
    END IF;
    SELECT m.unit_cost INTO v_unit_cost FROM bar_local.stock_movements m
     WHERE m.id=v_lot.origin_movement_id AND m.business_id=v_ctx.business_id AND m.outlet_id=v_ctx.outlet_id;
    v_cost_complete:=v_unit_cost IS NOT NULL AND v_unit_cost>=0;
    IF v_cost_complete THEN v_variance_value:=round(abs(v_delta)*v_unit_cost,2); END IF;

    IF v_delta<>0 THEN
      IF v_balance+v_delta<0 THEN
        PERFORM bar_local.raise_business('INSUFFICIENT_STOCK','The physical count would make the outlet stock balance negative. Refresh and reconcile the counted lots.');
      END IF;
      UPDATE bar_local.stock_balances SET quantity=quantity+v_delta,version=version+1,updated_at=now()
       WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id;
      INSERT INTO bar_local.stock_movements
        (business_id,outlet_id,product_id,delta,reason,operation_id,business_date,unit_cost,lot_code,expires_on,reference,lot_id)
      VALUES(v_ctx.business_id,v_ctx.outlet_id,v_product.id,v_delta,
        CASE WHEN v_delta<0 THEN 'stock.waste' ELSE 'stock.stocktake' END,
        (p_envelope->>'operation_id')::uuid,bar_local.current_business_date(),v_unit_cost,v_lot.lot_code,v_lot.expires_on,
        'Liquor blind count '||v_count_id::text||'; disposition='||(v_payload->>'disposition_code')||'; '||btrim(v_payload->>'reason'),
        CASE WHEN v_delta<0 THEN v_lot.id ELSE NULL END)
      RETURNING id INTO v_movement_id;
      IF v_delta>0 THEN
        -- The positive count is retained as a separate, explicitly observed
        -- surplus lot. Link its parent for traceability without claiming its
        -- original receipt provenance.
        UPDATE bar_local.stock_lots SET parent_lot_id=v_lot.id,
          provenance='Physical count surplus linked to lot '||COALESCE(v_lot.lot_code,v_lot.id::text)||'; original receipt provenance is not inferred.'
         WHERE origin_movement_id=v_movement_id AND business_id=v_ctx.business_id
           AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id;
      END IF;
    END IF;

    INSERT INTO bar_local.liquor_count_records
      (id,business_id,outlet_id,product_id,lot_id,operation_id,stock_movement_id,approval_id,business_date,
       counted_by,approved_by,product_version,expected_quantity,counted_quantity,variance_quantity,unit_cost,variance_value,
       cost_complete,disposition_code,reason)
    VALUES(v_count_id,v_ctx.business_id,v_ctx.outlet_id,v_product.id,v_lot.id,(p_envelope->>'operation_id')::uuid,
       v_movement_id,v_approval_id,bar_local.current_business_date(),v_ctx.staff_id,v_approver,
       v_product.version,v_lot.remaining_quantity,v_counted,v_delta,CASE WHEN v_cost_complete THEN v_unit_cost END,
       CASE WHEN v_cost_complete THEN v_variance_value END,v_cost_complete,v_payload->>'disposition_code',btrim(v_payload->>'reason'));

    v_result:=jsonb_build_object('count_record_id',v_count_id,'product_id',v_product.id,'product_name',v_product.name,
      'lot_id',v_lot.id,'lot_code',v_lot.lot_code,'unit',v_product.unit,
      'expected_quantity',v_lot.remaining_quantity::text,'counted_quantity',v_counted::text,
      'variance_quantity',v_delta::text,'cost_complete',v_cost_complete,
      'variance_value',CASE WHEN v_cost_complete THEN v_variance_value::text ELSE NULL END,
      'product_version',v_product.version,
      'disposition_code',v_payload->>'disposition_code','counted_by',v_ctx.staff_id,'approved_by',v_approver,
      'business_date',bar_local.current_business_date(),'movement_id',v_movement_id);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'stock.liquor_count',(p_envelope->>'operation_id')::uuid,
      jsonb_build_object('lot_id',v_lot.id,'lot_version',v_lot.version,'stock_version',v_balance_version,'product_version',v_product.version,
        'recorded_quantity',v_lot.remaining_quantity::text,'counted_quantity',v_counted::text),v_result);
    v_result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','stock.liquor_count','payload',v_result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_result,'result',v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN invalid_text_representation OR numeric_value_out_of_range OR check_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'VALIDATION_FAILED','The liquor count contains an invalid quantity, lot, version or disposition. Refresh the count and review it.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_stock_liquor_count(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_liquor_count(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_stock_liquor_count(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES('cmd_stock_liquor_count') ON CONFLICT DO NOTHING;

-- Add cost and stock snapshot facts to the existing lot read. The product
-- balance's optimistic version is echoed by the client, while the server
-- remains responsible for comparing it under lock at count submission.
CREATE OR REPLACE FUNCTION bar_local.stock_lot_balances_report(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_outlet uuid;
  v_data jsonb;
  v_limit integer;
  v_more boolean:=false;
  v_next text;
  v_today date;
BEGIN
  v_ctx:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'inventory.view');
  v_outlet:=bar_local.query_outlet(v_ctx,COALESCE(p_filters,'{}'::jsonb));
  v_limit:=bar_local.query_limit(COALESCE(p_filters,'{}'::jsonb),100,500);
  v_today:=bar_local.current_business_date();
  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.lot_id),'[]'::jsonb) INTO v_data FROM (
    SELECT l.id AS lot_id,l.product_id,p.sku,p.name,l.lot_code,l.expires_on,
      l.received_quantity::text AS received_quantity,(l.received_quantity-l.remaining_quantity)::text AS allocated_quantity,
      l.remaining_quantity::text AS remaining_quantity,l.source_kind,l.sale_eligible,l.version,l.parent_lot_id,l.provenance,
      m.reference AS supplier_reference,m.unit_cost::text AS unit_cost,l.created_at,
      CASE WHEN NOT l.sale_eligible THEN 'quarantined' WHEN l.expires_on IS NULL THEN 'no_expiry'
        WHEN l.expires_on<v_today THEN 'expired' WHEN l.expires_on<=v_today+30 THEN 'expiring_soon' ELSE 'in_date' END AS expiry_status
    FROM bar_local.stock_lots l JOIN bar_local.products p ON p.id=l.product_id AND p.business_id=l.business_id
    LEFT JOIN bar_local.stock_movements m ON m.id=l.origin_movement_id
    WHERE l.business_id=v_ctx.business_id AND l.outlet_id=v_outlet
      AND (p_filters->>'cursor' IS NULL OR l.id::text>p_filters->>'cursor')
    ORDER BY l.id LIMIT v_limit+1
  ) x;
  IF jsonb_array_length(v_data)>v_limit THEN v_data:=v_data-v_limit;v_more:=true;v_next:=v_data->-1->>'lot_id';END IF;
  RETURN jsonb_build_object('data',v_data,'pagination',jsonb_build_object('has_more',v_more,'next_cursor',v_next),
    'snapshot_watermark',(SELECT commit_sequence FROM bar_local.authority_counter WHERE singleton),
    'scope',jsonb_build_object('business_id',v_ctx.business_id,'outlet_id',v_outlet,'device_id',v_ctx.device_id,
      'actor_staff_id',v_ctx.staff_id,'role',v_ctx.role),
    'as_of',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'business_date',v_today,
    'complete',true,'unavailable','[]'::jsonb,
    'quantity_semantics','remaining_quantity is the current lot ledger balance; historical/unknown receipt cost remains unavailable.');
END;
$$;
ALTER FUNCTION bar_local.stock_lot_balances_report(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.stock_lot_balances_report(text,uuid,uuid,bigint,jsonb) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.stock_lot_balances_report(text,uuid,uuid,bigint,jsonb) TO bar_local_runtime;

-- Read-only latest counts with the stock movements between successive count
-- observations. Missing cost evidence remains NULL and cannot appear as zero.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_liquor_count_report;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_liquor_count_report(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_outlet uuid;
  v_from date;
  v_to date;
  v_limit integer;
  v_cursor text;
  v_data jsonb;
  v_more boolean:=false;
  v_next text;
  v_watermark bigint;
  v_scope jsonb;
  v_as_of text;
BEGIN
  IF p_query IS DISTINCT FROM 'reports.liquor_count_variance' THEN
    RETURN bar_local.query_dispatch_before_liquor_count_report(p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  v_ctx:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_feature('inventory_advanced');
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'inventory.view');
  v_outlet:=bar_local.query_outlet(v_ctx,COALESCE(p_filters,'{}'::jsonb));
  v_from:=COALESCE(NULLIF(p_filters->>'from','')::date,bar_local.current_business_date()-30);
  v_to:=COALESCE(NULLIF(p_filters->>'to','')::date,bar_local.current_business_date());
  IF v_to<v_from THEN PERFORM bar_local.raise_business('VALIDATION_FAILED','The report end date must be on or after the start date.');END IF;
  v_limit:=bar_local.query_limit(COALESCE(p_filters,'{}'::jsonb),100,500);
  v_cursor:=NULLIF(p_filters->>'cursor','');
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of:=to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope:=jsonb_build_object('business_id',v_ctx.business_id,'outlet_id',v_outlet,
    'actor_staff_id',v_ctx.staff_id,'role',v_ctx.role,'device_id',v_ctx.device_id);
  WITH scoped AS (
    SELECT c.*,lag(c.created_at) OVER(PARTITION BY c.lot_id ORDER BY c.created_at,c.id) AS prior_count_at
    FROM bar_local.liquor_count_records c
    WHERE c.business_id=v_ctx.business_id AND c.outlet_id=v_outlet AND c.business_date<=v_to
  ), movement_totals AS (
    SELECT c.id AS count_id,m.reason,m.reference,e.event_kind,e.linked_lot_id,sum(e.delta_quantity) AS net_quantity,
      count(*) FILTER(WHERE m.unit_cost IS NULL)::integer AS uncosted_rows,
      sum(abs(e.delta_quantity)*m.unit_cost) AS frozen_cost
    FROM scoped c
    JOIN bar_local.stock_lot_events e ON e.lot_id=c.lot_id
    JOIN bar_local.stock_movements m ON m.id=e.stock_movement_id
      AND m.business_id=c.business_id AND m.outlet_id=c.outlet_id
    JOIN bar_local.stock_lots l ON l.id=c.lot_id
    WHERE m.operation_id<>c.operation_id
      AND m.created_at>COALESCE(c.prior_count_at,l.created_at) AND m.created_at<=c.created_at
    GROUP BY c.id,m.reason,m.reference,e.event_kind,e.linked_lot_id
  ), movement_json AS (
    SELECT count_id,jsonb_agg(jsonb_build_object('reason',reason,'reference',reference,'event_kind',event_kind,
      'linked_lot_id',linked_lot_id,'quantity',round(net_quantity,6)::text,
      'frozen_cost',CASE WHEN uncosted_rows>0 THEN NULL ELSE round(frozen_cost,2)::text END) ORDER BY reason,reference,event_kind) AS movement_breakdown
    FROM movement_totals GROUP BY count_id
  ), rows AS (
    SELECT c.id::text AS cursor_key,c.id,c.business_date::text,c.created_at,c.product_id,p.name AS item_name,p.unit,
      c.lot_id,l.lot_code,l.source_kind,l.provenance,origin.reason AS origin_reason,origin.reference AS origin_reference,
      origin.unit_cost::text AS origin_unit_cost,c.product_version,c.expected_quantity::text,c.counted_quantity::text,c.variance_quantity::text,
      c.variance_value::text,c.cost_complete,c.unit_cost::text,c.disposition_code,c.reason,
      c.counted_by,COALESCE(counter.display_name,'Unknown operator') AS counted_by_name,
      c.approved_by,COALESCE(manager.display_name,'Unknown manager') AS approved_by_name,
      c.operation_id,c.stock_movement_id,COALESCE(mj.movement_breakdown,'[]'::jsonb) AS movement_breakdown
    FROM scoped c JOIN bar_local.products p ON p.id=c.product_id AND p.business_id=c.business_id
    JOIN bar_local.stock_lots l ON l.id=c.lot_id AND l.business_id=c.business_id AND l.outlet_id=c.outlet_id
    LEFT JOIN bar_local.stock_movements origin ON origin.id=l.origin_movement_id
    LEFT JOIN bar_local.staff counter ON counter.id=c.counted_by AND counter.business_id=c.business_id
    LEFT JOIN bar_local.staff manager ON manager.id=c.approved_by AND manager.business_id=c.business_id
    LEFT JOIN movement_json mj ON mj.count_id=c.id
    WHERE c.business_date BETWEEN v_from AND v_to AND (v_cursor IS NULL OR c.id::text>v_cursor)
    ORDER BY c.id LIMIT v_limit+1
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(rows) ORDER BY rows.cursor_key),'[]'::jsonb) INTO v_data FROM rows;
  IF jsonb_array_length(v_data)>v_limit THEN v_data:=v_data-v_limit;v_more:=true;v_next:=v_data->-1->>'cursor_key';END IF;
  RETURN jsonb_build_object('data',v_data,'pagination',jsonb_build_object('has_more',v_more,'next_cursor',v_next),
    'snapshot_watermark',COALESCE(v_watermark,0),'scope',v_scope,'as_of',v_as_of,
    'business_date',bar_local.current_business_date(),'complete',true,'unavailable','[]'::jsonb,
    'cost_semantics','Variance cost uses the counted lot origin movement unit cost; unknown provenance or missing cost remains unavailable.');
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
