-- Owner-entered liquor pack conversions for the existing Stock Pro ledger.
-- All stock, recipes and sale snapshots continue to use the product's base
-- stock unit. Conversions are display/receiving inputs and never rewrite
-- historical recipe or movement quantities.

CREATE TABLE bar_local.stock_unit_conversion_versions (
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  product_id uuid NOT NULL REFERENCES bar_local.products(id),
  version integer NOT NULL CHECK (version > 0),
  base_unit text NOT NULL CHECK (base_unit IN ('ml','l')),
  base_per_bottle numeric(18,6) NOT NULL CHECK (base_per_bottle > 0),
  bottles_per_case integer NOT NULL CHECK (bottles_per_case BETWEEN 1 AND 10000),
  base_per_pour numeric(18,6) NOT NULL CHECK (base_per_pour > 0 AND base_per_pour <= base_per_bottle),
  changed_by uuid NOT NULL REFERENCES bar_local.staff(id),
  approved_by uuid NOT NULL REFERENCES bar_local.staff(id),
  approval_id uuid NOT NULL UNIQUE REFERENCES bar_local.approvals(id),
  operation_id uuid NOT NULL UNIQUE,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 8 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id,outlet_id,product_id,version),
  CHECK (changed_by<>approved_by)
);
CREATE INDEX stock_unit_conversion_current_idx
  ON bar_local.stock_unit_conversion_versions(business_id,outlet_id,product_id,version DESC);
ALTER TABLE bar_local.stock_unit_conversion_versions OWNER TO bar_local_migrator;
REVOKE ALL ON TABLE bar_local.stock_unit_conversion_versions FROM PUBLIC,bar_local_runtime;

ALTER TABLE bar_local.stock_lots ADD COLUMN conversion_version integer;
ALTER TABLE bar_local.stock_lots ADD CONSTRAINT stock_lots_conversion_version_fk
  FOREIGN KEY (business_id,outlet_id,product_id,conversion_version)
  REFERENCES bar_local.stock_unit_conversion_versions(business_id,outlet_id,product_id,version);

CREATE TABLE bar_local.stock_case_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  product_id uuid NOT NULL REFERENCES bar_local.products(id),
  lot_id uuid NOT NULL REFERENCES bar_local.stock_lots(id),
  stock_movement_id uuid NOT NULL UNIQUE REFERENCES bar_local.stock_movements(id),
  operation_id uuid NOT NULL UNIQUE,
  conversion_version integer NOT NULL,
  case_quantity numeric(18,6) NOT NULL CHECK (case_quantity > 0),
  bottles_per_case integer NOT NULL CHECK (bottles_per_case BETWEEN 1 AND 10000),
  bottle_quantity numeric(18,6) NOT NULL CHECK (bottle_quantity > 0),
  base_unit text NOT NULL CHECK (base_unit IN ('ml','l')),
  base_per_bottle numeric(18,6) NOT NULL CHECK (base_per_bottle > 0),
  base_quantity numeric(18,6) NOT NULL CHECK (base_quantity > 0),
  base_per_pour numeric(18,6) NOT NULL CHECK (base_per_pour > 0),
  equivalent_pours numeric(24,6) NOT NULL CHECK (equivalent_pours > 0),
  case_unit_cost numeric(14,2) NOT NULL CHECK (case_unit_cost >= 0),
  total_cost numeric(14,2) NOT NULL CHECK (total_cost >= 0),
  base_unit_cost numeric(14,4) NOT NULL CHECK (base_unit_cost >= 0),
  supplier_reference text,
  lot_code text,
  expires_on date,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  business_date date NOT NULL,
  received_by uuid NOT NULL REFERENCES bar_local.staff(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id,outlet_id,product_id,conversion_version)
    REFERENCES bar_local.stock_unit_conversion_versions(business_id,outlet_id,product_id,version),
  CHECK (case_quantity=trunc(case_quantity)),
  CHECK (bottle_quantity=case_quantity*bottles_per_case),
  CHECK (base_quantity=bottle_quantity*base_per_bottle),
  CHECK (total_cost=round(case_quantity*case_unit_cost,2)),
  CHECK (equivalent_pours=round(base_quantity/base_per_pour,6))
);
CREATE INDEX stock_case_receipts_scope_created_idx
  ON bar_local.stock_case_receipts(business_id,outlet_id,created_at DESC,id);
ALTER TABLE bar_local.stock_case_receipts OWNER TO bar_local_migrator;
REVOKE ALL ON TABLE bar_local.stock_case_receipts FROM PUBLIC,bar_local_runtime;

ALTER TABLE bar_local.liquor_count_records
  ADD COLUMN conversion_version integer,
  ADD COLUMN counted_bottles numeric(18,6),
  ADD COLUMN counted_pours numeric(18,6),
  ADD COLUMN base_per_bottle_snapshot numeric(18,6),
  ADD COLUMN bottles_per_case_snapshot integer,
  ADD COLUMN base_per_pour_snapshot numeric(18,6),
  ADD CONSTRAINT liquor_count_conversion_snapshot_check CHECK (
    (conversion_version IS NULL AND counted_bottles IS NULL AND counted_pours IS NULL
      AND base_per_bottle_snapshot IS NULL AND bottles_per_case_snapshot IS NULL AND base_per_pour_snapshot IS NULL)
    OR (conversion_version IS NOT NULL AND conversion_version>0 AND counted_bottles IS NOT NULL AND counted_bottles>=0
      AND counted_pours IS NOT NULL AND counted_pours>=0 AND base_per_bottle_snapshot>0
      AND bottles_per_case_snapshot BETWEEN 1 AND 10000 AND base_per_pour_snapshot>0)
  ),
  ADD CONSTRAINT liquor_count_conversion_version_fk FOREIGN KEY (business_id,outlet_id,product_id,conversion_version)
    REFERENCES bar_local.stock_unit_conversion_versions(business_id,outlet_id,product_id,version);

CREATE FUNCTION bar_local.stock_lot_conversion_stamp()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF NEW.conversion_version IS NULL THEN
    SELECT max(version) INTO NEW.conversion_version FROM bar_local.stock_unit_conversion_versions
     WHERE business_id=NEW.business_id AND outlet_id=NEW.outlet_id AND product_id=NEW.product_id;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.stock_lot_conversion_stamp() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.stock_lot_conversion_stamp() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER stock_lot_conversion_stamp_before_insert BEFORE INSERT ON bar_local.stock_lots
  FOR EACH ROW EXECUTE FUNCTION bar_local.stock_lot_conversion_stamp();

CREATE FUNCTION bar_local.prevent_stock_unit_change_after_conversion()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF NEW.unit IS DISTINCT FROM OLD.unit AND EXISTS (
    SELECT 1 FROM bar_local.stock_unit_conversion_versions c
     WHERE c.business_id=OLD.business_id AND c.product_id=OLD.id
  ) THEN
    PERFORM bar_local.raise_business('STOCK_UNIT_CONVERSION_LOCKED',
      'This product has a saved bottle/case/pour conversion. Its base stock unit cannot change; create a correctly based product and reconcile its stock first.');
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.prevent_stock_unit_change_after_conversion() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.prevent_stock_unit_change_after_conversion() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER prevent_stock_unit_change_after_conversion_before_update BEFORE UPDATE OF unit ON bar_local.products
  FOR EACH ROW EXECUTE FUNCTION bar_local.prevent_stock_unit_change_after_conversion();

CREATE FUNCTION bar_local.cmd_stock_unit_conversion_update(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_product bar_local.products%ROWTYPE;
  v_version integer;
  v_current_version integer;
  v_approval_id uuid;
  v_approver uuid;
  v_bottle numeric(18,6);
  v_pour numeric(18,6);
  v_bottles_per_case integer;
  v_existing_balance numeric(18,6);
  v_lot_total numeric(18,6);
  v_assigned_lots integer:=0;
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
    SELECT * INTO v_product FROM bar_local.products
     WHERE id=(v_payload->>'product_id')::uuid AND business_id=v_ctx.business_id FOR UPDATE;
    IF NOT FOUND OR v_product.active IS NOT TRUE OR v_product.track_stock IS NOT TRUE THEN
      PERFORM bar_local.raise_business('STOCK_ITEM_NOT_FOUND','This active tracked stock item is unavailable in the authenticated Bar. Refresh Stock Pro.');
    END IF;
    IF v_product.version IS DISTINCT FROM (v_payload->>'expected_product_version')::integer THEN
      PERFORM bar_local.raise_business('STALE_VERSION','The stock item changed. Refresh it before saving bottle/case/pour conversions.');
    END IF;
    IF v_product.unit NOT IN ('ml','l') THEN
      PERFORM bar_local.raise_business('STOCK_UNIT_NOT_VOLUME',
        'Conversions require this product’s existing stock unit to be ml or l. Its current unit is '||COALESCE(v_product.unit,'unavailable')||'; converting bottle/each/portion quantities would not reconcile with the saved recipe and stock ledger. Reconcile to a measured-volume base unit first.');
    END IF;
    v_bottle:=NULLIF(v_payload->>'base_per_bottle','')::numeric;
    v_pour:=NULLIF(v_payload->>'base_per_pour','')::numeric;
    v_bottles_per_case:=NULLIF(v_payload->>'bottles_per_case','')::integer;
    IF v_bottle IS NULL OR v_bottle<=0 OR v_bottle<>round(v_bottle,6)
      OR v_pour IS NULL OR v_pour<=0 OR v_pour>v_bottle OR v_pour<>round(v_pour,6)
      OR v_bottle/v_pour<>round(v_bottle/v_pour,6)
      OR v_bottles_per_case NOT BETWEEN 1 AND 10000
      OR length(btrim(COALESCE(v_payload->>'reason',''))) NOT BETWEEN 8 AND 500
      OR ((v_payload->>'apply_to_existing_lots') IS DISTINCT FROM 'true'
          AND (v_payload->>'apply_to_existing_lots') IS DISTINCT FROM 'false') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter positive bottle and pour quantities in the existing ml/l stock unit, a whole bottles-per-case count, and an 8–500 character reason.');
    END IF;
    SELECT COALESCE(max(version),0) INTO v_current_version FROM bar_local.stock_unit_conversion_versions
     WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id;
    IF v_current_version IS DISTINCT FROM (v_payload->>'expected_conversion_version')::integer THEN
      PERFORM bar_local.raise_business('STALE_VERSION','The bottle/case/pour conversion changed. Refresh and review it before saving again.');
    END IF;
    IF v_current_version>0 AND EXISTS (
      SELECT 1 FROM bar_local.stock_lots l WHERE l.business_id=v_ctx.business_id AND l.outlet_id=v_ctx.outlet_id
        AND l.product_id=v_product.id AND l.remaining_quantity>0 AND l.source_kind<>'manual_registration'
    ) THEN
      PERFORM bar_local.raise_business('ACTIVE_LOTS_USE_CONVERSION',
        'This product still has stock in active lots. Do not change its bottle or pour factors while any lot is on hand; count/sell/transfer it down to zero first so old stock keeps its original measurement basis.');
    END IF;
    IF v_current_version=0 AND EXISTS (
      SELECT 1 FROM bar_local.stock_lots l WHERE l.business_id=v_ctx.business_id AND l.outlet_id=v_ctx.outlet_id
        AND l.product_id=v_product.id AND l.remaining_quantity>0 AND l.source_kind<>'manual_registration'
    ) AND (v_payload->>'apply_to_existing_lots') IS DISTINCT FROM 'true' THEN
      PERFORM bar_local.raise_business('EXISTING_LOTS_CONFIRMATION_REQUIRED',
        'This product already has stock on hand. Confirm that the owner-entered bottle and pour factors apply to every active lot in this outlet, or do not save the conversion.');
    END IF;
    SELECT COALESCE(sum(quantity),0) INTO v_existing_balance FROM bar_local.stock_balances
     WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id;
    SELECT COALESCE(sum(remaining_quantity) FILTER(WHERE source_kind<>'manual_registration'),0) INTO v_lot_total
      FROM bar_local.stock_lots WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id;
    IF v_existing_balance IS DISTINCT FROM v_lot_total THEN
      PERFORM bar_local.raise_business('STOCK_LOT_BALANCE_MISMATCH','The outlet stock balance does not match its traceable lot ledger. Reconcile stock before configuring bottle conversions.');
    END IF;
    v_approval_id:=bar_local.consume_approval((v_payload->>'approval_id')::uuid,p_approval_hash,'inventory.approve',
      v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id);
    SELECT approved_by INTO v_approver FROM bar_local.approvals WHERE id=v_approval_id;
    IF v_approver IS NULL OR v_approver=v_ctx.staff_id THEN
      PERFORM bar_local.raise_business('MAKER_CHECKER_VIOLATION','A different active manager must approve the exact bottle/case/pour conversion.');
    END IF;
    v_version:=v_current_version+1;
    INSERT INTO bar_local.stock_unit_conversion_versions
      (business_id,outlet_id,product_id,version,base_unit,base_per_bottle,bottles_per_case,base_per_pour,
       changed_by,approved_by,approval_id,operation_id,reason)
    VALUES(v_ctx.business_id,v_ctx.outlet_id,v_product.id,v_version,v_product.unit,v_bottle,v_bottles_per_case,v_pour,
       v_ctx.staff_id,v_approver,v_approval_id,(p_envelope->>'operation_id')::uuid,btrim(v_payload->>'reason'));
    IF v_current_version=0 AND (v_payload->>'apply_to_existing_lots')='true' THEN
      UPDATE bar_local.stock_lots SET conversion_version=v_version,version=version+1
       WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id
         AND remaining_quantity>0 AND source_kind<>'manual_registration' AND conversion_version IS NULL;
      GET DIAGNOSTICS v_assigned_lots=ROW_COUNT;
    END IF;
    v_result:=jsonb_build_object('product_id',v_product.id,'product_version',v_product.version,'conversion_version',v_version,
      'base_unit',v_product.unit,'base_per_bottle',v_bottle::text,'bottles_per_case',v_bottles_per_case,
      'base_per_case',(v_bottle*v_bottles_per_case)::text,'base_per_pour',v_pour::text,
      'assigned_existing_lots',v_assigned_lots,'changed_by',v_ctx.staff_id,'approved_by',v_approver,
      'reason',btrim(v_payload->>'reason'));
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'stock.unit_conversion.updated',(p_envelope->>'operation_id')::uuid,
      jsonb_build_object('product_id',v_product.id,'previous_conversion_version',v_current_version,
        'base_unit',v_product.unit,'reason',btrim(v_payload->>'reason')),v_result);
    v_result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','stock.unit_conversion.updated','payload',v_result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_result,'result',v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN invalid_text_representation OR numeric_value_out_of_range OR check_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'VALIDATION_FAILED','The bottle/case/pour conversion is invalid or outside the supported exact stock range.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_stock_unit_conversion_update(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_unit_conversion_update(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_stock_unit_conversion_update(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES('cmd_stock_unit_conversion_update') ON CONFLICT DO NOTHING;

CREATE FUNCTION bar_local.cmd_stock_case_receive(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_product bar_local.products%ROWTYPE;
  v_conversion bar_local.stock_unit_conversion_versions%ROWTYPE;
  v_stock_quantity numeric(18,6);
  v_stock_version integer;
  v_lot_total numeric(18,6);
  v_cases numeric(18,6);
  v_case_cost numeric(14,2);
  v_bottles numeric(18,6);
  v_base_quantity numeric(18,6);
  v_total_cost numeric(14,2);
  v_base_cost numeric(14,4);
  v_base_cost_raw numeric(30,12);
  v_equivalent_pours numeric(24,6);
  v_movement_id uuid;
  v_lot_id uuid;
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
    v_cases:=NULLIF(v_payload->>'case_quantity','')::numeric;
    v_case_cost:=NULLIF(v_payload->>'case_unit_cost','')::numeric;
    IF v_cases IS NULL OR v_cases<=0 OR v_cases<>trunc(v_cases) OR v_case_cost IS NULL OR v_case_cost<0
      OR v_case_cost<>round(v_case_cost,2)
      OR length(btrim(COALESCE(v_payload->>'reason',''))) NOT BETWEEN 1 AND 500
      OR length(COALESCE(v_payload->>'supplier_reference',''))>160
      OR length(COALESCE(v_payload->>'lot_code',''))>80
      OR (NULLIF(v_payload->>'expires_on','') IS NOT NULL AND (v_payload->>'expires_on')::date<bar_local.current_business_date()) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter a positive case quantity, a non-negative case cost, a supplier/reference and reason within the shown limits, and no past expiry date.');
    END IF;
    SELECT * INTO v_product FROM bar_local.products
     WHERE id=(v_payload->>'product_id')::uuid AND business_id=v_ctx.business_id FOR SHARE;
    IF NOT FOUND OR v_product.active IS NOT TRUE OR v_product.track_stock IS NOT TRUE THEN
      PERFORM bar_local.raise_business('STOCK_ITEM_NOT_FOUND','This active tracked stock item is unavailable in the authenticated Bar. Refresh Stock Pro.');
    END IF;
    IF v_product.version IS DISTINCT FROM (v_payload->>'expected_product_version')::integer THEN
      PERFORM bar_local.raise_business('STALE_VERSION','The stock item changed. Refresh before receiving this case.');
    END IF;
    SELECT * INTO v_conversion FROM bar_local.stock_unit_conversion_versions
     WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id
       AND version=(v_payload->>'expected_conversion_version')::integer FOR SHARE;
    IF NOT FOUND OR v_conversion.base_unit IS DISTINCT FROM v_product.unit THEN
      PERFORM bar_local.raise_business('STOCK_CONVERSION_STALE','The saved bottle/case/pour conversion is unavailable or no longer matches this product. Refresh conversions before receiving stock.');
    END IF;
    IF v_product.unit NOT IN ('ml','l') THEN
      PERFORM bar_local.raise_business('STOCK_UNIT_NOT_VOLUME','Case receipts need a saved measured-volume base unit (ml or l). This product’s current stock and recipe unit cannot be converted safely.');
    END IF;
    v_bottles:=v_cases*v_conversion.bottles_per_case;
    v_base_quantity:=v_bottles*v_conversion.base_per_bottle;
    v_total_cost:=round(v_cases*v_case_cost,2);
    IF v_base_quantity<=0 OR v_base_quantity<>round(v_base_quantity,6) OR v_base_quantity>999999999999.999999 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','The configured case conversion exceeds the exact stock quantity range.');
    END IF;
    IF v_conversion.base_per_bottle*v_conversion.bottles_per_case<=0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','The saved case conversion is invalid. Refresh and contact the manager who approved it.');
    END IF;
    v_base_cost_raw:=v_case_cost/(v_conversion.base_per_bottle*v_conversion.bottles_per_case);
    IF v_base_cost_raw<>round(v_base_cost_raw,4) THEN
      PERFORM bar_local.raise_business('CASE_COST_PRECISION_UNSUPPORTED',
        'This case price cannot be represented exactly by the local stock ledger’s four-decimal base-unit cost. Do not receive it through case conversion; use an approved purchase price/base-unit setup first.');
    END IF;
    v_base_cost:=v_base_cost_raw;
    IF v_base_quantity/v_conversion.base_per_pour<>round(v_base_quantity/v_conversion.base_per_pour,6) THEN
      PERFORM bar_local.raise_business('CASE_POUR_PRECISION_UNSUPPORTED',
        'The case quantity cannot be expressed as exact measured-pour units at six decimal places. Review the owner-entered bottle and pour sizes before receiving it.');
    END IF;
    v_equivalent_pours:=v_base_quantity/v_conversion.base_per_pour;
    INSERT INTO bar_local.stock_balances(business_id,outlet_id,product_id,quantity)
    VALUES(v_ctx.business_id,v_ctx.outlet_id,v_product.id,0) ON CONFLICT DO NOTHING;
    SELECT quantity,version INTO v_stock_quantity,v_stock_version FROM bar_local.stock_balances
     WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id FOR UPDATE;
    IF v_stock_version IS DISTINCT FROM (v_payload->>'expected_stock_version')::integer THEN
      PERFORM bar_local.raise_business('STOCK_VERSION_CONFLICT','Stock changed since this case receipt was opened. Refresh and review before receiving it.');
    END IF;
    SELECT COALESCE(sum(remaining_quantity) FILTER(WHERE source_kind<>'manual_registration'),0) INTO v_lot_total
      FROM bar_local.stock_lots WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id;
    IF v_lot_total IS DISTINCT FROM v_stock_quantity THEN
      PERFORM bar_local.raise_business('STOCK_LOT_BALANCE_MISMATCH','The outlet balance does not match its traceable lot ledger. Reconcile existing stock before receiving a converted case.');
    END IF;
    UPDATE bar_local.stock_balances SET quantity=quantity+v_base_quantity,version=version+1,updated_at=now()
     WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id;
    INSERT INTO bar_local.stock_movements
      (business_id,outlet_id,product_id,delta,reason,operation_id,business_date,unit_cost,lot_code,expires_on,reference)
    VALUES(v_ctx.business_id,v_ctx.outlet_id,v_product.id,v_base_quantity,'purchase.receive',
      (p_envelope->>'operation_id')::uuid,bar_local.current_business_date(),v_base_cost,
      NULLIF(btrim(v_payload->>'lot_code'),''),NULLIF(v_payload->>'expires_on','')::date,
      'Case receipt '||(p_envelope->>'operation_id')::text||': '||v_cases::text||' case(s) × '||v_conversion.bottles_per_case::text||
      ' bottles/case × '||v_conversion.base_per_bottle::text||' '||v_product.unit||'/bottle = '||v_base_quantity::text||' '||v_product.unit||
      '; equivalent measured pours='||v_equivalent_pours::text||'; '||COALESCE(NULLIF(btrim(v_payload->>'supplier_reference'),''),'supplier reference not supplied')||'; '||btrim(v_payload->>'reason'))
    RETURNING id INTO v_movement_id;
    SELECT lot_id INTO v_lot_id FROM bar_local.stock_lot_events
     WHERE stock_movement_id=v_movement_id AND event_kind='receipt' AND business_id=v_ctx.business_id
       AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id;
    IF v_lot_id IS NULL THEN
      PERFORM bar_local.raise_business('STOCK_LOT_RECEIPT_FAILED','The case receipt movement did not create its traceable stock lot. No receipt was committed.');
    END IF;
    UPDATE bar_local.stock_lots SET conversion_version=v_conversion.version
     WHERE id=v_lot_id AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id;
    INSERT INTO bar_local.stock_case_receipts
      (business_id,outlet_id,product_id,lot_id,stock_movement_id,operation_id,conversion_version,case_quantity,
       bottles_per_case,bottle_quantity,base_unit,base_per_bottle,base_quantity,base_per_pour,equivalent_pours,
       case_unit_cost,total_cost,base_unit_cost,supplier_reference,lot_code,expires_on,reason,business_date,received_by)
    VALUES(v_ctx.business_id,v_ctx.outlet_id,v_product.id,v_lot_id,v_movement_id,(p_envelope->>'operation_id')::uuid,
       v_conversion.version,v_cases,v_conversion.bottles_per_case,v_bottles,v_product.unit,v_conversion.base_per_bottle,
       v_base_quantity,v_conversion.base_per_pour,v_equivalent_pours,v_case_cost,v_total_cost,v_base_cost,
       NULLIF(btrim(v_payload->>'supplier_reference'),''),NULLIF(btrim(v_payload->>'lot_code'),''),
       NULLIF(v_payload->>'expires_on','')::date,btrim(v_payload->>'reason'),bar_local.current_business_date(),v_ctx.staff_id);
    v_result:=jsonb_build_object('receipt_id',(SELECT id FROM bar_local.stock_case_receipts WHERE operation_id=(p_envelope->>'operation_id')::uuid),
      'product_id',v_product.id,'lot_id',v_lot_id,'movement_id',v_movement_id,'conversion_version',v_conversion.version,
      'case_quantity',v_cases::text,'bottles_per_case',v_conversion.bottles_per_case,'bottle_quantity',v_bottles::text,
      'base_unit',v_product.unit,'base_per_bottle',v_conversion.base_per_bottle::text,'base_quantity',v_base_quantity::text,
      'base_per_pour',v_conversion.base_per_pour::text,'equivalent_pours',v_equivalent_pours::text,
      'case_unit_cost',v_case_cost::text,'total_cost',v_total_cost::text,'base_unit_cost',v_base_cost::text,
      'supplier_reference',NULLIF(btrim(v_payload->>'supplier_reference'),''),'lot_code',NULLIF(btrim(v_payload->>'lot_code'),''),
      'business_date',bar_local.current_business_date(),'received_by',v_ctx.staff_id);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'stock.case.received',(p_envelope->>'operation_id')::uuid,
      jsonb_build_object('product_id',v_product.id,'stock_version',v_stock_version,'conversion_version',v_conversion.version),v_result);
    v_result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','stock.case.received','payload',v_result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_result,'result',v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN invalid_text_representation OR numeric_value_out_of_range OR check_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'VALIDATION_FAILED','The case receipt contains an invalid lot, version, price or exact quantity. Refresh and review it.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_stock_case_receive(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_case_receive(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_stock_case_receive(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES('cmd_stock_case_receive') ON CONFLICT DO NOTHING;


-- Recompile the existing 0150 blind count so the submitted display units are
-- converted by the immutable lot-bound factor version, never by renderer math.
CREATE OR REPLACE FUNCTION bar_local.cmd_stock_liquor_count(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_product bar_local.products%ROWTYPE;
  v_lot bar_local.stock_lots%ROWTYPE;
  v_conversion bar_local.stock_unit_conversion_versions%ROWTYPE;
  v_balance numeric(18,6);
  v_lot_total numeric(18,6);
  v_balance_version integer;
  v_counted numeric(18,6);
  v_counted_input numeric(18,6);
  v_counted_bottles numeric(18,6);
  v_counted_pours numeric(18,6);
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
    IF NULLIF(v_payload->>'expected_product_version','') IS NULL
       OR NULLIF(v_payload->>'expected_lot_version','') IS NULL
       OR NULLIF(v_payload->>'expected_stock_version','') IS NULL THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Refresh the product, lot and stock versions before counting.');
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
      PERFORM bar_local.raise_business('STALE_VERSION','The stock item settings or unit changed during this count. Refresh and recount before requesting approval.');
    END IF;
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
    IF v_lot.conversion_version IS NOT NULL THEN
      SELECT * INTO v_conversion FROM bar_local.stock_unit_conversion_versions
       WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id
         AND version=v_lot.conversion_version FOR SHARE;
      IF NOT FOUND OR v_conversion.base_unit IS DISTINCT FROM v_product.unit
        OR v_conversion.version IS DISTINCT FROM NULLIF(v_payload->>'expected_conversion_version','')::integer THEN
        PERFORM bar_local.raise_business('STOCK_CONVERSION_STALE','The lot’s bottle/pour conversion changed or is unavailable. Refresh the count form before requesting approval.');
      END IF;
      v_counted_bottles:=NULLIF(v_payload->>'counted_bottles','')::numeric;
      v_counted_pours:=NULLIF(v_payload->>'counted_pours','')::numeric;
      IF v_counted_bottles IS NULL OR v_counted_bottles<0 OR v_counted_bottles<>trunc(v_counted_bottles)
        OR v_counted_pours IS NULL OR v_counted_pours<0 OR v_counted_pours<>round(v_counted_pours,6) THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter whole bottles and a non-negative measured-pour quantity to six decimal places.');
      END IF;
      v_counted:=v_counted_bottles*v_conversion.base_per_bottle+v_counted_pours*v_conversion.base_per_pour;
      IF v_counted<0 OR v_counted<>round(v_counted,6) OR v_counted>999999999999.999999 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','This bottle/pour count cannot be represented exactly in the product’s base stock unit. Nothing was posted.');
      END IF;
      v_counted_input:=NULLIF(v_payload->>'counted_quantity','')::numeric;
      IF v_counted_input IS NOT NULL AND v_counted_input IS DISTINCT FROM v_counted THEN
        PERFORM bar_local.raise_business('STOCK_CONVERSION_MISMATCH','The displayed bottle/pour calculation differs from the service conversion. Refresh the conversion and count again.');
      END IF;
    ELSE
      IF NULLIF(v_payload->>'expected_conversion_version','') IS NOT NULL
        OR NULLIF(v_payload->>'counted_bottles','') IS NOT NULL OR NULLIF(v_payload->>'counted_pours','') IS NOT NULL THEN
        PERFORM bar_local.raise_business('STOCK_CONVERSION_STALE','This lot has no saved bottle/pour conversion. Refresh and count it in its existing base stock unit.');
      END IF;
      v_counted:=NULLIF(v_payload->>'counted_quantity','')::numeric;
      IF v_counted IS NULL OR v_counted<0 OR v_counted<>round(v_counted,6) OR v_counted>999999999999.999999 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter a valid physical quantity in the lot’s saved stock unit.');
      END IF;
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
        UPDATE bar_local.stock_lots SET parent_lot_id=v_lot.id,
          provenance='Physical count surplus linked to lot '||COALESCE(v_lot.lot_code,v_lot.id::text)||'; original receipt provenance is not inferred.'
         WHERE origin_movement_id=v_movement_id AND business_id=v_ctx.business_id
           AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id;
      END IF;
    END IF;
    INSERT INTO bar_local.liquor_count_records
      (id,business_id,outlet_id,product_id,lot_id,operation_id,stock_movement_id,approval_id,business_date,
       counted_by,approved_by,product_version,expected_quantity,counted_quantity,variance_quantity,unit_cost,variance_value,
       cost_complete,disposition_code,reason,conversion_version,counted_bottles,counted_pours,
       base_per_bottle_snapshot,bottles_per_case_snapshot,base_per_pour_snapshot)
    VALUES(v_count_id,v_ctx.business_id,v_ctx.outlet_id,v_product.id,v_lot.id,(p_envelope->>'operation_id')::uuid,
       v_movement_id,v_approval_id,bar_local.current_business_date(),v_ctx.staff_id,v_approver,
       v_product.version,v_lot.remaining_quantity,v_counted,v_delta,CASE WHEN v_cost_complete THEN v_unit_cost END,
       CASE WHEN v_cost_complete THEN v_variance_value END,v_cost_complete,v_payload->>'disposition_code',btrim(v_payload->>'reason'),
       v_conversion.version,v_counted_bottles,v_counted_pours,v_conversion.base_per_bottle,v_conversion.bottles_per_case,v_conversion.base_per_pour);
    v_result:=jsonb_build_object('count_record_id',v_count_id,'product_id',v_product.id,'product_name',v_product.name,
      'lot_id',v_lot.id,'lot_code',v_lot.lot_code,'unit',v_product.unit,
      'expected_quantity',v_lot.remaining_quantity::text,'counted_quantity',v_counted::text,
      'variance_quantity',v_delta::text,'cost_complete',v_cost_complete,
      'variance_value',CASE WHEN v_cost_complete THEN v_variance_value::text ELSE NULL END,
      'product_version',v_product.version,'conversion_version',v_conversion.version,
      'counted_bottles',CASE WHEN v_conversion.version IS NULL THEN NULL ELSE v_counted_bottles::text END,
      'counted_pours',CASE WHEN v_conversion.version IS NULL THEN NULL ELSE v_counted_pours::text END,
      'base_per_bottle',CASE WHEN v_conversion.version IS NULL THEN NULL ELSE v_conversion.base_per_bottle::text END,
      'bottles_per_case',CASE WHEN v_conversion.version IS NULL THEN NULL ELSE v_conversion.bottles_per_case END,
      'base_per_pour',CASE WHEN v_conversion.version IS NULL THEN NULL ELSE v_conversion.base_per_pour::text END,
      'disposition_code',v_payload->>'disposition_code','counted_by',v_ctx.staff_id,'approved_by',v_approver,
      'business_date',bar_local.current_business_date(),'movement_id',v_movement_id);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'stock.liquor_count',(p_envelope->>'operation_id')::uuid,
      jsonb_build_object('lot_id',v_lot.id,'lot_version',v_lot.version,'stock_version',v_balance_version,
        'product_version',v_product.version,'conversion_version',v_lot.conversion_version,
        'recorded_quantity',v_lot.remaining_quantity::text,'counted_quantity',v_counted::text,
        'counted_bottles',v_counted_bottles,'counted_pours',v_counted_pours),v_result);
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
      l.conversion_version,cv.base_unit AS conversion_base_unit,cv.base_per_bottle::text AS base_per_bottle,
      cv.bottles_per_case,cv.base_per_pour::text AS base_per_pour,
      m.reference AS supplier_reference,m.unit_cost::text AS unit_cost,l.created_at,
      cr.id AS case_receipt_id,cr.case_quantity::text AS receipt_case_quantity,
      cr.bottle_quantity::text AS receipt_bottle_quantity,cr.base_quantity::text AS receipt_base_quantity,
      cr.equivalent_pours::text AS receipt_equivalent_pours,cr.case_unit_cost::text AS receipt_case_unit_cost,
      cr.total_cost::text AS receipt_total_cost,cr.base_unit_cost::text AS receipt_base_unit_cost,
      cr.supplier_reference AS receipt_supplier_reference,
      CASE WHEN NOT l.sale_eligible THEN 'quarantined' WHEN l.expires_on IS NULL THEN 'no_expiry'
        WHEN l.expires_on<v_today THEN 'expired' WHEN l.expires_on<=v_today+30 THEN 'expiring_soon' ELSE 'in_date' END AS expiry_status
    FROM bar_local.stock_lots l JOIN bar_local.products p ON p.id=l.product_id AND p.business_id=l.business_id
    LEFT JOIN bar_local.stock_movements m ON m.id=l.origin_movement_id
    LEFT JOIN bar_local.stock_unit_conversion_versions cv ON cv.business_id=l.business_id AND cv.outlet_id=l.outlet_id
      AND cv.product_id=l.product_id AND cv.version=l.conversion_version
    LEFT JOIN bar_local.stock_case_receipts cr ON cr.lot_id=l.id AND cr.business_id=l.business_id AND cr.outlet_id=l.outlet_id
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
    'quantity_semantics','remaining_quantity stays in the product base stock unit; lot-bound bottle/pour factors are snapshots, and receipt conversion fields retain case-to-bottle-to-base trace.');
END;
$$;
ALTER FUNCTION bar_local.stock_lot_balances_report(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.stock_lot_balances_report(text,uuid,uuid,bigint,jsonb) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.stock_lot_balances_report(text,uuid,uuid,bigint,jsonb) TO bar_local_runtime;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_stock_unit_conversions;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_stock_unit_conversions(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_outlet uuid;
  v_limit integer;
  v_data jsonb;
  v_more boolean:=false;
  v_next text;
  v_result jsonb;
  v_rows jsonb;
  v_watermark bigint;
  v_today date;
  v_as_of text;
BEGIN
  IF p_query='stock.lot_balances' THEN
    RETURN bar_local.stock_lot_balances_report(p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_filters);
  ELSIF p_query='stock.unit_conversions' THEN
    v_ctx:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
    PERFORM bar_local.assert_feature('inventory_advanced');
    PERFORM bar_local.assert_capability(v_ctx.capabilities,'inventory.view');
    v_outlet:=bar_local.query_outlet(v_ctx,COALESCE(p_filters,'{}'::jsonb));
    v_limit:=bar_local.query_limit(COALESCE(p_filters,'{}'::jsonb),100,500);
    v_today:=bar_local.current_business_date();
    v_as_of:=to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.product_id),'[]'::jsonb) INTO v_data FROM (
      SELECT p.id AS id,p.id AS product_id,p.name AS product_name,p.unit AS base_unit,p.version AS product_version,
        COALESCE(cv.version,0) AS conversion_version,cv.base_per_bottle::text AS base_per_bottle,
        cv.bottles_per_case,cv.base_per_pour::text AS base_per_pour
      FROM bar_local.products p
      LEFT JOIN LATERAL (
        SELECT c.version,c.base_per_bottle,c.bottles_per_case,c.base_per_pour
          FROM bar_local.stock_unit_conversion_versions c
         WHERE c.business_id=v_ctx.business_id AND c.outlet_id=v_outlet AND c.product_id=p.id
         ORDER BY c.version DESC LIMIT 1
      ) cv ON true
      WHERE p.business_id=v_ctx.business_id AND p.active IS TRUE AND p.track_stock IS TRUE
        AND (p_filters->>'cursor' IS NULL OR p.id::text>p_filters->>'cursor')
      ORDER BY p.id LIMIT v_limit+1
    ) x;
    IF jsonb_array_length(v_data)>v_limit THEN v_data:=v_data-v_limit;v_more:=true;v_next:=v_data->-1->>'product_id';END IF;
    SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
    RETURN jsonb_build_object('data',v_data,'pagination',jsonb_build_object('has_more',v_more,'next_cursor',v_next),
      'snapshot_watermark',COALESCE(v_watermark,0),
      'scope',jsonb_build_object('business_id',v_ctx.business_id,'outlet_id',v_outlet,'actor_staff_id',v_ctx.staff_id,'role',v_ctx.role,'device_id',v_ctx.device_id),
      'as_of',v_as_of,'business_date',v_today,'complete',true,'unavailable','[]'::jsonb,
      'conversion_semantics','Factors are owner-entered, versioned per product and outlet, and display-only over the existing ml/l stock ledger. No bottle, case or pour size is assumed.');
  ELSIF p_query='reports.liquor_count_variance' THEN
    v_ctx:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
    v_outlet:=bar_local.query_outlet(v_ctx,COALESCE(p_filters,'{}'::jsonb));
    v_result:=bar_local.query_dispatch_before_stock_unit_conversions(p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
    SELECT COALESCE(jsonb_agg(r.value||jsonb_build_object(
      'conversion_version',c.conversion_version,'counted_bottles',c.counted_bottles::text,
      'counted_pours',c.counted_pours::text,'base_per_bottle_snapshot',c.base_per_bottle_snapshot::text,
      'bottles_per_case_snapshot',c.bottles_per_case_snapshot,'base_per_pour_snapshot',c.base_per_pour_snapshot::text
    ) ORDER BY r.ordinality),'[]'::jsonb) INTO v_rows
    FROM jsonb_array_elements(COALESCE(v_result->'data','[]'::jsonb)) WITH ORDINALITY r(value,ordinality)
    LEFT JOIN bar_local.liquor_count_records c ON c.id=(r.value->>'id')::uuid
      AND c.business_id=v_ctx.business_id AND c.outlet_id=v_outlet;
    RETURN jsonb_set(v_result,'{data}',COALESCE(v_rows,'[]'::jsonb),true);
  END IF;
  RETURN bar_local.query_dispatch_before_stock_unit_conversions(p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;

