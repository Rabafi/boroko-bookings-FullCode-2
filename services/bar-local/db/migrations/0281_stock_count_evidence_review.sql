-- Counts are observations. Applying a variance is a separate, independently
-- approved operation against the unchanged source revision.
CREATE TABLE bar_local.stock_count_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id), product_id uuid NOT NULL REFERENCES bar_local.products(id),
  operation_id uuid NOT NULL, observed_by uuid NOT NULL REFERENCES bar_local.staff(id),
  baseline_version integer NOT NULL CHECK (baseline_version >= 0), baseline_quantity numeric(18,6) NOT NULL CHECK (baseline_quantity >= 0),
  counted_quantity numeric(18,6) NOT NULL CHECK (counted_quantity >= 0), reason text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','no_variance','applied')),
  lot_id uuid REFERENCES bar_local.stock_lots(id), lot_version integer, product_version integer,
  conversion_version integer, counted_bottles numeric(18,6), counted_pours numeric(18,6),
  applied_operation_id uuid, approved_by uuid REFERENCES bar_local.staff(id), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (operation_id,product_id), UNIQUE (applied_operation_id)
);
ALTER TABLE bar_local.stock_count_evidence OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.stock_count_evidence FROM PUBLIC,bar_local_runtime;

ALTER FUNCTION bar_local.cmd_stock_batch_record(text,uuid,jsonb,text,text) RENAME TO cmd_stock_batch_before_count_evidence;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_batch_before_count_evidence(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.cmd_stock_batch_record(t text,d uuid,e jsonb,h text,a text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; cl record; seq record; p jsonb:=e->'payload'; line jsonb;
  prod bar_local.products%ROWTYPE; lot bar_local.stock_lots%ROWTYPE;
  cv bar_local.stock_unit_conversion_versions%ROWTYPE; qty numeric(18,6); baseline integer; inserted boolean;
  counted numeric(18,6); count_id uuid; rows jsonb:='[]'::jsonb; result jsonb; receipt jsonb;
  err jsonb; code text; message text;
BEGIN
  IF p->>'mode' NOT IN ('count','lot_count') OR p->>'mode' IS NULL THEN
    RETURN bar_local.cmd_stock_batch_before_count_evidence(t,d,e,h,a);
  END IF;
  c:=bar_local.current_session(t,d,(e->>'authority_id')::uuid,(e->>'authority_epoch')::bigint,
    (e->>'business_id')::uuid,(e->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'inventory.manage');
  IF p->>'mode'='lot_count' THEN PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro'); END IF;
  SELECT * INTO cl FROM bar_local.claim_operation(c,e,h);
  IF cl.replayed THEN
    IF cl.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',cl.receipt,'result',cl.result); END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',cl.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  BEGIN
    IF jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'lines') NOT BETWEEN 1 AND 200
      OR (p->>'mode'='lot_count' AND jsonb_array_length(p->'lines')<>1)
      OR (SELECT count(*)<>count(DISTINCT x->>'product_id') FROM jsonb_array_elements(p->'lines') x) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose distinct stock items for the count.');
    END IF;
    FOR line IN SELECT value FROM jsonb_array_elements(p->'lines') ORDER BY value->>'product_id' LOOP
      IF (p->>'mode'<>'lot_count' AND COALESCE(line->>'quantity','') !~ '^(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?$')
        OR COALESCE(line->>'expected_stock_version','') !~ '^(0|[1-9][0-9]{0,8})$'
        OR length(btrim(COALESCE(line->>'reason',''))) NOT BETWEEN 1 AND 500 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Each count needs a quantity, source revision and reason.');
      END IF;
      SELECT * INTO prod FROM bar_local.products WHERE id=(line->>'product_id')::uuid AND business_id=c.business_id FOR SHARE;
      IF NOT FOUND OR NOT prod.track_stock OR NOT prod.active THEN PERFORM bar_local.raise_business('STOCK_ITEM_NOT_FOUND','This counted item is unavailable.'); END IF;
      SELECT quantity,version INTO qty,baseline FROM bar_local.stock_balances
        WHERE business_id=c.business_id AND outlet_id=c.outlet_id AND product_id=prod.id FOR UPDATE;
      IF NOT FOUND THEN qty:=0; baseline:=0; END IF;
      IF baseline<>(line->>'expected_stock_version')::integer THEN
        PERFORM bar_local.raise_business('STOCK_VERSION_CONFLICT','Stock moved after the count sheet was loaded. Refresh and recount; no adjustment was made.');
      END IF;
      IF p->>'mode'='lot_count' THEN
        IF prod.version IS DISTINCT FROM (line->>'expected_product_version')::integer THEN
          PERFORM bar_local.raise_business('STALE_VERSION','The stock item changed. Refresh and recount.');
        END IF;
        SELECT * INTO lot FROM bar_local.stock_lots WHERE id=(line->>'lot_id')::uuid AND business_id=c.business_id
          AND outlet_id=c.outlet_id AND product_id=prod.id FOR UPDATE;
        IF NOT FOUND OR lot.version IS DISTINCT FROM (line->>'expected_lot_version')::integer
          OR lot.conversion_version IS DISTINCT FROM (line->>'expected_conversion_version')::integer
          OR lot.source_kind='manual_registration' OR (lot.origin_movement_id IS NULL AND lot.source_kind<>'legacy_unallocated') THEN
          PERFORM bar_local.raise_business('STALE_VERSION','The lot or its conversion changed or lacks provenance. Refresh and recount.');
        END IF;
        IF lot.conversion_version IS NOT NULL THEN
          SELECT * INTO cv FROM bar_local.stock_unit_conversion_versions WHERE business_id=c.business_id AND outlet_id=c.outlet_id
            AND product_id=prod.id AND version=lot.conversion_version FOR SHARE;
          IF NOT FOUND OR cv.base_unit IS DISTINCT FROM prod.unit OR (line->>'counted_bottles') IS NULL OR (line->>'counted_pours') IS NULL
            OR (line->>'counted_bottles')::numeric<0 OR (line->>'counted_bottles')::numeric<>trunc((line->>'counted_bottles')::numeric)
            OR (line->>'counted_pours')::numeric<0 THEN
            PERFORM bar_local.raise_business('STOCK_CONVERSION_STALE','The saved bottle/pour conversion is unavailable. Refresh and recount.');
          END IF;
          counted:=(line->>'counted_bottles')::numeric*cv.base_per_bottle+(line->>'counted_pours')::numeric*cv.base_per_pour;
          IF counted<>round(counted,6) OR counted>999999999999.999999 THEN
            PERFORM bar_local.raise_business('VALIDATION_FAILED','The measured count cannot be represented in the base unit.');
          END IF;
        ELSE counted:=(line->>'quantity')::numeric; END IF;
        IF counted IS NULL OR counted<0 THEN PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter a valid physical quantity.'); END IF;
        qty:=lot.remaining_quantity;
      ELSE counted:=(line->>'quantity')::numeric; END IF;
      INSERT INTO bar_local.stock_count_evidence(business_id,outlet_id,product_id,operation_id,observed_by,
        baseline_version,baseline_quantity,counted_quantity,reason,status,lot_id,lot_version,product_version,conversion_version,counted_bottles,counted_pours)
      VALUES(c.business_id,c.outlet_id,prod.id,(e->>'operation_id')::uuid,c.staff_id,baseline,qty,counted,
        btrim(line->>'reason'),CASE WHEN counted=qty THEN 'no_variance' ELSE 'pending' END,
        CASE WHEN p->>'mode'='lot_count' THEN lot.id END,CASE WHEN p->>'mode'='lot_count' THEN lot.version END,
        CASE WHEN p->>'mode'='lot_count' THEN prod.version END,CASE WHEN p->>'mode'='lot_count' THEN lot.conversion_version END,
        (line->>'counted_bottles')::numeric,(line->>'counted_pours')::numeric) RETURNING id INTO count_id;
      rows:=rows||jsonb_build_array(jsonb_build_object('count_id',count_id,'product_id',prod.id,
        'status',CASE WHEN counted=qty THEN 'no_variance' ELSE 'pending' END));
    END LOOP;
    result:=jsonb_build_object('mode',p->>'mode','lines',rows,'outlet_id',c.outlet_id);
    PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,'stock.count.observed',(e->>'operation_id')::uuid,NULL,result);
    receipt:=bar_local.finish_committed((e->>'operation_id')::uuid,seq.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type','stock.count.observed','payload',result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',receipt,'result',result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
    err:=bar_local.record_refusal((e->>'operation_id')::uuid,code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    err:=bar_local.record_refusal((e->>'operation_id')::uuid,'VALIDATION_FAILED','Invalid count identity or quantity.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_batch_record(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_stock_batch_record(text,uuid,jsonb,text,text) TO bar_local_runtime;

CREATE FUNCTION bar_local.cmd_stock_count_apply(t text,d uuid,e jsonb,h text,a text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; cl record; seq record; p jsonb:=e->'payload'; r bar_local.stock_count_evidence%ROWTYPE;
  qty numeric(18,6); ver integer; inserted boolean; delta numeric(18,6); approval uuid; approver uuid;
  lot bar_local.stock_lots%ROWTYPE; cv bar_local.stock_unit_conversion_versions%ROWTYPE; prod bar_local.products%ROWTYPE;
  movement uuid; unit_cost numeric(18,6); count_value numeric(18,2); total_lots numeric(18,6); disposition text;
  result jsonb; receipt jsonb; err jsonb; code text; message text;
BEGIN
  c:=bar_local.current_session(t,d,(e->>'authority_id')::uuid,(e->>'authority_epoch')::bigint,(e->>'business_id')::uuid,(e->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'inventory.manage');
  SELECT * INTO cl FROM bar_local.claim_operation(c,e,h);
  IF cl.replayed THEN
    IF cl.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',cl.receipt,'result',cl.result); END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',cl.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  BEGIN
    IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('count_id','reason','approval_id','disposition_code'))
      OR length(btrim(COALESCE(p->>'reason',''))) NOT BETWEEN 1 AND 500 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose a saved count and enter the adjustment reason.');
    END IF;
    SELECT * INTO r FROM bar_local.stock_count_evidence WHERE id=(p->>'count_id')::uuid
      AND business_id=c.business_id AND outlet_id=c.outlet_id FOR UPDATE;
    IF NOT FOUND OR r.status<>'pending' THEN PERFORM bar_local.raise_business('STOCK_VERSION_CONFLICT','This count is unavailable or already resolved.'); END IF;
    SELECT * INTO prod FROM bar_local.products WHERE id=r.product_id AND business_id=c.business_id AND active AND track_stock FOR SHARE;
    IF NOT FOUND THEN PERFORM bar_local.raise_business('STOCK_ITEM_NOT_FOUND','This counted item is no longer active.'); END IF;
    approval:=bar_local.consume_approval((p->>'approval_id')::uuid,a,'inventory.approve',c.business_id,c.outlet_id,c.staff_id);
    SELECT approved_by INTO approver FROM bar_local.approvals WHERE id=approval;
    IF approver IS NULL OR approver=r.observed_by THEN PERFORM bar_local.raise_business('MAKER_CHECKER_VIOLATION','A different manager must approve the count variance.'); END IF;
    INSERT INTO bar_local.stock_balances(business_id,outlet_id,product_id,quantity) VALUES(c.business_id,c.outlet_id,r.product_id,0)
      ON CONFLICT DO NOTHING RETURNING true INTO inserted;
    SELECT quantity,version INTO qty,ver FROM bar_local.stock_balances WHERE business_id=c.business_id AND outlet_id=c.outlet_id AND product_id=r.product_id FOR UPDATE;
    IF inserted IS TRUE THEN ver:=0; END IF;
    IF ver<>r.baseline_version OR (r.lot_id IS NULL AND qty<>r.baseline_quantity) THEN
      PERFORM bar_local.raise_business('STOCK_VERSION_CONFLICT','Stock moved after the count. Recount before approving a variance.');
    END IF;
    delta:=r.counted_quantity-r.baseline_quantity;
    IF r.lot_id IS NOT NULL THEN
      IF e->>'command' IS DISTINCT FROM 'stock.liquor_count' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Use the lot variance approval workflow for this count.');
      END IF;
      PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
      PERFORM 1 FROM bar_local.stock_lots WHERE business_id=c.business_id AND outlet_id=c.outlet_id
        AND product_id=r.product_id ORDER BY id FOR UPDATE;
      SELECT * INTO lot FROM bar_local.stock_lots WHERE id=r.lot_id AND business_id=c.business_id
        AND outlet_id=c.outlet_id AND product_id=r.product_id;
      IF NOT FOUND OR lot.version<>r.lot_version OR lot.remaining_quantity<>r.baseline_quantity
        OR lot.conversion_version IS DISTINCT FROM r.conversion_version OR prod.version<>r.product_version THEN
        PERFORM bar_local.raise_business('STOCK_VERSION_CONFLICT','The counted lot or conversion changed. Recount before applying.');
      END IF;
      SELECT COALESCE(sum(remaining_quantity) FILTER (WHERE source_kind<>'manual_registration'),0) INTO total_lots
        FROM bar_local.stock_lots WHERE business_id=c.business_id AND outlet_id=c.outlet_id AND product_id=r.product_id;
      IF total_lots<>qty OR qty+delta<0 THEN PERFORM bar_local.raise_business('STOCK_LOT_BALANCE_MISMATCH','Reconcile the lot ledger before applying this variance.'); END IF;
      disposition:=p->>'disposition_code';
      IF disposition IS NULL OR disposition NOT IN ('waste','comp','unexplained') OR (delta>=0 AND disposition<>'unexplained') THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose a valid disposition for this variance.');
      END IF;
      SELECT m.unit_cost INTO unit_cost FROM bar_local.stock_movements m WHERE m.id=lot.origin_movement_id
        AND m.business_id=c.business_id AND m.outlet_id=c.outlet_id;
      IF unit_cost IS NOT NULL AND unit_cost>=0 THEN count_value:=round(abs(delta)*unit_cost,2); END IF;
    ELSIF e->>'command' IS DISTINCT FROM 'stock.count.apply' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Use the routine count variance approval workflow for this count.');
    END IF;
    -- An aggregate shortage cannot identify which of several lots was lost.
    -- Do not invent lot provenance through automatic FEFO allocation.
    IF delta<0 AND r.lot_id IS NULL THEN
      PERFORM 1 FROM bar_local.stock_lots WHERE business_id=c.business_id AND outlet_id=c.outlet_id
        AND product_id=r.product_id ORDER BY id FOR UPDATE;
      IF (SELECT count(*) FROM bar_local.stock_lots WHERE business_id=c.business_id AND outlet_id=c.outlet_id
        AND product_id=r.product_id AND remaining_quantity>0 AND source_kind<>'manual_registration')>1
        OR (SELECT COALESCE(sum(remaining_quantity) FILTER (WHERE source_kind<>'manual_registration'),0)
          FROM bar_local.stock_lots WHERE business_id=c.business_id AND outlet_id=c.outlet_id AND product_id=r.product_id)<>qty THEN
        PERFORM bar_local.raise_business('STOCK_LOT_BALANCE_MISMATCH','This shortage needs a lot-specific reconciliation. Review the lot ledger before applying it.');
      END IF;
    END IF;
    UPDATE bar_local.stock_balances SET quantity=quantity+delta,version=version+1,updated_at=now()
      WHERE business_id=c.business_id AND outlet_id=c.outlet_id AND product_id=r.product_id;
    INSERT INTO bar_local.stock_movements(business_id,outlet_id,product_id,delta,reason,operation_id,business_date,reference,unit_cost,lot_id)
      VALUES(c.business_id,c.outlet_id,r.product_id,delta,CASE WHEN r.lot_id IS NOT NULL AND delta<0 THEN 'stock.waste' ELSE 'stock.stocktake' END,
        (e->>'operation_id')::uuid,bar_local.current_business_date(),'Count '||r.id::text||' · '||btrim(p->>'reason'),
        unit_cost,CASE WHEN r.lot_id IS NOT NULL AND delta<0 THEN r.lot_id END) RETURNING id INTO movement;
    IF r.lot_id IS NOT NULL THEN
      IF delta>0 THEN
        UPDATE bar_local.stock_lots SET parent_lot_id=r.lot_id,provenance='Physical count surplus linked to observed lot '||r.lot_id::text
          WHERE origin_movement_id=movement AND business_id=c.business_id AND outlet_id=c.outlet_id AND product_id=r.product_id;
      END IF;
      IF r.conversion_version IS NOT NULL THEN
        SELECT * INTO cv FROM bar_local.stock_unit_conversion_versions WHERE business_id=c.business_id AND outlet_id=c.outlet_id
          AND product_id=r.product_id AND version=r.conversion_version;
      END IF;
      INSERT INTO bar_local.liquor_count_records(business_id,outlet_id,product_id,lot_id,operation_id,stock_movement_id,approval_id,
        business_date,counted_by,approved_by,product_version,expected_quantity,counted_quantity,variance_quantity,unit_cost,variance_value,
        cost_complete,disposition_code,reason,conversion_version,counted_bottles,counted_pours,base_per_bottle_snapshot,
        bottles_per_case_snapshot,base_per_pour_snapshot)
      VALUES(c.business_id,c.outlet_id,r.product_id,r.lot_id,(e->>'operation_id')::uuid,movement,approval,
        bar_local.current_business_date(),r.observed_by,approver,r.product_version,r.baseline_quantity,r.counted_quantity,delta,
        unit_cost,count_value,count_value IS NOT NULL,disposition,btrim(p->>'reason'),r.conversion_version,r.counted_bottles,
        r.counted_pours,cv.base_per_bottle,cv.bottles_per_case,cv.base_per_pour);
    END IF;
    UPDATE bar_local.stock_count_evidence SET status='applied',applied_operation_id=(e->>'operation_id')::uuid,approved_by=approver WHERE id=r.id;
    result:=jsonb_build_object('count_id',r.id,'product_id',r.product_id,'delta',delta::text,'status','applied');
    PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,'stock.count.applied',(e->>'operation_id')::uuid,
      jsonb_build_object('count_id',r.id,'baseline_version',r.baseline_version),result||jsonb_build_object('approved_by',approver));
    receipt:=bar_local.finish_committed((e->>'operation_id')::uuid,seq.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type','stock.count.applied','payload',result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',receipt,'result',result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
    err:=bar_local.record_refusal((e->>'operation_id')::uuid,code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    err:=bar_local.record_refusal((e->>'operation_id')::uuid,'VALIDATION_FAILED','Invalid count or approval identity.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_count_apply(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_stock_count_apply(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES ('cmd_stock_count_apply') ON CONFLICT DO NOTHING;

-- Existing committed liquor counts remain recoverable. New counts are observed
-- first, then reviewed using the same command name with a saved count identity.
ALTER FUNCTION bar_local.cmd_stock_liquor_count(text,uuid,jsonb,text,text) RENAME TO cmd_stock_liquor_count_before_evidence;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_liquor_count_before_evidence(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.cmd_stock_liquor_count(t text,d uuid,e jsonb,h text,a text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; cl record; seq record; err jsonb;
BEGIN
  IF e->'payload'->>'count_id' IS NOT NULL THEN RETURN bar_local.cmd_stock_count_apply(t,d,e,h,a); END IF;
  c:=bar_local.current_session(t,d,(e->>'authority_id')::uuid,(e->>'authority_epoch')::bigint,(e->>'business_id')::uuid,(e->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'inventory.manage');
  SELECT * INTO cl FROM bar_local.claim_operation(c,e,h);
  IF cl.replayed THEN
    IF cl.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',cl.receipt,'result',cl.result); END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',cl.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  err:=bar_local.record_refusal((e->>'operation_id')::uuid,'VALIDATION_FAILED','Record the lot count first, then review and approve any variance.');
  RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_liquor_count(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_stock_liquor_count(text,uuid,jsonb,text,text) TO bar_local_runtime;

-- The old single-count command remains replayable, but cannot create a new
-- unreviewed stock movement. New callers use the evidence workflow above.
ALTER FUNCTION bar_local.cmd_stock_stocktake(text,uuid,jsonb,text,text) RENAME TO cmd_stock_stocktake_before_evidence;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_stocktake_before_evidence(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.cmd_stock_stocktake(t text,d uuid,e jsonb,h text,a text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; cl record; seq record; err jsonb;
BEGIN
  c:=bar_local.current_session(t,d,(e->>'authority_id')::uuid,(e->>'authority_epoch')::bigint,(e->>'business_id')::uuid,(e->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'inventory.manage');
  SELECT * INTO cl FROM bar_local.claim_operation(c,e,h);
  IF cl.replayed THEN
    IF cl.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',cl.receipt,'result',cl.result); END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',cl.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  err:=bar_local.record_refusal((e->>'operation_id')::uuid,'VALIDATION_FAILED','Use the count evidence workflow and separately approve any variance.');
  RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_stocktake(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_stock_stocktake(text,uuid,jsonb,text,text) TO bar_local_runtime;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_count_evidence;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_count_evidence(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(t text,d uuid,aid uuid,epoch bigint,q text,f jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; outlet uuid; n integer; data jsonb; more boolean:=false; cursor_value text; watermark bigint; lot_allowed boolean:=false;
BEGIN
  IF q IS DISTINCT FROM 'stock.counts' THEN RETURN bar_local.query_dispatch_before_count_evidence(t,d,aid,epoch,q,f); END IF;
  c:=bar_local.query_session(t,d,aid,epoch); PERFORM bar_local.assert_capability(c.capabilities,'inventory.approve');
  outlet:=bar_local.query_outlet(c,COALESCE(f,'{}'::jsonb)); n:=bar_local.query_limit(COALESCE(f,'{}'::jsonb),100,500);
  BEGIN
    PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro'); lot_allowed:=true;
  EXCEPTION WHEN SQLSTATE 'BL001' THEN lot_allowed:=false;
  END;
  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) INTO data FROM (
    SELECT r.id,r.product_id,r.lot_id,p.name AS product_name,p.unit,r.baseline_version,r.baseline_quantity::text,
      r.counted_quantity::text,CASE WHEN r.status='pending' AND (COALESCE(sb.version,0)<>r.baseline_version
        OR (r.lot_id IS NOT NULL AND (l.id IS NULL OR l.version<>r.lot_version OR p.version<>r.product_version
          OR l.conversion_version IS DISTINCT FROM r.conversion_version))) THEN 'conflict' ELSE r.status END AS status,
      r.reason,r.observed_by,r.created_at
      FROM bar_local.stock_count_evidence r JOIN bar_local.products p ON p.id=r.product_id
      LEFT JOIN bar_local.stock_balances sb ON sb.business_id=r.business_id AND sb.outlet_id=r.outlet_id AND sb.product_id=r.product_id
      LEFT JOIN bar_local.stock_lots l ON l.id=r.lot_id AND l.business_id=r.business_id AND l.outlet_id=r.outlet_id
     WHERE r.business_id=c.business_id AND r.outlet_id=outlet AND (f->>'cursor' IS NULL OR r.id::text>f->>'cursor')
       AND (r.lot_id IS NULL OR lot_allowed)
     ORDER BY r.id LIMIT n+1
  ) x;
  IF jsonb_array_length(data)>n THEN data:=data-n; more:=true; cursor_value:=data->-1->>'id'; END IF;
  SELECT commit_sequence INTO watermark FROM bar_local.authority_counter WHERE singleton;
  RETURN jsonb_build_object('data',data,'pagination',jsonb_build_object('has_more',more,'next_cursor',cursor_value),
    'snapshot_watermark',COALESCE(watermark,0),'scope',jsonb_build_object('business_id',c.business_id,'outlet_id',outlet,
      'device_id',c.device_id,'actor_staff_id',c.staff_id,'role',c.role),'complete',true,'unavailable','[]'::jsonb,
    'as_of',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
