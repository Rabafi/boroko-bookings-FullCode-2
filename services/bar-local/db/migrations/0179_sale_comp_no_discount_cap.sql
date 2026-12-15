-- Unlimited configurable discounts, with an explicit, independently approved
-- single-line comp record and exact stock/lot evidence.

-- The historic percentage cap is retired. pos.discount and the configured
-- independent-approval threshold remain enforced for ordinary discounts.
CREATE OR REPLACE FUNCTION bar_local.assert_discount_policy(
  p_business_id uuid, p_outlet_id uuid, p_actor_staff_id uuid,
  p_subtotal numeric, p_discount numeric, p_approval_id uuid, p_approval_hash text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_threshold numeric := 10;
  v_gross numeric;
  v_percent numeric;
  v_capabilities text[];
BEGIN
  IF COALESCE(p_discount, 0) <= 0 THEN RETURN; END IF;

  SELECT capabilities INTO v_capabilities FROM bar_local.staff
   WHERE id = p_actor_staff_id AND business_id = p_business_id AND status = 'active';
  IF NOT COALESCE('pos.discount' = ANY(v_capabilities), false) THEN
    PERFORM bar_local.raise_business('CAPABILITY_DENIED', 'This staff member is not authorised to apply a discount or promotion discount.');
  END IF;

  SELECT COALESCE((value #>> '{}')::numeric, 10) INTO v_threshold
    FROM bar_local.settings WHERE key = 'discount_approval_threshold_percent';
  v_threshold := COALESCE(v_threshold, 10);

  -- The current sale command supplies the pre-discount gross base in
  -- p_subtotal, so do not add the discount to it a second time.
  v_gross := COALESCE(p_subtotal, 0);
  IF v_gross <= 0 THEN RETURN; END IF;
  IF COALESCE(p_discount, 0) > v_gross THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The saved discount allocation exceeds the sale gross amount.');
  END IF;
  v_percent := (COALESCE(p_discount, 0) / v_gross) * 100;
  IF v_percent > v_threshold THEN
    PERFORM bar_local.consume_approval(p_approval_id, p_approval_hash, 'pos.discount',
      p_business_id, p_outlet_id, p_actor_staff_id);
  END IF;
END;
$$;
ALTER FUNCTION bar_local.assert_discount_policy(uuid,uuid,uuid,numeric,numeric,uuid,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.assert_discount_policy(uuid,uuid,uuid,numeric,numeric,uuid,text) FROM PUBLIC,bar_local_runtime;

-- Keep capability and amount-conservation checks, but never reject a valid
-- discount solely because of the deprecated discount_max_percent setting.
CREATE OR REPLACE FUNCTION bar_local.enforce_sale_discount_capability()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_capabilities text[];
  v_discount numeric(14,2);
  v_gross numeric(14,2);
BEGIN
  v_discount := GREATEST(COALESCE(NEW.gross_discount, 0), COALESCE(NEW.discount, 0), COALESCE(NEW.promotion_discount, 0));
  IF v_discount > 0 THEN
    SELECT capabilities INTO v_capabilities FROM bar_local.staff
     WHERE id = NEW.actor_staff_id AND business_id = NEW.business_id AND status = 'active';
    IF NOT COALESCE('pos.discount' = ANY(v_capabilities), false) THEN
      PERFORM bar_local.raise_business('CAPABILITY_DENIED', 'This staff member is not authorised to apply a discount or promotion discount.');
    END IF;
    v_gross := COALESCE(NEW.gross_subtotal, COALESCE(NEW.subtotal, 0) + v_discount);
    IF v_gross <= 0 OR v_discount > v_gross THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The saved discount allocation is outside the sale gross amount.');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.enforce_sale_discount_capability() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.enforce_sale_discount_capability() FROM PUBLIC,bar_local_runtime;

-- The cashier policy projection no longer advertises a maximum percentage.
-- Keep the operator's configured approval threshold; server commands still
-- enforce capability, approval and amount conservation at commit time.
CREATE OR REPLACE FUNCTION bar_local.query_cashier_promotions(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint
) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_data jsonb;
  v_discount_policy jsonb;
  v_watermark bigint;
  v_business_date date;
  v_scope jsonb;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.view');
  v_business_date := bar_local.current_business_date();
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_scope := jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_ctx.outlet_id,
    'actor_staff_id', v_ctx.staff_id, 'role', v_ctx.role, 'device_id', v_ctx.device_id);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'promotion_id', p.id, 'code', p.code, 'name', p.name,
    'discount_type', p.discount_type, 'percent', p.percent::text,
    'amount', to_char(p.amount, 'FM999999999999990.00'),
    'minimum_subtotal', to_char(p.minimum_subtotal, 'FM999999999999990.00'),
    'scope', p.scope, 'product_id', p.product_id, 'category', p.category,
    'starts_on', p.starts_on, 'ends_on', p.ends_on, 'version', p.version
  ) ORDER BY p.code, p.id), '[]'::jsonb)
  INTO v_data
  FROM bar_local.promotions p
  WHERE p.business_id = v_ctx.business_id AND p.active
    AND (p.starts_on IS NULL OR p.starts_on <= v_business_date)
    AND (p.ends_on IS NULL OR p.ends_on >= v_business_date);

  SELECT jsonb_build_object(
    'approval_threshold_percent', COALESCE((SELECT value #>> '{}' FROM bar_local.settings WHERE key = 'discount_approval_threshold_percent'), '10')
  ) INTO v_discount_policy;

  RETURN jsonb_build_object('data', jsonb_build_object('promotions', v_data, 'discount_policy', v_discount_policy), 'complete', true, 'unavailable', '[]'::jsonb,
    'snapshot_watermark', v_watermark, 'scope', v_scope,
    'as_of', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;
ALTER FUNCTION bar_local.query_cashier_promotions(text,uuid,uuid,bigint) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.query_cashier_promotions(text,uuid,uuid,bigint) SECURITY DEFINER;
ALTER FUNCTION bar_local.query_cashier_promotions(text,uuid,uuid,bigint) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.query_cashier_promotions(text,uuid,uuid,bigint) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.query_cashier_promotions(text,uuid,uuid,bigint) TO bar_local_runtime;

-- Explicit composite uniqueness lets comp evidence retain scope through the
-- sale line, sale operation, stock movement and lot-event relationships.
CREATE UNIQUE INDEX IF NOT EXISTS sales_comp_scope_uq
  ON bar_local.sales(id,business_id,outlet_id,operation_id);
CREATE UNIQUE INDEX IF NOT EXISTS sale_lines_comp_scope_uq
  ON bar_local.sale_lines(id,sale_id,operation_id,product_id);
CREATE UNIQUE INDEX IF NOT EXISTS stock_movements_comp_scope_uq
  ON bar_local.stock_movements(id,business_id,outlet_id,product_id,operation_id);
-- The stock-lot ledger's existing uniqueness is partial because opening events
-- can have no movement. This full NULLS-DISTINCT unique index permits the
-- scoped foreign key below while retaining the existing nullable rows.
CREATE UNIQUE INDEX IF NOT EXISTS stock_lot_events_comp_scope_uq
  ON bar_local.stock_lot_events(stock_movement_id,lot_id,event_kind,business_id,outlet_id,product_id);

CREATE TABLE bar_local.sale_comps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  sale_id uuid NOT NULL,
  sale_line_id uuid NOT NULL,
  product_id uuid NOT NULL REFERENCES bar_local.products(id),
  operation_id uuid NOT NULL UNIQUE,
  actor_staff_id uuid NOT NULL REFERENCES bar_local.staff(id),
  approved_by_staff_id uuid NOT NULL REFERENCES bar_local.staff(id),
  approval_id uuid NOT NULL UNIQUE REFERENCES bar_local.approvals(id),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  menu_value_discount numeric(14,2) NOT NULL CHECK (menu_value_discount > 0),
  tax_included boolean NOT NULL,
  tax_config_version integer NOT NULL CHECK (tax_config_version > 0),
  tax_removed boolean NOT NULL DEFAULT true CHECK (tax_removed),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sale_comps_one_per_sale UNIQUE (sale_id),
  CONSTRAINT sale_comps_one_per_line UNIQUE (sale_line_id),
  CONSTRAINT sale_comps_sale_scope_fk FOREIGN KEY (sale_id,business_id,outlet_id,operation_id)
    REFERENCES bar_local.sales(id,business_id,outlet_id,operation_id),
  CONSTRAINT sale_comps_line_scope_fk FOREIGN KEY (sale_line_id,sale_id,operation_id,product_id)
    REFERENCES bar_local.sale_lines(id,sale_id,operation_id,product_id),
  CONSTRAINT sale_comps_scope_identity_uq UNIQUE (id,business_id,outlet_id,operation_id)
);

CREATE TABLE bar_local.sale_comp_stock_movements (
  comp_id uuid NOT NULL,
  stock_movement_id uuid NOT NULL,
  business_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  product_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  movement_delta numeric(18,6) NOT NULL,
  movement_reason text NOT NULL,
  unit_cost numeric(14,4),
  PRIMARY KEY (comp_id,stock_movement_id),
  CONSTRAINT sale_comp_stock_comp_scope_fk FOREIGN KEY (comp_id,business_id,outlet_id,operation_id)
    REFERENCES bar_local.sale_comps(id,business_id,outlet_id,operation_id),
  CONSTRAINT sale_comp_stock_movement_scope_fk FOREIGN KEY (stock_movement_id,business_id,outlet_id,product_id,operation_id)
    REFERENCES bar_local.stock_movements(id,business_id,outlet_id,product_id,operation_id),
  CONSTRAINT sale_comp_stock_scope_uq UNIQUE (comp_id,stock_movement_id,business_id,outlet_id,product_id,operation_id)
);

CREATE TABLE bar_local.sale_comp_lot_events (
  comp_id uuid NOT NULL,
  stock_movement_id uuid NOT NULL,
  business_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  product_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  lot_id uuid NOT NULL,
  event_kind text NOT NULL,
  event_delta_quantity numeric(18,6) NOT NULL,
  linked_lot_id uuid,
  PRIMARY KEY (comp_id,stock_movement_id,lot_id,event_kind),
  CONSTRAINT sale_comp_lot_stock_scope_fk FOREIGN KEY (comp_id,stock_movement_id,business_id,outlet_id,product_id,operation_id)
    REFERENCES bar_local.sale_comp_stock_movements(comp_id,stock_movement_id,business_id,outlet_id,product_id,operation_id),
  CONSTRAINT sale_comp_lot_event_fk FOREIGN KEY
    (stock_movement_id,lot_id,event_kind,business_id,outlet_id,product_id)
    REFERENCES bar_local.stock_lot_events
      (stock_movement_id,lot_id,event_kind,business_id,outlet_id,product_id)
);

ALTER TABLE bar_local.sale_comps OWNER TO bar_local_migrator;
ALTER TABLE bar_local.sale_comp_stock_movements OWNER TO bar_local_migrator;
ALTER TABLE bar_local.sale_comp_lot_events OWNER TO bar_local_migrator;
REVOKE ALL ON TABLE bar_local.sale_comps,bar_local.sale_comp_stock_movements,bar_local.sale_comp_lot_events FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.validate_sale_comp_record()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_sale bar_local.sales%ROWTYPE;
  v_line bar_local.sale_lines%ROWTYPE;
BEGIN
  SELECT * INTO v_sale FROM bar_local.sales WHERE id=NEW.sale_id AND business_id=NEW.business_id AND outlet_id=NEW.outlet_id FOR SHARE;
  SELECT * INTO v_line FROM bar_local.sale_lines
   WHERE id=NEW.sale_line_id AND sale_id=NEW.sale_id AND operation_id=NEW.operation_id AND product_id=NEW.product_id FOR SHARE;
  IF NOT FOUND OR v_sale.id IS NULL OR v_line.id IS NULL
     OR v_sale.operation_id<>NEW.operation_id OR v_sale.actor_staff_id<>NEW.actor_staff_id
     OR v_sale.tab_id IS NOT NULL OR v_sale.promotion_code IS NOT NULL
     OR COALESCE(v_sale.promotion_discount,0)<>0 OR v_sale.tip<>0
     OR v_sale.subtotal<>0 OR v_sale.tax<>0 OR v_sale.total<>0
     OR v_sale.tax_config_version IS DISTINCT FROM NEW.tax_config_version
     OR v_sale.tax_mode IS DISTINCT FROM (CASE WHEN NEW.tax_included THEN 'inclusive' ELSE 'exclusive' END)
     OR v_line.operation_id<>NEW.operation_id OR v_line.gross_subtotal<>NEW.menu_value_discount
     OR v_line.gross_discount<>NEW.menu_value_discount OR v_line.line_tax<>0 OR v_line.line_total<>0
     OR round(v_line.line_subtotal-v_line.line_discount,2)<>0
     OR v_line.tax_included IS DISTINCT FROM NEW.tax_included
     OR v_line.tax_config_version IS DISTINCT FROM NEW.tax_config_version
     OR (SELECT count(*) FROM bar_local.sale_lines WHERE sale_id=NEW.sale_id)<>1
     OR EXISTS (SELECT 1 FROM bar_local.sale_tenders WHERE sale_id=NEW.sale_id) THEN
    PERFORM bar_local.raise_business('COMP_LINE_MISMATCH','A comp must attach to its single fully-discounted, zero-tax, zero-due sale line with no tender, tab or promotion.');
  END IF;
  IF NEW.actor_staff_id=NEW.approved_by_staff_id THEN
    PERFORM bar_local.raise_business('MAKER_CHECKER_VIOLATION','A comp must be approved by a different manager.');
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.validate_sale_comp_record() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.validate_sale_comp_record() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER sale_comps_validate_before_insert BEFORE INSERT ON bar_local.sale_comps
  FOR EACH ROW EXECUTE FUNCTION bar_local.validate_sale_comp_record();

CREATE FUNCTION bar_local.reject_sale_comp_evidence_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  PERFORM bar_local.raise_business('COMP_EVIDENCE_IMMUTABLE','Saved comp and stock evidence cannot be edited or deleted.');
  RETURN NULL;
END;
$$;
ALTER FUNCTION bar_local.reject_sale_comp_evidence_mutation() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.reject_sale_comp_evidence_mutation() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER sale_comps_immutable BEFORE UPDATE OR DELETE ON bar_local.sale_comps
  FOR EACH ROW EXECUTE FUNCTION bar_local.reject_sale_comp_evidence_mutation();
CREATE TRIGGER sale_comp_stock_movements_immutable BEFORE UPDATE OR DELETE ON bar_local.sale_comp_stock_movements
  FOR EACH ROW EXECUTE FUNCTION bar_local.reject_sale_comp_evidence_mutation();
CREATE TRIGGER sale_comp_lot_events_immutable BEFORE UPDATE OR DELETE ON bar_local.sale_comp_lot_events
  FOR EACH ROW EXECUTE FUNCTION bar_local.reject_sale_comp_evidence_mutation();

CREATE FUNCTION bar_local.cmd_sale_comp(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_shift bar_local.shifts%ROWTYPE;
  v_quote jsonb;
  v_quote_line jsonb;
  v_lines jsonb:='[]'::jsonb;
  v_line jsonb;
  v_line_id uuid;
  v_sale_id uuid;
  v_comp_id uuid;
  v_approval_id uuid;
  v_manager bar_local.staff%ROWTYPE;
  v_items jsonb;
  v_reason text;
  v_comp_value numeric(14,2);
  v_subtotal numeric(14,2):=0;
  v_discount numeric(14,2):=0;
  v_gross_subtotal numeric(14,2):=0;
  v_gross_discount numeric(14,2):=0;
  v_tax numeric(14,2):=0;
  v_total numeric(14,2):=0;
  v_tax_included boolean;
  v_tax_version integer;
  v_series text;
  v_receipt jsonb;
  v_result jsonb;
  v_stock_evidence jsonb:='[]'::jsonb;
  v_events jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  -- The signed-in Till operator may request a comp with ordinary POS access;
  -- the separate active-manager approval below is the privilege elevation.
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.view');
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.discount');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence(true);
  BEGIN
    IF jsonb_typeof(v_payload) IS DISTINCT FROM 'object' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','A comp requires one shift, one standalone item, a reason and its current quote hash.');
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_payload) AS supplied(key)
         WHERE supplied.key NOT IN ('shift_id','items','reason','approval_id','quote_hash',
           'tenders','tip_amount','promotion_code','tab_id','discount_amount')) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','A comp requires one shift, one standalone item, a reason and its current quote hash; only empty sale-style fields are allowed.');
    END IF;
    IF NOT (v_payload ?& ARRAY['shift_id','items','reason','quote_hash']) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','A comp requires one shift, one standalone item, a reason and its current quote hash.');
    END IF;
    v_reason:=btrim(COALESCE(v_payload->>'reason',''));
    IF length(v_reason)=0 OR length(v_reason)>500 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter a reason of 1–500 characters for the comp.');
    END IF;
    IF jsonb_typeof(v_payload->'items') IS DISTINCT FROM 'array' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','A comp item must be a list containing exactly one saved sale line.');
    END IF;
    IF jsonb_array_length(v_payload->'items')<>1 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','A comp can contain exactly one saved sale line.');
    END IF;
    v_items:=v_payload->'items';
    IF (v_items->0) ? 'combo_id' OR NOT ((v_items->0) ? 'product_id') THEN
      PERFORM bar_local.raise_business('COMP_LINE_MISMATCH','A comp must reference one standalone menu product.');
    END IF;
    IF jsonb_typeof(v_payload->'tenders') IS NOT NULL
       AND jsonb_typeof(v_payload->'tenders') IS DISTINCT FROM 'array' THEN
      PERFORM bar_local.raise_business('COMP_COMP_ONLY','A comp cannot include a tender, tip, promotion, tab or client-calculated discount.');
    END IF;
    IF COALESCE(jsonb_array_length(v_payload->'tenders'),0)<>0
       OR COALESCE(v_payload->>'tip_amount','0') !~ '^-?0(\.0+)?$'
       OR COALESCE(v_payload->>'discount_amount','0') !~ '^-?0(\.0+)?$'
       OR NULLIF(btrim(COALESCE(v_payload->>'promotion_code','')),'') IS NOT NULL
       OR NULLIF(v_payload->>'tab_id','') IS NOT NULL
       THEN
      PERFORM bar_local.raise_business('COMP_COMP_ONLY','A comp cannot include a tender, tip, promotion, tab or client-calculated discount.');
    END IF;
    IF COALESCE(v_payload->>'quote_hash','') !~ '^[0-9a-f]{64}$' THEN
      PERFORM bar_local.raise_business('SALE_QUOTE_REQUIRED','Refresh the verified item price before recording a comp.');
    END IF;
    v_approval_id:=NULLIF(v_payload->>'approval_id','')::uuid;
    IF v_approval_id IS NULL OR p_approval_hash IS NULL OR p_approval_hash !~ '^[0-9a-f]{64}$' THEN
      PERFORM bar_local.raise_business('APPROVAL_REQUIRED','A different manager must approve this exact comp before it can be recorded.');
    END IF;

    v_shift:=bar_local.require_open_shift(v_ctx.business_id,v_ctx.outlet_id,(v_payload->>'shift_id')::uuid,v_ctx.staff_id,true);
    v_quote:=bar_local.calculate_sale_quote(v_ctx,v_shift.id,v_items,NULL,0);
    IF v_payload->>'quote_hash' IS DISTINCT FROM v_quote->>'quote_hash' THEN
      PERFORM bar_local.raise_business('SALE_QUOTE_STALE','The item price, stock, modifiers or saved tax configuration changed. Refresh and review the item before recording the comp.');
    END IF;
    IF jsonb_array_length(COALESCE(v_quote->'lines','[]'::jsonb))<>1 THEN
      PERFORM bar_local.raise_business('COMP_LINE_MISMATCH','The selected item does not resolve to exactly one sale line. Choose one standalone menu item.');
    END IF;
    v_quote_line:=v_quote->'lines'->0;
    v_tax_included:=COALESCE((v_quote->>'tax_inclusive')::boolean,false);
    v_tax_version:=COALESCE((v_quote->>'tax_config_version')::integer,0);
    IF v_tax_version<1 OR v_quote_line->>'tax_config_version' IS DISTINCT FROM v_tax_version::text THEN
      PERFORM bar_local.raise_business('LOCAL_CONFIGURATION_UNAVAILABLE','The current saved tax configuration is unavailable. Refresh the item quote before recording a comp.');
    END IF;

    SELECT COALESCE(jsonb_agg(to_jsonb(priced) ORDER BY priced.line_order),'[]'::jsonb)
      INTO v_lines
      FROM bar_local.price_and_deplete_items(v_ctx.business_id,v_ctx.outlet_id,v_items,
        (p_envelope->>'operation_id')::uuid,v_shift.business_date,true)
        WITH ORDINALITY AS priced(product_id,name,sku,quantity,unit_price,tax_rate,line_subtotal,line_tax,
          line_total,notes,category,modifier_snapshot,recipe_cost,recipe_snapshot,line_order);
    IF jsonb_array_length(v_lines)<>1 THEN
      PERFORM bar_local.raise_business('COMP_LINE_MISMATCH','The selected comp did not resolve to one sale line. No stock movement was committed.');
    END IF;
    v_line:=v_lines->0;
    IF v_line->>'product_id' IS DISTINCT FROM v_quote_line->>'product_id'
       OR (v_line->>'quantity')::numeric IS DISTINCT FROM (v_quote_line->>'quantity')::numeric
       OR (v_line->>'unit_price')::numeric IS DISTINCT FROM (v_quote_line->>'unit_price')::numeric
       OR (v_line->>'tax_rate')::numeric IS DISTINCT FROM (v_quote_line->>'tax_rate')::numeric
       OR (v_line->>'line_subtotal')::numeric IS DISTINCT FROM COALESCE((v_quote_line->>'gross_subtotal')::numeric,(v_quote_line->>'line_subtotal')::numeric)
       OR v_line->'modifier_snapshot' IS DISTINCT FROM v_quote_line->'modifier_snapshot'
       OR v_line->'recipe_snapshot' IS DISTINCT FROM v_quote_line->'recipe_snapshot' THEN
      PERFORM bar_local.raise_business('SALE_QUOTE_STALE','The priced item or its stock recipe differs from the approved quote. Refresh and request a new manager approval.');
    END IF;
    v_comp_value:=(v_line->>'line_subtotal')::numeric;
    IF v_comp_value<=0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','A zero-price item cannot be recorded as a comp.');
    END IF;

    -- Full menu-value discount is derived server-side from the locked current
    -- price. Inclusive tax uses its saved allocation; exclusive tax is removed
    -- for this owner-approved free drink, with a zero due amount in either mode.
    v_lines:=bar_local.finalize_line_discounts(v_lines,v_comp_value);
    v_lines:=bar_local.apply_tax_snapshot_to_lines(v_lines,v_tax_included,v_tax_version);
    IF NOT v_tax_included THEN
      v_line:=v_lines->0;
      v_lines:=jsonb_build_array(v_line||jsonb_build_object('line_tax',0,'line_total',0));
    END IF;
    v_line:=v_lines->0;
    IF (v_line->>'gross_subtotal')::numeric<>v_comp_value
       OR (v_line->>'gross_discount')::numeric<>v_comp_value
       OR (v_line->>'line_tax')::numeric<>0
       OR (v_line->>'line_total')::numeric<>0
       OR round((v_line->>'line_subtotal')::numeric-(v_line->>'line_discount')::numeric,2)<>0 THEN
      PERFORM bar_local.raise_business('COMP_TAX_ALLOCATION_UNAVAILABLE','The saved tax snapshot cannot produce a 100% menu-value discount with zero tax and zero due. No comp was committed.');
    END IF;
    v_subtotal:=(v_line->>'line_subtotal')::numeric-(v_line->>'line_discount')::numeric;
    v_discount:=(v_line->>'line_discount')::numeric;
    v_gross_subtotal:=(v_line->>'gross_subtotal')::numeric;
    v_gross_discount:=(v_line->>'gross_discount')::numeric;
    v_tax:=(v_line->>'line_tax')::numeric;
    v_total:=(v_line->>'line_total')::numeric;

    -- Bind the approval to this exact command payload (including line, reason,
    -- quote, scope and operation ID) and enforce an independent active manager.
    PERFORM 1 FROM bar_local.approvals a
     WHERE a.id=v_approval_id AND a.business_id=v_ctx.business_id AND a.outlet_id=v_ctx.outlet_id
       AND a.capability='pos.discount' AND a.operation_hash=p_approval_hash
       AND a.target_type='sale_comp' AND a.target_id=(p_envelope->>'operation_id')::uuid
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('APPROVAL_SCOPE_MISMATCH','This manager approval is not bound to this exact comp, reason and item. Obtain a fresh approval.');
    END IF;
    SELECT s.* INTO v_manager FROM bar_local.staff s
     JOIN bar_local.approvals a ON a.approved_by=s.id
     WHERE a.id=v_approval_id AND s.business_id=v_ctx.business_id FOR SHARE OF s;
    IF NOT FOUND OR v_manager.status<>'active' OR v_manager.role NOT IN ('owner','manager')
       OR NOT ('pos.discount'=ANY(v_manager.capabilities)) OR v_manager.id=v_ctx.staff_id THEN
      PERFORM bar_local.raise_business('APPROVAL_INVALID','The comp needs approval from a different active owner or manager with discount authority.');
    END IF;
    PERFORM bar_local.consume_approval(v_approval_id,p_approval_hash,'pos.discount',
      v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id);

    SELECT COALESCE(value #>> '{}','BAR') INTO v_series FROM bar_local.settings WHERE key='receipt_series';
    v_series:=COALESCE(v_series,'BAR');
    INSERT INTO bar_local.sales
      (business_id,outlet_id,shift_id,device_id,actor_staff_id,receipt_number,receipt_series,business_date,
       subtotal,discount,tax,tip,total,promotion_discount,operation_id,gross_subtotal,gross_discount)
    VALUES
      (v_ctx.business_id,v_ctx.outlet_id,v_shift.id,v_ctx.device_id,v_ctx.staff_id,v_seq.receipt_sequence,
       v_series,v_shift.business_date,v_subtotal,v_discount,v_tax,0,v_total,0,
       (p_envelope->>'operation_id')::uuid,v_gross_subtotal,v_gross_discount)
    RETURNING id INTO v_sale_id;

    INSERT INTO bar_local.sale_lines
      (sale_id,line_number,product_id,name_snapshot,sku_snapshot,quantity,unit_price,tax_rate,
       line_subtotal,line_discount,line_tax,line_total,notes,modifier_snapshot,recipe_cost,recipe_snapshot,
       operation_id,tax_included,tax_config_version,gross_subtotal,gross_discount)
    VALUES
      (v_sale_id,1,(v_line->>'product_id')::uuid,v_line->>'name',v_line->>'sku',
       (v_line->>'quantity')::numeric,(v_line->>'unit_price')::numeric,(v_line->>'tax_rate')::numeric,
       (v_line->>'line_subtotal')::numeric,(v_line->>'line_discount')::numeric,0,0,
       v_line->>'notes',COALESCE(v_line->'modifier_snapshot','[]'::jsonb),
       COALESCE((v_line->>'recipe_cost')::numeric,0),COALESCE(v_line->'recipe_snapshot','[]'::jsonb),
       (p_envelope->>'operation_id')::uuid,v_tax_included,v_tax_version,v_comp_value,v_comp_value)
    RETURNING id INTO v_line_id;

    INSERT INTO bar_local.sale_comps
      (business_id,outlet_id,sale_id,sale_line_id,product_id,operation_id,actor_staff_id,
       approved_by_staff_id,approval_id,reason,menu_value_discount,tax_included,tax_config_version)
    SELECT v_ctx.business_id,v_ctx.outlet_id,v_sale_id,v_line_id,(v_line->>'product_id')::uuid,
       (p_envelope->>'operation_id')::uuid,v_ctx.staff_id,a.approved_by,v_approval_id,v_reason,
       v_comp_value,v_tax_included,v_tax_version
      FROM bar_local.approvals a WHERE a.id=v_approval_id;
    SELECT id INTO v_comp_id FROM bar_local.sale_comps WHERE sale_line_id=v_line_id;

    INSERT INTO bar_local.sale_comp_stock_movements
      (comp_id,stock_movement_id,business_id,outlet_id,product_id,operation_id,movement_delta,movement_reason,unit_cost)
    SELECT v_comp_id,m.id,m.business_id,m.outlet_id,m.product_id,m.operation_id,m.delta,m.reason,m.unit_cost
      FROM bar_local.stock_movements m
     WHERE m.operation_id=(p_envelope->>'operation_id')::uuid
       AND m.business_id=v_ctx.business_id AND m.outlet_id=v_ctx.outlet_id
     ORDER BY m.id;

    INSERT INTO bar_local.sale_comp_lot_events
      (comp_id,stock_movement_id,business_id,outlet_id,product_id,operation_id,lot_id,event_kind,event_delta_quantity,linked_lot_id)
    SELECT movement.comp_id,movement.stock_movement_id,movement.business_id,movement.outlet_id,
       movement.product_id,movement.operation_id,event.lot_id,event.event_kind,event.delta_quantity,event.linked_lot_id
      FROM bar_local.sale_comp_stock_movements movement
      JOIN bar_local.stock_lot_events event ON event.stock_movement_id=movement.stock_movement_id
     WHERE movement.comp_id=v_comp_id
     ORDER BY movement.stock_movement_id,event.lot_id,event.event_kind;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'stock_movement_id',movement.stock_movement_id,'product_id',movement.product_id,
      'delta_quantity',movement.movement_delta::text,'reason',movement.movement_reason,'unit_cost',movement.unit_cost::text,
      'lot_events',COALESCE((SELECT jsonb_agg(jsonb_build_object('lot_id',event.lot_id,'event_kind',event.event_kind,
        'delta_quantity',event.event_delta_quantity::text,'linked_lot_id',event.linked_lot_id)
        ORDER BY event.lot_id,event.event_kind)
        FROM bar_local.sale_comp_lot_events event
        WHERE event.comp_id=movement.comp_id AND event.stock_movement_id=movement.stock_movement_id),'[]'::jsonb)
    ) ORDER BY movement.stock_movement_id),'[]'::jsonb)
      INTO v_stock_evidence FROM bar_local.sale_comp_stock_movements movement WHERE movement.comp_id=v_comp_id;

    v_receipt:=bar_local.build_receipt(v_sale_id)||jsonb_build_object('comp',jsonb_build_object(
      'comp_id',v_comp_id,'sale_line_id',v_line_id,'product_id',(v_line->>'product_id')::uuid,'reason',v_reason,
      'menu_value_discount',v_comp_value::text,'tax_removed',true,'stock_movements',v_stock_evidence));
    INSERT INTO bar_local.print_jobs(business_id,outlet_id,operation_id,sale_id,payload)
    VALUES(v_ctx.business_id,v_ctx.outlet_id,(p_envelope->>'operation_id')::uuid,v_sale_id,v_receipt);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'sale.comp.created',(p_envelope->>'operation_id')::uuid,NULL,jsonb_build_object(
        'sale_id',v_sale_id,'sale_line_id',v_line_id,'comp_id',v_comp_id,'approved_by_staff_id',v_manager.id,
        'reason',v_reason,'menu_value_discount',v_comp_value,'tax_removed',true,'stock_movements',v_stock_evidence));
    v_events:=jsonb_build_array(jsonb_build_object('event_type','sale.committed','payload',jsonb_build_object(
      'sale_id',v_sale_id,'sale_line_id',v_line_id,'comp_id',v_comp_id,'receipt',v_receipt,'shift_id',v_shift.id,'tab_id',NULL)));
    v_result:=jsonb_build_object('sale_id',v_sale_id,'sale_line_id',v_line_id,'comp_id',v_comp_id,
      'product_id',(v_line->>'product_id')::uuid,
      'reason',v_reason,'menu_value_discount',v_comp_value::text,'tax_removed',true,
      'stock_movements',v_stock_evidence,'receipt',v_receipt,'change','0.00');
    v_receipt:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,
      v_result,v_receipt,v_events,v_shift.business_date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_receipt,'result',v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_sale_comp(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_sale_comp(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_sale_comp(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_sale_comp(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_sale_comp(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES('cmd_sale_comp') ON CONFLICT(function_name) DO NOTHING;
