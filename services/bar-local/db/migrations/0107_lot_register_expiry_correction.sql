-- Direct, audited lot registration and expiry correction for the local Bar.
-- Registered lots are traceability-only metadata: they never create a stock
-- movement, never change stock_balances on-hand, and never enter FEFO
-- allocation, so they cannot double-count physical stock. Corrections are
-- version-guarded, replay-safe and audited with old/new dates and a reason.
ALTER TABLE bar_local.stock_lots
  DROP CONSTRAINT IF EXISTS stock_lots_source_kind_check;
ALTER TABLE bar_local.stock_lots
  ADD CONSTRAINT stock_lots_source_kind_check CHECK (source_kind IN
    ('legacy_unallocated','stock.receive','purchase.receive','stock.transfer.in',
     'stocktake_surplus','sale.return.restock','sale_return_quarantine',
     'other_positive','manual_registration'));
ALTER TABLE bar_local.stock_lots
  ADD COLUMN IF NOT EXISTS unit_cost numeric(14,4);

ALTER TABLE bar_local.stock_lot_events
  DROP CONSTRAINT IF EXISTS stock_lot_events_event_kind_check;
ALTER TABLE bar_local.stock_lot_events
  ADD CONSTRAINT stock_lot_events_event_kind_check CHECK (event_kind IN
    ('opening_unknown','receipt','allocate','waste','transfer_in','return_restore',
     'return_quarantine','other_positive','register','expiry_corrected'));

-- Re-state the FEFO trigger so metadata-only manual registrations are never
-- consumed as if they were physical stock. This is the 0101 definition with a
-- single additional exclusion in the allocation cursor.
CREATE OR REPLACE FUNCTION bar_local.stock_lot_movement_trigger()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,bar_local AS $$
DECLARE
  v_lot record;
  v_source record;
  v_original record;
  v_take numeric(18,6);
  v_transfer_total numeric(18,6) := 0;
  v_remaining numeric(18,6);
  v_expiry date;
  v_sale_eligible boolean;
  v_source_kind text;
  v_event_kind text;
  v_lot_id uuid;
  v_return_remaining numeric(18,6);
  v_business_date date;
BEGIN
  IF NEW.delta > 0 THEN
    IF NEW.reason IN ('stock.receive','purchase.receive') THEN
      v_source_kind := NEW.reason;
      v_sale_eligible := true;
      v_event_kind := 'receipt';
      v_expiry := NEW.expires_on;
      INSERT INTO bar_local.stock_lots
        (business_id,outlet_id,product_id,origin_movement_id,lot_code,expires_on,
         received_quantity,remaining_quantity,source_kind,sale_eligible,provenance)
      VALUES (NEW.business_id,NEW.outlet_id,NEW.product_id,NEW.id,NEW.lot_code,NEW.expires_on,
         NEW.delta,NEW.delta,v_source_kind,v_sale_eligible,COALESCE(NEW.reference,'Supplier reference not recorded.'))
      RETURNING id INTO v_lot_id;
      INSERT INTO bar_local.stock_lot_events
        (business_id,outlet_id,product_id,lot_id,stock_movement_id,event_kind,delta_quantity,reference)
      VALUES (NEW.business_id,NEW.outlet_id,NEW.product_id,v_lot_id,NEW.id,v_event_kind,NEW.delta,NEW.reference);
      RETURN NEW;
    ELSIF NEW.reason = 'stock.transfer.in' THEN
      FOR v_source IN
        SELECT e.lot_id, -e.delta_quantity AS quantity, l.lot_code, l.expires_on,
               l.sale_eligible, l.provenance
          FROM bar_local.stock_lot_events e
          JOIN bar_local.stock_movements source_movement ON source_movement.id=e.stock_movement_id
          JOIN bar_local.stock_lots l ON l.id=e.lot_id
         WHERE source_movement.business_id=NEW.business_id
           AND source_movement.outlet_id=NULLIF(NEW.reference,'')::uuid
           AND source_movement.product_id=NEW.product_id
           AND source_movement.operation_id=NEW.operation_id
           AND source_movement.reason='stock.transfer'
           AND e.event_kind='allocate'
         ORDER BY l.expires_on ASC NULLS LAST,l.created_at,l.id
      LOOP
        INSERT INTO bar_local.stock_lots
          (business_id,outlet_id,product_id,origin_movement_id,parent_lot_id,lot_code,expires_on,
           received_quantity,remaining_quantity,source_kind,sale_eligible,provenance)
        VALUES (NEW.business_id,NEW.outlet_id,NEW.product_id,NEW.id,v_source.lot_id,v_source.lot_code,v_source.expires_on,
           v_source.quantity,v_source.quantity,'stock.transfer.in',v_source.sale_eligible,
           'Transferred from outlet '||NEW.reference||'; '||v_source.provenance)
        RETURNING id INTO v_lot_id;
        INSERT INTO bar_local.stock_lot_events
          (business_id,outlet_id,product_id,lot_id,stock_movement_id,event_kind,delta_quantity,linked_lot_id,reference)
        VALUES (NEW.business_id,NEW.outlet_id,NEW.product_id,v_lot_id,NEW.id,'transfer_in',v_source.quantity,v_source.lot_id,NEW.reference);
        v_transfer_total := v_transfer_total+v_source.quantity;
      END LOOP;
      IF v_transfer_total<>NEW.delta THEN
        PERFORM bar_local.raise_business('STOCK_LOT_TRANSFER_MISMATCH',
          'The source lot allocation does not match the stock transfer. No destination stock was recorded.');
      END IF;
      RETURN NEW;
    ELSIF NEW.reason = 'sale.return.restock' THEN
      v_return_remaining := NEW.delta;
      v_business_date := bar_local.current_business_date();
      IF NEW.reference ~* '^[0-9a-f-]{36}:line:[0-9a-f-]{36}$' THEN
        SELECT sl.id,sl.product_id,s.operation_id,
               (SELECT count(*) FROM bar_local.sale_lines same_product
                 WHERE same_product.sale_id=s.id AND same_product.product_id=sl.product_id) AS same_product_lines
          INTO v_original
          FROM bar_local.sales s
          JOIN bar_local.sale_lines sl ON sl.sale_id=s.id
         WHERE s.id=split_part(NEW.reference,':',1)::uuid
           AND sl.id=split_part(NEW.reference,':',3)::uuid
           AND s.business_id=NEW.business_id AND s.outlet_id=NEW.outlet_id;
        IF FOUND AND v_original.same_product_lines=1 THEN
          FOR v_source IN
            SELECT sm.id AS source_movement_id,e.lot_id,l.lot_code,l.expires_on,l.sale_eligible,
                   -e.delta_quantity AS allocated_quantity,
                   COALESCE((SELECT sum(returned.delta_quantity)
                               FROM bar_local.stock_lot_events returned
                              WHERE returned.event_kind IN ('return_restore','return_quarantine')
                                AND returned.reference=sm.id::text AND returned.linked_lot_id=e.lot_id),0) AS restored_quantity,
                   l.provenance
              FROM bar_local.stock_movements sm
              JOIN bar_local.stock_lot_events e ON e.stock_movement_id=sm.id AND e.event_kind='allocate'
              JOIN bar_local.stock_lots l ON l.id=e.lot_id
             WHERE sm.business_id=NEW.business_id AND sm.outlet_id=NEW.outlet_id
               AND sm.operation_id=v_original.operation_id AND sm.product_id=NEW.product_id
               AND ((sm.reason='sale.depletion' AND sm.product_id=v_original.product_id)
                 OR (sm.reason='sale.recipe.depletion' AND sm.reference=v_original.product_id::text))
             ORDER BY l.expires_on ASC NULLS LAST,l.created_at,l.id
          LOOP
            EXIT WHEN v_return_remaining<=0;
            v_take:=LEAST(v_return_remaining,v_source.allocated_quantity-v_source.restored_quantity);
            IF v_take<=0 THEN CONTINUE; END IF;
            v_sale_eligible:=v_source.sale_eligible AND (v_source.expires_on IS NULL OR v_source.expires_on>=v_business_date);
            INSERT INTO bar_local.stock_lots
              (business_id,outlet_id,product_id,origin_movement_id,parent_lot_id,lot_code,expires_on,
               received_quantity,remaining_quantity,source_kind,sale_eligible,provenance)
            VALUES (NEW.business_id,NEW.outlet_id,NEW.product_id,NEW.id,v_source.lot_id,v_source.lot_code,v_source.expires_on,
               v_take,v_take,'sale.return.restock',v_sale_eligible,
               'Returned from sale line '||NEW.reference||'; original lot provenance preserved. '||v_source.provenance)
            RETURNING id INTO v_lot_id;
            INSERT INTO bar_local.stock_lot_events
              (business_id,outlet_id,product_id,lot_id,stock_movement_id,event_kind,delta_quantity,linked_lot_id,reference)
            VALUES (NEW.business_id,NEW.outlet_id,NEW.product_id,v_lot_id,NEW.id,
               CASE WHEN v_sale_eligible THEN 'return_restore' ELSE 'return_quarantine' END,
               v_take,v_source.lot_id,v_source.source_movement_id::text);
            v_return_remaining:=v_return_remaining-v_take;
          END LOOP;
        END IF;
      END IF;
      IF v_return_remaining>0 THEN
        INSERT INTO bar_local.stock_lots
          (business_id,outlet_id,product_id,origin_movement_id,lot_code,expires_on,
           received_quantity,remaining_quantity,source_kind,sale_eligible,provenance)
        VALUES (NEW.business_id,NEW.outlet_id,NEW.product_id,NEW.id,NEW.lot_code,NEW.expires_on,
           v_return_remaining,v_return_remaining,'sale_return_quarantine',false,
           'Returned stock whose original lot could not be identified is held for inspection.')
        RETURNING id INTO v_lot_id;
        INSERT INTO bar_local.stock_lot_events
          (business_id,outlet_id,product_id,lot_id,stock_movement_id,event_kind,delta_quantity,reference)
        VALUES (NEW.business_id,NEW.outlet_id,NEW.product_id,v_lot_id,NEW.id,'return_quarantine',v_return_remaining,NEW.reference);
      END IF;
      RETURN NEW;
    ELSE
      v_source_kind := CASE WHEN NEW.reason='stock.stocktake' THEN 'stocktake_surplus' ELSE 'other_positive' END;
      v_event_kind := 'other_positive';
      v_sale_eligible := true;
      INSERT INTO bar_local.stock_lots
        (business_id,outlet_id,product_id,origin_movement_id,lot_code,expires_on,
         received_quantity,remaining_quantity,source_kind,sale_eligible,provenance)
      VALUES (NEW.business_id,NEW.outlet_id,NEW.product_id,NEW.id,NEW.lot_code,NEW.expires_on,
         NEW.delta,NEW.delta,v_source_kind,v_sale_eligible,
         'Positive stock movement without receipt lot provenance.')
      RETURNING id INTO v_lot_id;
      INSERT INTO bar_local.stock_lot_events
        (business_id,outlet_id,product_id,lot_id,stock_movement_id,event_kind,delta_quantity,reference)
      VALUES (NEW.business_id,NEW.outlet_id,NEW.product_id,v_lot_id,NEW.id,v_event_kind,NEW.delta,NEW.reference);
      RETURN NEW;
    END IF;
  END IF;

  v_remaining := -NEW.delta;
  IF NEW.reason='stock.waste' AND NEW.lot_id IS NOT NULL THEN
    SELECT id,remaining_quantity INTO v_lot
      FROM bar_local.stock_lots
     WHERE id=NEW.lot_id AND business_id=NEW.business_id AND outlet_id=NEW.outlet_id AND product_id=NEW.product_id
     FOR UPDATE;
    IF NOT FOUND OR v_lot.remaining_quantity<v_remaining THEN
      PERFORM bar_local.raise_business('INSUFFICIENT_LOT_STOCK',
        'The selected lot does not have enough remaining stock for this waste. Refresh lot balances and retry with a new operation.');
    END IF;
    UPDATE bar_local.stock_lots SET remaining_quantity=remaining_quantity-v_remaining,version=version+1 WHERE id=v_lot.id;
    INSERT INTO bar_local.stock_lot_events
      (business_id,outlet_id,product_id,lot_id,stock_movement_id,event_kind,delta_quantity,reference)
    VALUES (NEW.business_id,NEW.outlet_id,NEW.product_id,v_lot.id,NEW.id,'waste',-v_remaining,NEW.reference);
    RETURN NEW;
  END IF;
  FOR v_lot IN
    SELECT id,remaining_quantity
      FROM bar_local.stock_lots
     WHERE business_id=NEW.business_id AND outlet_id=NEW.outlet_id AND product_id=NEW.product_id
       AND remaining_quantity > 0
       AND source_kind <> 'manual_registration'
       AND (NEW.reason NOT IN ('sale.depletion','sale.recipe.depletion','prep.consumption') OR
            (sale_eligible AND (expires_on IS NULL OR expires_on >= NEW.business_date)))
     ORDER BY expires_on ASC NULLS LAST,created_at,id
     FOR UPDATE
  LOOP
    EXIT WHEN v_remaining <= 0;
    v_take := LEAST(v_remaining,v_lot.remaining_quantity);
    UPDATE bar_local.stock_lots SET remaining_quantity=remaining_quantity-v_take,version=version+1 WHERE id=v_lot.id;
    INSERT INTO bar_local.stock_lot_events
      (business_id,outlet_id,product_id,lot_id,stock_movement_id,event_kind,delta_quantity,reference)
    VALUES (NEW.business_id,NEW.outlet_id,NEW.product_id,v_lot.id,NEW.id,'allocate',-v_take,NEW.reason);
    v_remaining := v_remaining-v_take;
  END LOOP;
  IF v_remaining > 0 THEN
    PERFORM bar_local.raise_business('INSUFFICIENT_LOT_STOCK',
      'Available in-date stock lots do not cover this movement. Review expiry and unknown-provenance stock before continuing.');
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.stock_lot_movement_trigger() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.stock_lot_movement_trigger() FROM PUBLIC,bar_local_runtime;

-- Expose the stored unit cost on the lot balance report so the expiry screen
-- can display the operator-recorded value without deriving it from a movement.
CREATE OR REPLACE FUNCTION bar_local.stock_lot_balances_report(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_outlet uuid;
  v_data jsonb;
  v_limit integer;
  v_more boolean := false;
  v_next text;
  v_today date;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'inventory.view');
  v_outlet := bar_local.query_outlet(v_ctx,COALESCE(p_filters,'{}'::jsonb));
  v_limit := bar_local.query_limit(COALESCE(p_filters,'{}'::jsonb),100,500);
  v_today := bar_local.current_business_date();
  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.lot_id),'[]'::jsonb)
    INTO v_data
    FROM (
      SELECT l.id AS lot_id,l.product_id,p.sku,p.name,l.lot_code,l.expires_on,
             l.received_quantity::text AS received_quantity,
             (l.received_quantity-l.remaining_quantity)::text AS allocated_quantity,
             l.remaining_quantity::text AS remaining_quantity,
             CASE WHEN l.unit_cost IS NULL THEN NULL ELSE l.unit_cost::text END AS unit_cost,
             l.source_kind,l.sale_eligible,l.version,
             l.parent_lot_id,l.provenance,
             m.reference AS supplier_reference,l.created_at,
             CASE WHEN NOT l.sale_eligible THEN 'quarantined'
                  WHEN l.expires_on IS NULL THEN 'no_expiry'
                  WHEN l.expires_on<v_today THEN 'expired'
                  WHEN l.expires_on<=v_today+30 THEN 'expiring_soon'
                  ELSE 'in_date' END AS expiry_status
        FROM bar_local.stock_lots l
        JOIN bar_local.products p ON p.id=l.product_id AND p.business_id=l.business_id
        LEFT JOIN bar_local.stock_movements m ON m.id=l.origin_movement_id
       WHERE l.business_id=v_ctx.business_id AND l.outlet_id=v_outlet
           AND (p_filters->>'cursor' IS NULL OR l.id::text>p_filters->>'cursor')
       ORDER BY l.id
       LIMIT v_limit+1
    ) x;
  IF jsonb_array_length(v_data)>v_limit THEN
    v_data:=v_data-v_limit;
    v_more:=true;
    v_next:=v_data->-1->>'lot_id';
  END IF;
  RETURN jsonb_build_object(
    'data',v_data,'pagination',jsonb_build_object('has_more',v_more,'next_cursor',v_next),
    'snapshot_watermark',(SELECT commit_sequence FROM bar_local.authority_counter WHERE singleton),
    'scope',jsonb_build_object('business_id',v_ctx.business_id,'outlet_id',v_outlet,
      'device_id',v_ctx.device_id,'actor_staff_id',v_ctx.staff_id,'role',v_ctx.role),
    'as_of',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'business_date',v_today,'complete',true,'unavailable','[]'::jsonb,
    'quantity_semantics','remaining_quantity is the current lot ledger balance; manual_registration lots are traceability only and are not FEFO allocated.'
  );
END;
$$;
ALTER FUNCTION bar_local.stock_lot_balances_report(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.stock_lot_balances_report(text,uuid,uuid,bigint,jsonb) FROM PUBLIC,bar_local_runtime;

-- Direct lot registration: metadata only, no stock movement and no balance change.
CREATE OR REPLACE FUNCTION bar_local.cmd_lot_register(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_product bar_local.products%ROWTYPE;
  v_lot_id uuid;
  v_qty numeric(18,6);
  v_unit_cost numeric(14,4);
  v_expires date;
  v_eligible boolean;
  v_lot_code text;
  v_result jsonb;
  v_error jsonb;
  v_code text;
  v_message text;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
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
    PERFORM bar_local.consume_approval((v_payload->>'approval_id')::uuid,p_approval_hash,'inventory.approve',
      v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id);
    SELECT * INTO v_product FROM bar_local.products
     WHERE id=(v_payload->>'product_id')::uuid AND business_id=v_ctx.business_id FOR SHARE;
    IF NOT FOUND OR NOT v_product.track_stock OR NOT v_product.active THEN
      PERFORM bar_local.raise_business('STOCK_ITEM_NOT_FOUND','Choose an active counted stock item in this Bar. Refresh Stock.');
    END IF;
    IF jsonb_typeof(v_payload->'sale_eligible') IS DISTINCT FROM 'boolean' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose explicitly whether this lot is eligible for sale.');
    END IF;
    v_eligible:=(v_payload->>'sale_eligible')::boolean;
    v_qty:=(v_payload->>'quantity')::numeric;
    IF v_qty IS NULL OR v_qty<=0 OR v_qty<>round(v_qty,6) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter a positive lot quantity.');
    END IF;
    IF NULLIF(v_payload->>'unit_cost','') IS NOT NULL THEN
      v_unit_cost:=(v_payload->>'unit_cost')::numeric;
      IF v_unit_cost IS NULL OR v_unit_cost<0 OR v_unit_cost<>round(v_unit_cost,4) THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter a non-negative unit cost of at most four decimal places.');
      END IF;
    END IF;
    v_expires:=NULLIF(v_payload->>'expires_on','')::date;
    v_lot_code:=NULLIF(btrim(COALESCE(v_payload->>'lot_code','')),'');
    INSERT INTO bar_local.stock_lots
      (business_id,outlet_id,product_id,origin_movement_id,lot_code,expires_on,
       received_quantity,remaining_quantity,source_kind,sale_eligible,unit_cost,provenance)
    VALUES (v_ctx.business_id,v_ctx.outlet_id,v_product.id,NULL,v_lot_code,v_expires,
       v_qty,v_qty,'manual_registration',v_eligible,v_unit_cost,
       'Manually registered for traceability only; on-hand stock is unchanged and this lot is not FEFO allocated.')
    RETURNING id INTO v_lot_id;
    INSERT INTO bar_local.stock_lot_events
      (business_id,outlet_id,product_id,lot_id,event_kind,delta_quantity,reference)
    VALUES (v_ctx.business_id,v_ctx.outlet_id,v_product.id,v_lot_id,'register',v_qty,
       NULLIF(btrim(COALESCE(v_payload->>'reason','')),''));
    v_result:=jsonb_build_object('lot_id',v_lot_id,'product_id',v_product.id,'lot_code',v_lot_code,
      'received_quantity',v_qty::text,'remaining_quantity',v_qty::text,'expires_on',v_expires,
      'sale_eligible',v_eligible,'source_kind','manual_registration','traceability_only',true,
      'unit_cost',CASE WHEN v_unit_cost IS NULL THEN NULL ELSE v_unit_cost::text END);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'lot.registered',(p_envelope->>'operation_id')::uuid,'{}'::jsonb,v_result);
    v_result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','lot.registered','payload',v_result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_result,'result',v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN invalid_text_representation OR invalid_datetime_format OR numeric_value_out_of_range OR check_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'VALIDATION_FAILED','The lot details contain an invalid quantity, cost or expiry date. Review and save again.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

-- Audited expiry correction with the same stable operation replay contract.
CREATE OR REPLACE FUNCTION bar_local.cmd_lot_expiry_correct(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_lot bar_local.stock_lots%ROWTYPE;
  v_old_expires date;
  v_new_expires date;
  v_reason text;
  v_before jsonb;
  v_result jsonb;
  v_error jsonb;
  v_code text;
  v_message text;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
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
    PERFORM bar_local.consume_approval((v_payload->>'approval_id')::uuid,p_approval_hash,'inventory.approve',
      v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id);
    v_reason:=btrim(COALESCE(v_payload->>'reason',''));
    IF length(v_reason)<1 OR length(v_reason)>500 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter a reason of 1 to 500 characters for this expiry correction.');
    END IF;
    v_new_expires:=NULLIF(v_payload->>'expires_on','')::date;
    IF v_new_expires IS NULL THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter the corrected expiry date.');
    END IF;
    SELECT * INTO v_lot FROM bar_local.stock_lots
     WHERE id=(v_payload->>'lot_id')::uuid AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
       FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('LOT_NOT_FOUND','The selected lot is not available in this outlet. Refresh lot balances.');
    END IF;
    IF v_lot.version<>(v_payload->>'expected_version')::integer THEN
      PERFORM bar_local.raise_business('STALE_VERSION','This lot changed after it was selected. Refresh the lot balances and request approval again.');
    END IF;
    IF v_lot.remaining_quantity<=0 THEN
      PERFORM bar_local.raise_business('LOT_NOT_CORRECTABLE','Only a lot with a remaining balance can have its expiry corrected.');
    END IF;
    v_old_expires:=v_lot.expires_on;
    IF v_old_expires IS NOT DISTINCT FROM v_new_expires THEN
      v_result:=jsonb_build_object('lot_id',v_lot.id,'expires_on',v_new_expires,'unchanged',true,
        'version',v_lot.version,'reason',v_reason);
      v_result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
        jsonb_build_array(jsonb_build_object('event_type','lot.expiry_corrected','payload',v_result)),bar_local.current_business_date());
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',false,'receipt',v_result,'result',v_result);
    END IF;
    v_before:=jsonb_build_object('lot_id',v_lot.id,'expires_on',v_old_expires,'version',v_lot.version);
    UPDATE bar_local.stock_lots SET expires_on=v_new_expires,version=version+1
     WHERE id=v_lot.id AND version=v_lot.version;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('STALE_VERSION','This lot changed while the correction was being recorded. Refresh and request approval again.');
    END IF;
    INSERT INTO bar_local.stock_lot_events
      (business_id,outlet_id,product_id,lot_id,event_kind,delta_quantity,reference)
    VALUES (v_ctx.business_id,v_ctx.outlet_id,v_lot.product_id,v_lot.id,'expiry_corrected',v_lot.remaining_quantity,
      'Expiry '||COALESCE(v_old_expires::text,'none')||' -> '||v_new_expires::text||'; '||v_reason);
    v_result:=jsonb_build_object('lot_id',v_lot.id,'product_id',v_lot.product_id,
      'previous_expires_on',v_old_expires,'expires_on',v_new_expires,'version',v_lot.version+1,
      'reason',v_reason,'unchanged',false);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'lot.expiry_corrected',(p_envelope->>'operation_id')::uuid,v_before,v_result);
    v_result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','lot.expiry_corrected','payload',v_result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_result,'result',v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN invalid_text_representation OR invalid_datetime_format OR numeric_value_out_of_range OR check_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'VALIDATION_FAILED','The correction contains an invalid expiry date or version. Refresh and save again.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_lot_register(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_lot_register(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_lot_register(text,uuid,jsonb,text,text) TO bar_local_runtime;
ALTER FUNCTION bar_local.cmd_lot_expiry_correct(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_lot_expiry_correct(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_lot_expiry_correct(text,uuid,jsonb,text,text) TO bar_local_runtime;

INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES('cmd_lot_register'),('cmd_lot_expiry_correct')
ON CONFLICT (function_name) DO NOTHING;
