-- Allow the original Purchase Orders workflow to receive whole cases using
-- the saved Stock Pro conversion, while keeping PO quantities, stock balances,
-- movement quantities and frozen unit costs in the existing base unit.

CREATE UNIQUE INDEX purchase_receipts_case_scope_key
  ON bar_local.purchase_receipts(id,business_id,outlet_id,operation_id);
CREATE UNIQUE INDEX purchase_receipt_lines_case_lineage_key
  ON bar_local.purchase_receipt_lines(id,purchase_receipt_id,product_id,stock_movement_id);
CREATE UNIQUE INDEX stock_movements_case_scope_key
  ON bar_local.stock_movements(id,business_id,outlet_id,product_id);
CREATE UNIQUE INDEX stock_lots_case_origin_scope_key
  ON bar_local.stock_lots(id,origin_movement_id,business_id,outlet_id,product_id);

CREATE TABLE bar_local.purchase_receipt_case_details (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_receipt_id uuid NOT NULL,
  purchase_receipt_line_id uuid NOT NULL UNIQUE,
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  product_id uuid NOT NULL REFERENCES bar_local.products(id),
  stock_movement_id uuid NOT NULL UNIQUE,
  stock_lot_id uuid NOT NULL,
  conversion_version integer NOT NULL,
  case_quantity numeric(18,6) NOT NULL CHECK (case_quantity > 0 AND case_quantity=trunc(case_quantity)),
  bottles_per_case integer NOT NULL CHECK (bottles_per_case BETWEEN 1 AND 10000),
  bottle_quantity numeric(18,6) NOT NULL CHECK (bottle_quantity > 0),
  base_unit text NOT NULL CHECK (base_unit IN ('ml','l')),
  base_per_bottle numeric(18,6) NOT NULL CHECK (base_per_bottle > 0),
  base_per_pour numeric(18,6) NOT NULL CHECK (base_per_pour > 0),
  base_quantity numeric(18,6) NOT NULL CHECK (base_quantity > 0),
  equivalent_pours numeric(24,6) NOT NULL CHECK (equivalent_pours > 0),
  base_unit_cost numeric(14,4) NOT NULL CHECK (base_unit_cost >= 0),
  case_unit_cost numeric(24,10) NOT NULL CHECK (case_unit_cost >= 0),
  total_cost numeric(14,2) NOT NULL CHECK (total_cost >= 0),
  operation_id uuid NOT NULL,
  received_by uuid NOT NULL REFERENCES bar_local.staff(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (purchase_receipt_id,business_id,outlet_id,operation_id)
    REFERENCES bar_local.purchase_receipts(id,business_id,outlet_id,operation_id),
  FOREIGN KEY (purchase_receipt_line_id,purchase_receipt_id,product_id,stock_movement_id)
    REFERENCES bar_local.purchase_receipt_lines(id,purchase_receipt_id,product_id,stock_movement_id),
  FOREIGN KEY (stock_movement_id,business_id,outlet_id,product_id)
    REFERENCES bar_local.stock_movements(id,business_id,outlet_id,product_id),
  FOREIGN KEY (stock_lot_id,stock_movement_id,business_id,outlet_id,product_id)
    REFERENCES bar_local.stock_lots(id,origin_movement_id,business_id,outlet_id,product_id),
  FOREIGN KEY (business_id,outlet_id,product_id,conversion_version)
    REFERENCES bar_local.stock_unit_conversion_versions(business_id,outlet_id,product_id,version),
  CHECK (bottle_quantity=case_quantity*bottles_per_case),
  CHECK (base_quantity=bottle_quantity*base_per_bottle),
  CHECK (equivalent_pours=round(base_quantity/base_per_pour,6)),
  CHECK (case_unit_cost=base_unit_cost*bottles_per_case*base_per_bottle),
  CHECK (total_cost=round(base_quantity*base_unit_cost,2))
);
CREATE INDEX purchase_receipt_case_details_scope_idx
  ON bar_local.purchase_receipt_case_details(business_id,outlet_id,product_id,created_at DESC,id);
ALTER TABLE bar_local.purchase_receipt_case_details OWNER TO bar_local_migrator;
REVOKE ALL ON TABLE bar_local.purchase_receipt_case_details FROM PUBLIC,bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_purchase_order_receive(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_po bar_local.purchase_orders%ROWTYPE;
  v_receipt_line record;
  v_product record;
  v_conversion bar_local.stock_unit_conversion_versions%ROWTYPE;
  v_receipt_id uuid;
  v_receipt_line_id uuid;
  v_movement_id uuid;
  v_lot_id uuid;
  v_quantity numeric(18,6);
  v_base_quantity numeric(18,6);
  v_unit_cost numeric(14,4);
  v_case_unit_cost numeric(24,10);
  v_bottle_quantity numeric(18,6);
  v_equivalent_pours numeric(24,6);
  v_line_subtotal numeric(14,2);
  v_line_tax numeric(14,2);
  v_subtotal numeric(14,2):=0;
  v_tax_total numeric(14,2):=0;
  v_business_date date;
  v_status text;
  v_supplier_reference text;
  v_reference text;
  v_received_lines integer:=0;
  v_line_results jsonb:='[]'::jsonb;
  v_line_result jsonb;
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
    v_business_date:=COALESCE(NULLIF(v_payload->>'received_on','')::date,bar_local.current_business_date());
    IF v_business_date>bar_local.current_business_date() THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','A stock receipt cannot be dated in the future.');
    END IF;
    SELECT * INTO v_po FROM bar_local.purchase_orders
     WHERE id=(v_payload->>'purchase_order_id')::uuid AND business_id=v_ctx.business_id FOR UPDATE;
    IF NOT FOUND OR v_po.outlet_id<>v_ctx.outlet_id THEN
      PERFORM bar_local.raise_business('PURCHASE_ORDER_NOT_FOUND','The purchase order could not be found in this outlet.');
    END IF;
    IF v_po.version<>(v_payload->>'expected_version')::integer THEN
      PERFORM bar_local.raise_business('PURCHASE_ORDER_VERSION_CONFLICT','The purchase order changed since it was loaded. Refresh and try again.');
    END IF;
    IF v_po.status NOT IN ('ordered','partially_received') THEN
      PERFORM bar_local.raise_business('PURCHASE_ORDER_STATE_CONFLICT','This purchase order cannot receive more stock.');
    END IF;
    IF v_payload->'lines' IS NULL OR jsonb_typeof(v_payload->'lines')<>'array' OR jsonb_array_length(v_payload->'lines')=0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','At least one receipt line is required.');
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_payload->'lines') l WHERE COALESCE(l->>'receipt_unit','base')='case') THEN
      PERFORM bar_local.assert_feature('inventory_advanced');
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_payload->'lines') l
                WHERE (l->>'quantity')::numeric<=0 OR (l->>'quantity')::numeric>1000000
                   OR COALESCE(l->>'receipt_unit','base') NOT IN ('base','case')
                   OR (COALESCE(l->>'receipt_unit','base')='case' AND (l->>'quantity')::numeric<>trunc((l->>'quantity')::numeric))
                   OR (COALESCE(l->>'receipt_unit','base')='base' AND l ? 'expected_conversion_version')
                   OR (COALESCE(l->>'receipt_unit','base')='case' AND COALESCE((l->>'expected_conversion_version')::integer,0)<1)) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Receipt quantities or selected units are invalid. Case receipts require whole cases and the saved conversion version.');
    END IF;
    IF EXISTS (
      SELECT 1 FROM (SELECT DISTINCT (l->>'purchase_order_line_id')::uuid AS id
                       FROM jsonb_array_elements(v_payload->'lines') l) r
      LEFT JOIN bar_local.purchase_order_lines pol ON pol.id=r.id AND pol.purchase_order_id=v_po.id
      WHERE pol.id IS NULL
    ) THEN
      PERFORM bar_local.raise_business('PURCHASE_ORDER_LINE_NOT_FOUND','A receipt line does not belong to this purchase order.');
    END IF;
    IF EXISTS (
      SELECT 1
        FROM jsonb_array_elements(v_payload->'lines') l
        JOIN bar_local.purchase_order_lines pol ON pol.id=(l->>'purchase_order_line_id')::uuid AND pol.purchase_order_id=v_po.id
        JOIN bar_local.products p ON p.id=pol.product_id AND p.business_id=v_ctx.business_id
        LEFT JOIN bar_local.stock_unit_conversion_versions cv
          ON cv.business_id=v_ctx.business_id AND cv.outlet_id=v_ctx.outlet_id AND cv.product_id=pol.product_id
         AND cv.version=(l->>'expected_conversion_version')::integer
       WHERE COALESCE(l->>'receipt_unit','base')='case'
         AND (cv.version IS NULL OR p.active IS NOT TRUE OR p.track_stock IS NOT TRUE
              OR p.unit NOT IN ('ml','l') OR cv.base_unit IS DISTINCT FROM p.unit
              OR cv.base_per_bottle<=0 OR cv.bottles_per_case<1 OR cv.base_per_pour<=0 OR cv.base_per_pour>cv.base_per_bottle)
    ) THEN
      PERFORM bar_local.raise_business('STOCK_CONVERSION_STALE','The saved case conversion is unavailable or does not match this product. Refresh Stock Pro and review the approved conversion before receiving.');
    END IF;
    IF EXISTS (
      SELECT 1
        FROM (SELECT (l->>'purchase_order_line_id')::uuid AS id,
                     sum(CASE WHEN COALESCE(l->>'receipt_unit','base')='case'
                              THEN (l->>'quantity')::numeric*cv.bottles_per_case*cv.base_per_bottle
                              ELSE (l->>'quantity')::numeric END) AS base_quantity
                FROM jsonb_array_elements(v_payload->'lines') l
                JOIN bar_local.purchase_order_lines pol ON pol.id=(l->>'purchase_order_line_id')::uuid AND pol.purchase_order_id=v_po.id
                LEFT JOIN bar_local.stock_unit_conversion_versions cv
                  ON cv.business_id=v_ctx.business_id AND cv.outlet_id=v_ctx.outlet_id AND cv.product_id=pol.product_id
                 AND COALESCE(l->>'receipt_unit','base')='case' AND cv.version=(l->>'expected_conversion_version')::integer
               GROUP BY 1) r
        JOIN bar_local.purchase_order_lines pol ON pol.id=r.id AND pol.purchase_order_id=v_po.id
       WHERE r.base_quantity>pol.quantity_ordered-pol.quantity_received
          OR r.base_quantity<>round(r.base_quantity,6)
          OR r.base_quantity>999999999999.999999
    ) THEN
      PERFORM bar_local.raise_business('PURCHASE_OVER_RECEIPT','The receipt exceeds the outstanding purchase quantity or exact base-unit range.');
    END IF;

    UPDATE bar_local.purchase_order_lines pol
       SET quantity_received=pol.quantity_received+r.base_quantity
      FROM (SELECT (l->>'purchase_order_line_id')::uuid AS id,
                   sum(CASE WHEN COALESCE(l->>'receipt_unit','base')='case'
                            THEN (l->>'quantity')::numeric*cv.bottles_per_case*cv.base_per_bottle
                            ELSE (l->>'quantity')::numeric END) AS base_quantity
              FROM jsonb_array_elements(v_payload->'lines') l
              JOIN bar_local.purchase_order_lines line ON line.id=(l->>'purchase_order_line_id')::uuid AND line.purchase_order_id=v_po.id
              LEFT JOIN bar_local.stock_unit_conversion_versions cv
                ON cv.business_id=v_ctx.business_id AND cv.outlet_id=v_ctx.outlet_id AND cv.product_id=line.product_id
               AND COALESCE(l->>'receipt_unit','base')='case' AND cv.version=(l->>'expected_conversion_version')::integer
             GROUP BY 1) r
     WHERE pol.id=r.id AND pol.purchase_order_id=v_po.id;
    SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM bar_local.purchase_order_lines
                                  WHERE purchase_order_id=v_po.id AND quantity_received<quantity_ordered)
                THEN 'received' ELSE 'partially_received' END INTO v_status;
    v_supplier_reference:=NULLIF(v_payload->>'supplier_reference','');
    v_reference:=COALESCE(v_supplier_reference,v_po.po_number);
    INSERT INTO bar_local.purchase_receipts
      (business_id,outlet_id,purchase_order_id,supplier_reference,notes,received_on,received_by,operation_id)
    VALUES (v_ctx.business_id,v_ctx.outlet_id,v_po.id,v_supplier_reference,NULLIF(v_payload->>'notes',''),
      v_business_date,v_ctx.staff_id,(p_envelope->>'operation_id')::uuid)
    RETURNING id INTO v_receipt_id;

    FOR v_product IN
      SELECT pol.product_id,
             sum(CASE WHEN COALESCE(l->>'receipt_unit','base')='case'
                      THEN (l->>'quantity')::numeric*cv.bottles_per_case*cv.base_per_bottle
                      ELSE (l->>'quantity')::numeric END) AS base_quantity
        FROM jsonb_array_elements(v_payload->'lines') l
        JOIN bar_local.purchase_order_lines pol ON pol.id=(l->>'purchase_order_line_id')::uuid AND pol.purchase_order_id=v_po.id
        LEFT JOIN bar_local.stock_unit_conversion_versions cv
          ON cv.business_id=v_ctx.business_id AND cv.outlet_id=v_ctx.outlet_id AND cv.product_id=pol.product_id
         AND COALESCE(l->>'receipt_unit','base')='case' AND cv.version=(l->>'expected_conversion_version')::integer
       GROUP BY pol.product_id ORDER BY pol.product_id
    LOOP
      INSERT INTO bar_local.stock_balances(business_id,outlet_id,product_id,quantity)
      VALUES(v_ctx.business_id,v_ctx.outlet_id,v_product.product_id,0) ON CONFLICT (business_id,outlet_id,product_id) DO NOTHING;
      PERFORM 1 FROM bar_local.stock_balances WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
        AND product_id=v_product.product_id FOR UPDATE;
      UPDATE bar_local.stock_balances SET quantity=quantity+v_product.base_quantity,version=version+1,updated_at=now()
       WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.product_id;
    END LOOP;

    FOR v_receipt_line IN
      SELECT l.value AS payload,pol.*,p.unit AS product_unit,
             cv.version AS saved_conversion_version,cv.base_unit,cv.base_per_bottle,cv.bottles_per_case,cv.base_per_pour
        FROM jsonb_array_elements(v_payload->'lines') l(value)
        JOIN bar_local.purchase_order_lines pol ON pol.id=(l.value->>'purchase_order_line_id')::uuid AND pol.purchase_order_id=v_po.id
        JOIN bar_local.products p ON p.id=pol.product_id AND p.business_id=v_ctx.business_id
        LEFT JOIN bar_local.stock_unit_conversion_versions cv
          ON cv.business_id=v_ctx.business_id AND cv.outlet_id=v_ctx.outlet_id AND cv.product_id=pol.product_id
         AND COALESCE(l.value->>'receipt_unit','base')='case' AND cv.version=(l.value->>'expected_conversion_version')::integer
       ORDER BY pol.product_id,pol.line_number,COALESCE(l.value->>'lot_code','')
    LOOP
      v_received_lines:=v_received_lines+1;
      v_quantity:=(v_receipt_line.payload->>'quantity')::numeric;
      v_unit_cost:=COALESCE(NULLIF(v_receipt_line.payload->>'unit_cost','')::numeric,v_receipt_line.unit_cost);
      IF v_unit_cost<0 OR v_unit_cost<>round(v_unit_cost,4) THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','The frozen base-unit cost must be non-negative and exact to four decimal places.');
      END IF;
      IF COALESCE(v_receipt_line.payload->>'receipt_unit','base')='case' THEN
        SELECT * INTO v_conversion FROM bar_local.stock_unit_conversion_versions
         WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_receipt_line.product_id
           AND version=(v_receipt_line.payload->>'expected_conversion_version')::integer FOR SHARE;
        IF NOT FOUND OR v_conversion.version IS DISTINCT FROM v_receipt_line.saved_conversion_version
          OR v_conversion.base_unit IS DISTINCT FROM v_receipt_line.product_unit THEN
          PERFORM bar_local.raise_business('STOCK_CONVERSION_STALE','The saved case conversion changed or no longer matches this product. Refresh and retry with the current conversion.');
        END IF;
        v_bottle_quantity:=v_quantity*v_conversion.bottles_per_case;
        v_base_quantity:=v_bottle_quantity*v_conversion.base_per_bottle;
        IF v_quantity<>trunc(v_quantity) OR v_base_quantity<=0 OR v_base_quantity<>round(v_base_quantity,6)
          OR v_base_quantity>999999999999.999999 THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED','The case quantity cannot be represented exactly in the product base unit.');
        END IF;
        IF v_base_quantity/v_conversion.base_per_pour<>round(v_base_quantity/v_conversion.base_per_pour,6) THEN
          PERFORM bar_local.raise_business('CASE_POUR_PRECISION_UNSUPPORTED','The received case cannot be represented as exact measured-pour units using this saved conversion. Review the approved bottle and pour sizes.');
        END IF;
        v_equivalent_pours:=v_base_quantity/v_conversion.base_per_pour;
        v_case_unit_cost:=v_unit_cost*v_conversion.bottles_per_case*v_conversion.base_per_bottle;
      ELSE
        v_base_quantity:=v_quantity;
        v_bottle_quantity:=NULL;
        v_case_unit_cost:=NULL;
      END IF;
      v_line_subtotal:=round(v_base_quantity*v_unit_cost,2);
      v_line_tax:=round(v_line_subtotal*v_receipt_line.tax_rate,2);
      v_subtotal:=v_subtotal+v_line_subtotal;
      v_tax_total:=v_tax_total+v_line_tax;
      INSERT INTO bar_local.stock_movements
        (business_id,outlet_id,product_id,delta,reason,operation_id,business_date,unit_cost,lot_code,expires_on,reference)
      VALUES(v_ctx.business_id,v_ctx.outlet_id,v_receipt_line.product_id,v_base_quantity,'purchase.receive',
        (p_envelope->>'operation_id')::uuid,v_business_date,v_unit_cost,
        NULLIF(v_receipt_line.payload->>'lot_code',''),NULLIF(v_receipt_line.payload->>'expires_on','')::date,
        CASE WHEN COALESCE(v_receipt_line.payload->>'receipt_unit','base')='case'
          THEN 'Purchase order '||v_po.po_number||'; '||v_quantity::text||' case(s) converted using version '||v_conversion.version::text||
               ' ('||v_conversion.bottles_per_case::text||' bottles/case × '||v_conversion.base_per_bottle::text||' '||v_conversion.base_unit||'/bottle)'
          ELSE v_reference END)
      RETURNING id INTO v_movement_id;
      INSERT INTO bar_local.purchase_receipt_lines
        (purchase_receipt_id,purchase_order_line_id,product_id,stock_movement_id,quantity,unit_cost,lot_code,expires_on,
         line_subtotal,line_tax,line_total)
      VALUES(v_receipt_id,v_receipt_line.id,v_receipt_line.product_id,v_movement_id,v_base_quantity,v_unit_cost,
        NULLIF(v_receipt_line.payload->>'lot_code',''),NULLIF(v_receipt_line.payload->>'expires_on','')::date,
        v_line_subtotal,v_line_tax,v_line_subtotal+v_line_tax)
      RETURNING id INTO v_receipt_line_id;
      IF COALESCE(v_receipt_line.payload->>'receipt_unit','base')='case' THEN
        SELECT lot_id INTO v_lot_id FROM bar_local.stock_lot_events
         WHERE stock_movement_id=v_movement_id AND event_kind='receipt' AND business_id=v_ctx.business_id
           AND outlet_id=v_ctx.outlet_id AND product_id=v_receipt_line.product_id;
        IF v_lot_id IS NULL THEN
          PERFORM bar_local.raise_business('STOCK_LOT_RECEIPT_FAILED','The case purchase receipt did not create a traceable lot. No receipt was committed.');
        END IF;
        UPDATE bar_local.stock_lots SET conversion_version=v_conversion.version
         WHERE id=v_lot_id AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
           AND product_id=v_receipt_line.product_id RETURNING id INTO v_lot_id;
        IF NOT FOUND THEN
          PERFORM bar_local.raise_business('STOCK_LOT_RECEIPT_FAILED','The created stock lot could not be bound to the exact saved conversion version. No receipt was committed.');
        END IF;
        INSERT INTO bar_local.purchase_receipt_case_details
          (purchase_receipt_id,purchase_receipt_line_id,business_id,outlet_id,product_id,stock_movement_id,stock_lot_id,
           conversion_version,case_quantity,bottles_per_case,bottle_quantity,base_unit,base_per_bottle,base_per_pour,
           base_quantity,equivalent_pours,base_unit_cost,case_unit_cost,total_cost,operation_id,received_by)
        VALUES(v_receipt_id,v_receipt_line_id,v_ctx.business_id,v_ctx.outlet_id,v_receipt_line.product_id,v_movement_id,v_lot_id,
          v_conversion.version,v_quantity,v_conversion.bottles_per_case,v_bottle_quantity,v_conversion.base_unit,
          v_conversion.base_per_bottle,v_conversion.base_per_pour,v_base_quantity,v_equivalent_pours,v_unit_cost,
          v_case_unit_cost,v_line_subtotal,(p_envelope->>'operation_id')::uuid,v_ctx.staff_id);
        v_line_result:=jsonb_build_object('purchase_order_line_id',v_receipt_line.id,'receipt_line_id',v_receipt_line_id,
          'product_id',v_receipt_line.product_id,'receipt_unit','case','case_quantity',v_quantity::text,
          'conversion_version',v_conversion.version,'bottles_per_case',v_conversion.bottles_per_case,
          'bottle_quantity',v_bottle_quantity::text,'base_unit',v_conversion.base_unit,'base_quantity',v_base_quantity::text,
          'base_unit_cost',v_unit_cost::text,'case_unit_cost',v_case_unit_cost::text,'total_cost',v_line_subtotal::text,
          'stock_movement_id',v_movement_id,'stock_lot_id',v_lot_id);
      ELSE
        v_line_result:=jsonb_build_object('purchase_order_line_id',v_receipt_line.id,'receipt_line_id',v_receipt_line_id,
          'product_id',v_receipt_line.product_id,'receipt_unit','base','quantity',v_base_quantity::text,
          'base_unit_cost',v_unit_cost::text,'line_subtotal',v_line_subtotal::text,'stock_movement_id',v_movement_id);
      END IF;
      v_line_results:=v_line_results||jsonb_build_array(v_line_result);
    END LOOP;
    UPDATE bar_local.purchase_receipts SET subtotal=v_subtotal,tax_total=v_tax_total,total=v_subtotal+v_tax_total
     WHERE id=v_receipt_id;
    UPDATE bar_local.purchase_orders SET status=v_status,version=version+1,updated_at=now() WHERE id=v_po.id;
    v_result:=jsonb_build_object('purchase_order_id',v_po.id,'po_number',v_po.po_number,'receipt_id',v_receipt_id,
      'status',v_status,'version',v_po.version+1,'received_on',v_business_date,'line_count',v_received_lines,
      'subtotal',v_subtotal,'tax_total',v_tax_total,'total',v_subtotal+v_tax_total,'lines',v_line_results);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'purchase_order.received',(p_envelope->>'operation_id')::uuid,
      jsonb_build_object('status',v_po.status,'version',v_po.version),v_result);
    v_result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','purchase_order.received','payload',v_result)),v_business_date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_result,'result',v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN invalid_text_representation OR numeric_value_out_of_range OR check_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'VALIDATION_FAILED',
      'The purchase receipt contains an invalid quantity, conversion version, date or frozen cost. Refresh and review the receipt.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_purchase_order_receive(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_purchase_order_receive(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_purchase_order_receive(text,uuid,jsonb,text,text) TO bar_local_runtime;

-- Preserve the existing query authority and append the immutable conversion
-- evidence to receipt history. Cashier-facing or base-unit callers keep the
-- same query and payload contract.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_purchase_case_receipts;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_purchase_case_receipts(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_result jsonb;
  v_data jsonb;
  v_order_lines jsonb;
  v_receipts jsonb;
BEGIN
  v_result:=bar_local.query_dispatch_before_purchase_case_receipts(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  IF p_query IS DISTINCT FROM 'purchase_order.get' OR v_result->'data' IS NULL THEN
    RETURN v_result;
  END IF;
  v_data:=v_result->'data';
  SELECT COALESCE(jsonb_agg(l.value||jsonb_build_object('base_unit',p.unit,'product_version',p.version,
    'product_active',p.active,'track_stock',p.track_stock) ORDER BY l.ordinality),'[]'::jsonb)
    INTO v_order_lines
    FROM jsonb_array_elements(COALESCE(v_data->'lines','[]'::jsonb)) WITH ORDINALITY l(value,ordinality)
    JOIN bar_local.products p ON p.id=(l.value->>'product_id')::uuid;
  v_data:=jsonb_set(v_data,'{lines}',COALESCE(v_order_lines,'[]'::jsonb),true);
  SELECT COALESCE(jsonb_agg(r.value||jsonb_build_object('lines',COALESCE((
    SELECT jsonb_agg(l.value||jsonb_build_object('case_conversion',(
      SELECT jsonb_build_object('receipt_unit','case','case_quantity',d.case_quantity::text,
        'conversion_version',d.conversion_version,'bottles_per_case',d.bottles_per_case,
        'bottle_quantity',d.bottle_quantity::text,'base_unit',d.base_unit,
        'base_per_bottle',d.base_per_bottle::text,'base_per_pour',d.base_per_pour::text,
        'base_quantity',d.base_quantity::text,'equivalent_pours',d.equivalent_pours::text,
        'base_unit_cost',d.base_unit_cost::text,'case_unit_cost',d.case_unit_cost::text,
        'total_cost',d.total_cost::text,'stock_lot_id',d.stock_lot_id,'stock_movement_id',d.stock_movement_id)
       FROM bar_local.purchase_receipt_case_details d
       WHERE d.purchase_receipt_line_id=(l.value->>'receipt_line_id')::uuid)
    ) ORDER BY l.ordinality)
    FROM jsonb_array_elements(COALESCE(r.value->'lines','[]'::jsonb)) WITH ORDINALITY l(value,ordinality)
  ),'[]'::jsonb)) ORDER BY r.ordinality),'[]'::jsonb)
    INTO v_receipts
    FROM jsonb_array_elements(COALESCE(v_data->'receipts','[]'::jsonb)) WITH ORDINALITY r(value,ordinality);
  v_data:=jsonb_set(v_data,'{receipts}',COALESCE(v_receipts,'[]'::jsonb),true);
  RETURN jsonb_set(v_result,'{data}',v_data,true);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch_before_purchase_case_receipts(text,uuid,uuid,bigint,text,jsonb)
  OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_purchase_case_receipts(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
