-- Candidate only. Restate 0107 with a scoped post-close reference adapter.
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
  v_return_reference text;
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
      v_return_reference := NEW.reference;
      -- Post-close stock is inserted before the correction sale exists. Accept
      -- its prefix only for an executing correction in the same scope and an
      -- original sale on a closed shift. Other references remain unlinked.
      IF NEW.reference ~* '^post-close:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:line:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        IF EXISTS (
          SELECT 1 FROM bar_local.sales s
          JOIN bar_local.shifts sh ON sh.id=s.shift_id AND sh.business_id=s.business_id AND sh.outlet_id=s.outlet_id
          JOIN bar_local.sale_lines sl ON sl.sale_id=s.id AND sl.id=split_part(NEW.reference,':',4)::uuid
          JOIN bar_local.operations op ON op.operation_id=NEW.operation_id
          WHERE s.id=split_part(NEW.reference,':',2)::uuid AND s.original_sale_id IS NULL
            AND s.business_id=NEW.business_id AND s.outlet_id=NEW.outlet_id AND sh.status='closed'
            AND op.business_id=NEW.business_id AND op.outlet_id=NEW.outlet_id
            AND op.status='executing' AND op.command='sale.correct_after_close'
        ) THEN v_return_reference := substring(NEW.reference FROM 12); END IF;
      END IF;
      IF v_return_reference ~* '^[0-9a-f-]{36}:line:[0-9a-f-]{36}$' THEN
        SELECT sl.id,sl.product_id,s.operation_id,
               (SELECT count(*) FROM bar_local.sale_lines same_product
                 WHERE same_product.sale_id=s.id AND same_product.product_id=sl.product_id) AS same_product_lines
          INTO v_original
          FROM bar_local.sales s
          JOIN bar_local.sale_lines sl ON sl.sale_id=s.id
         WHERE s.id=split_part(v_return_reference,':',1)::uuid
           AND sl.id=split_part(v_return_reference,':',3)::uuid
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

