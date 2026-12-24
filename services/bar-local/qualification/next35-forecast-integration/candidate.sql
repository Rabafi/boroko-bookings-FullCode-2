-- UNINSTALLED. Depends on the NEXT-35 observation candidates.
-- No function in this file is granted to the runtime or registered in dispatch.
CREATE FUNCTION bar_local.stock_forecast_policy_valid(p jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE k text;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p) AS keys(key) WHERE keys.key NOT IN
    ('product_id','supplier_id','expected_version','lookback_days','min_samples_per_weekday','min_positive_days',
     'review_days','safety_stock_micros','lead_time_days','pack_micros','minimum_order_micros','enabled','reason')) THEN RETURN false; END IF;
  FOREACH k IN ARRAY ARRAY['product_id','supplier_id'] LOOP
    IF jsonb_typeof(p->k) IS DISTINCT FROM 'string' OR
      coalesce(p->>k,'') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN false; END IF;
  END LOOP;
  FOREACH k IN ARRAY ARRAY['expected_version','lookback_days','min_samples_per_weekday','min_positive_days','review_days','lead_time_days'] LOOP
    IF jsonb_typeof(p->k) IS DISTINCT FROM 'number' OR coalesce(p->>k,'') !~ '^(0|[1-9][0-9]{0,8})$' THEN RETURN false; END IF;
  END LOOP;
  FOREACH k IN ARRAY ARRAY['safety_stock_micros','pack_micros','minimum_order_micros'] LOOP
    IF jsonb_typeof(p->k) IS DISTINCT FROM 'string' OR coalesce(p->>k,'') !~ '^(0|[1-9][0-9]{0,17})$' THEN RETURN false; END IF;
  END LOOP;
  RETURN coalesce(jsonb_typeof(p->'enabled')='boolean' AND jsonb_typeof(p->'reason')='string'
    AND length(btrim(p->>'reason')) BETWEEN 1 AND 500
    AND (p->>'lookback_days')::integer BETWEEN 1 AND 90
    AND (p->>'min_samples_per_weekday')::integer BETWEEN 1 AND 53
    AND (p->>'min_positive_days')::integer BETWEEN 0 AND 366
    AND (p->>'review_days')::integer BETWEEN 1 AND 60
    AND (p->>'lead_time_days')::integer BETWEEN 0 AND 60
    AND (p->>'lead_time_days')::integer+(p->>'review_days')::integer<=61
    AND (p->>'pack_micros')::numeric>0,false);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RETURN false;
END;
$$;

-- Supplier terms and forecasting policy are one reviewed, immutable revision.
CREATE TABLE bar_local.stock_forecast_policy_versions (
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  product_id uuid NOT NULL REFERENCES bar_local.products(id),
  supplier_id uuid NOT NULL REFERENCES bar_local.suppliers(id),
  unit_id uuid NOT NULL REFERENCES bar_local.stock_observation_units(unit_id),
  version integer NOT NULL CHECK (version>0),
  spec jsonb NOT NULL CHECK (bar_local.stock_forecast_policy_valid(spec)),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  actor_staff_id uuid NOT NULL REFERENCES bar_local.staff(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (business_id,outlet_id,product_id,supplier_id,version)
);
CREATE FUNCTION bar_local.stock_forecast_policy_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Forecast policy revisions are immutable'; END IF;
  -- Serialize insertions against draft validation, including the first revision.
  PERFORM 1 FROM bar_local.authority_counter WHERE singleton FOR UPDATE;
  RETURN NEW;
END;
$$;
CREATE TRIGGER stock_forecast_policy_guard BEFORE INSERT OR UPDATE OR DELETE
  ON bar_local.stock_forecast_policy_versions FOR EACH ROW EXECUTE FUNCTION bar_local.stock_forecast_policy_guard();

CREATE FUNCTION bar_local.cmd_stock_forecast_policy_set(t text,dev uuid,e jsonb,h text,a_hash text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; cl record; seq record; p jsonb:=e->'payload'; v integer; unit_identity uuid;
  result jsonb; receipt jsonb; code text; message text; err jsonb;
BEGIN
  IF e->>'command' IS DISTINCT FROM 'stock.forecast_policy.set' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Invalid forecast policy command.'); END IF;
  c:=bar_local.current_session(t,dev,(e->>'authority_id')::uuid,(e->>'authority_epoch')::bigint,
    (e->>'business_id')::uuid,(e->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'inventory.manage');
  IF c.role<>'owner' THEN PERFORM bar_local.raise_business('ENTITLEMENT_DENIED','Only the owner may change forecast policy.'); END IF;
  PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
  SELECT * INTO cl FROM bar_local.claim_operation(c,e,h);
  IF cl.replayed THEN
    IF cl.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',cl.receipt,'result',cl.result); END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',cl.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  BEGIN
    IF NOT bar_local.stock_forecast_policy_valid(p) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Review the forecast policy and supplier terms.'); END IF;
    IF NOT EXISTS(SELECT 1 FROM bar_local.products WHERE business_id=c.business_id AND id=(p->>'product_id')::uuid AND active AND track_stock)
      OR NOT EXISTS(SELECT 1 FROM bar_local.suppliers WHERE business_id=c.business_id AND id=(p->>'supplier_id')::uuid AND active)
      OR NOT EXISTS(SELECT 1 FROM bar_local.supplier_items WHERE business_id=c.business_id AND outlet_id=c.outlet_id
        AND product_id=(p->>'product_id')::uuid AND supplier_id=(p->>'supplier_id')::uuid) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose an active preferred supplier and tracked product.'); END IF;
    SELECT coalesce(max(version),0) INTO v FROM bar_local.stock_forecast_policy_versions
      WHERE business_id=c.business_id AND outlet_id=c.outlet_id AND product_id=(p->>'product_id')::uuid
        AND supplier_id=(p->>'supplier_id')::uuid;
    IF v<>(p->>'expected_version')::integer OR v>=999999999 THEN
      PERFORM bar_local.raise_business('VERSION_CONFLICT','Forecast policy changed. Review the current version.'); END IF;
    SELECT unit_id INTO unit_identity FROM bar_local.stock_observation_units WHERE business_id=c.business_id
      AND product_id=(p->>'product_id')::uuid ORDER BY revision DESC LIMIT 1;
    IF unit_identity IS NULL THEN PERFORM bar_local.raise_business('VALIDATION_FAILED','The product unit is unverified.'); END IF;
    INSERT INTO bar_local.stock_forecast_policy_versions(business_id,outlet_id,product_id,supplier_id,unit_id,version,spec,operation_id,actor_staff_id)
      VALUES(c.business_id,c.outlet_id,(p->>'product_id')::uuid,(p->>'supplier_id')::uuid,unit_identity,v+1,p,(e->>'operation_id')::uuid,c.staff_id);
    result:=jsonb_build_object('product_id',p->>'product_id','supplier_id',p->>'supplier_id','version',v+1);
    PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,'stock.forecast_policy.set',
      (e->>'operation_id')::uuid,NULL,result||jsonb_build_object('spec',p));
    receipt:=bar_local.finish_committed((e->>'operation_id')::uuid,seq.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type','stock.forecast_policy.set','payload',result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',receipt,'result',result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
    err:=bar_local.record_refusal((e->>'operation_id')::uuid,code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;
CREATE TABLE bar_local.stock_forecast_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  supplier_id uuid NOT NULL REFERENCES bar_local.suppliers(id),
  review_start date NOT NULL,
  review_end date NOT NULL CHECK (review_end >= review_start),
  version integer NOT NULL CHECK (version > 0),
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines)='array' AND jsonb_array_length(lines) BETWEEN 1 AND 100),
  last_operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (business_id,outlet_id,supplier_id,review_start,review_end)
);
-- Private server-produced previews. Clients receive only the preview identity
-- and display data. The service must recompute before staging a preview.
CREATE TABLE bar_local.stock_forecast_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  authority_id uuid NOT NULL,
  authority_epoch bigint NOT NULL,
  actor_staff_id uuid NOT NULL,
  device_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  review_start date NOT NULL,
  review_end date NOT NULL CHECK (review_end >= review_start),
  expected_draft_version integer NOT NULL CHECK (expected_draft_version >= 0),
  source_watermark bigint NOT NULL CHECK (source_watermark >= 0),
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines)='array' AND jsonb_array_length(lines) BETWEEN 1 AND 100),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- A bounded, exact snapshot of the inputs used to decide usable stock and
-- remaining inbound. Expired and held lots are excluded once, by union.
CREATE FUNCTION bar_local.stock_forecast_facts(b uuid,o uuid,p uuid,s uuid,day date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE product bar_local.products%ROWTYPE; supplier bar_local.suppliers%ROWTYPE;
  pref bar_local.supplier_items%ROWTYPE; unit_row bar_local.stock_observation_units%ROWTYPE;
  policy bar_local.stock_forecast_policy_versions%ROWTYPE;
  balance numeric; lot_total numeric; usable numeric; lots jsonb; inbound jsonb; n integer;
BEGIN
  SELECT * INTO product FROM bar_local.products WHERE business_id=b AND id=p AND active AND track_stock;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO supplier FROM bar_local.suppliers WHERE business_id=b AND id=s AND active;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO pref FROM bar_local.supplier_items WHERE business_id=b AND outlet_id=o AND product_id=p AND supplier_id=s;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO unit_row FROM bar_local.stock_observation_units
    WHERE business_id=b AND product_id=p ORDER BY revision DESC LIMIT 1;
  IF NOT FOUND OR unit_row.unit_name IS DISTINCT FROM product.unit THEN RETURN NULL; END IF;
  SELECT * INTO policy FROM bar_local.stock_forecast_policy_versions
    WHERE business_id=b AND outlet_id=o AND product_id=p AND supplier_id=s ORDER BY version DESC LIMIT 1;
  IF NOT FOUND OR policy.unit_id IS DISTINCT FROM unit_row.unit_id OR policy.spec->>'enabled' IS DISTINCT FROM 'true'
    THEN RETURN NULL; END IF;
  SELECT quantity INTO balance FROM bar_local.stock_balances WHERE business_id=b AND outlet_id=o AND product_id=p;
  balance:=coalesce(balance,0);
  SELECT count(*),coalesce(sum(remaining_quantity),0),
    coalesce(sum(remaining_quantity) FILTER (WHERE sale_eligible AND (expires_on IS NULL OR expires_on>=day)),0),
    coalesce(jsonb_agg(jsonb_build_object('id',id,'version',version,'quantity',remaining_quantity::text,
      'eligible',sale_eligible,'expires_on',expires_on) ORDER BY id),'[]')
    INTO n,lot_total,usable,lots FROM (SELECT id,version,remaining_quantity,sale_eligible,expires_on
      FROM bar_local.stock_lots WHERE business_id=b AND outlet_id=o AND product_id=p
      AND remaining_quantity>0 ORDER BY id LIMIT 2049) bounded_lots;
  IF n>2048 OR balance<>lot_total THEN RETURN NULL; END IF;
  SELECT count(*),coalesce(jsonb_agg(jsonb_build_object('id',l.id,'order_id',po.id,'version',po.version,
    'status',po.status,'expected_on',po.expected_on,'ordered',l.quantity_ordered::text,
    'received',l.quantity_received::text) ORDER BY l.id),'[]')
    INTO n,inbound FROM (SELECT l.id,l.quantity_ordered,l.quantity_received,po.id AS order_id,po.version,po.status,po.expected_on
      FROM bar_local.purchase_order_lines l JOIN bar_local.purchase_orders po ON po.id=l.purchase_order_id
      WHERE po.business_id=b AND po.outlet_id=o AND l.product_id=p AND po.status IN ('ordered','partially_received')
      ORDER BY l.id LIMIT 201) l JOIN LATERAL (SELECT l.order_id AS id,l.version,l.status,l.expected_on) po ON true;
  IF n>200 THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('product_id',p,'product_version',product.version,'unit',product.unit,
    'unit_id',unit_row.unit_id,'unit_revision',unit_row.revision,'supplier_id',s,'supplier_version',supplier.version,
    'supplier_item_version',pref.version,'unit_cost',pref.last_unit_cost::text,'business_date',day,
    'policy_version',policy.version,'policy',policy.spec,
    'balance',balance::text,'usable',usable::text,'lots',lots,'inbound',inbound);
END;
$$;

CREATE FUNCTION bar_local.stock_forecast_business_day(b uuid,o uuid)
RETURNS date LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
  SELECT ((clock_timestamp() AT TIME ZONE time_zone)-make_interval(mins=>boundary_minute))::date
  FROM bar_local.trading_calendar_versions
  WHERE business_id=b AND outlet_id=o AND effective_from<=
    ((clock_timestamp() AT TIME ZONE time_zone)-make_interval(mins=>boundary_minute))::date
  ORDER BY effective_from DESC,version DESC LIMIT 1
$$;

-- One product and at most 90 completed dates per request. The service verifies
-- raw observations against independently authenticated till-tail attestations.
CREATE FUNCTION bar_local.query_stock_forecast_evidence(t text,dev uuid,aid uuid,ep bigint,f jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; o uuid; p uuid; s uuid; day date; n integer;
  facts jsonb; history jsonb; calendar jsonb; watermark bigint; a bar_local.authority%ROWTYPE;
  boundary_count integer; lot_bytes bigint; event_count integer; first_cursor bigint; last_cursor bigint;
BEGIN
  c:=bar_local.query_session(t,dev,aid,ep);
  PERFORM bar_local.assert_capability(c.capabilities,'inventory.view');
  PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
  IF jsonb_typeof(f) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(f) k
    WHERE k NOT IN ('outlet_id','product_id','supplier_id')) THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Invalid forecast filters.'); END IF;
  o:=bar_local.query_outlet(c,f); p:=(f->>'product_id')::uuid; s:=(f->>'supplier_id')::uuid;
  SELECT * INTO STRICT a FROM bar_local.authority WHERE singleton AND business_id=c.business_id;
  day:=bar_local.stock_forecast_business_day(c.business_id,o);
  IF day IS NULL THEN RETURN jsonb_build_object('status','unknown','reason','calendar-unconfigured'); END IF;
  facts:=bar_local.stock_forecast_facts(c.business_id,o,p,s,day);
  IF facts IS NULL THEN RETURN jsonb_build_object('status','unknown','reason','facts-unverified'); END IF;
  n:=(facts->'policy'->>'lookback_days')::integer;
  IF n IS NULL OR n NOT BETWEEN 1 AND 90 THEN RETURN jsonb_build_object('status','unknown','reason','policy-unverified'); END IF;
  -- Bound the combined evidence before aggregating the individual day reads.
  SELECT count(*),coalesce(sum(octet_length(lots::text)),0),min(event_cursor),max(event_cursor)
    INTO boundary_count,lot_bytes,first_cursor,last_cursor FROM (
      SELECT lots,event_cursor FROM bar_local.stock_observation_boundaries
      WHERE business_id=c.business_id AND outlet_id=o AND product_id=p
        AND business_date>=day-n AND business_date<day ORDER BY business_date,id LIMIT 257
    ) bounded;
  IF boundary_count>256 OR lot_bytes>4194304 THEN
    RETURN jsonb_build_object('status','unknown','reason','evidence-limit'); END IF;
  SELECT count(*) INTO event_count FROM (
    SELECT 1 FROM bar_local.stock_observation_events WHERE business_id=c.business_id AND outlet_id=o AND product_id=p
      AND sequence>first_cursor AND sequence<=last_cursor ORDER BY sequence LIMIT 8193
  ) bounded;
  IF event_count>8192 THEN RETURN jsonb_build_object('status','unknown','reason','evidence-limit'); END IF;
  SELECT commit_sequence INTO STRICT watermark FROM bar_local.authority_counter WHERE singleton;
  SELECT jsonb_agg(jsonb_build_object('date',d,'raw',bar_local.read_stock_observation_raw(c.business_id,o,p,d),
    'attestation',(SELECT to_jsonb(x) FROM bar_local.stock_observation_attestations x
      WHERE x.business_id=c.business_id AND x.outlet_id=o AND x.product_id=p AND x.business_date=d)) ORDER BY d)
    INTO history FROM (SELECT day-i AS d FROM generate_series(1,n) i) q;
  RETURN jsonb_build_object('status','unqualified-evidence','authority_id',a.authority_id,'authority_epoch',a.authority_epoch,
    'business_id',c.business_id,'outlet_id',o,'actor_staff_id',c.staff_id,'device_id',c.device_id,
    'business_date',day,'watermark',watermark,'facts',facts,'history',history);
END;
$$;

-- Called only by the trusted service after recomputing the reviewed plan.
-- The public command below never accepts quantities or a client-supplied plan.
CREATE FUNCTION bar_local.stage_stock_forecast_review(t text,dev uuid,aid uuid,ep bigint,o uuid,s uuid,
  start_day date,end_day date,expected integer,source_mark bigint,plan jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; a bar_local.authority%ROWTYPE; line jsonb; facts jsonb; id uuid; seen uuid[]:='{}'; p uuid; current_mark bigint;
BEGIN
  c:=bar_local.query_session(t,dev,aid,ep);
  PERFORM bar_local.assert_capability(c.capabilities,'inventory.manage');
  PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
  IF o IS DISTINCT FROM c.outlet_id OR start_day IS NULL OR end_day IS NULL OR
    start_day IS DISTINCT FROM bar_local.stock_forecast_business_day(c.business_id,o) OR
    end_day<start_day OR end_day-start_day>60 OR expected IS NULL OR expected<0
    OR jsonb_typeof(plan) IS DISTINCT FROM 'array' OR jsonb_array_length(plan) NOT BETWEEN 1 AND 100 THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Invalid forecast review.'); END IF;
  SELECT * INTO STRICT a FROM bar_local.authority WHERE singleton AND business_id=c.business_id;
  SELECT commit_sequence INTO STRICT current_mark FROM bar_local.authority_counter WHERE singleton FOR SHARE;
  IF source_mark IS DISTINCT FROM current_mark THEN
    PERFORM bar_local.raise_business('RECOMMENDATION_STALE','The forecast changed. Review it again.'); END IF;
  FOR line IN SELECT value FROM jsonb_array_elements(plan) LOOP
    p:=(line->>'product_id')::uuid;
    IF p IS NULL OR p=ANY(seen) OR coalesce(line->>'ordered_micros','') !~ '^[1-9][0-9]{0,17}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Invalid forecast line.'); END IF;
    seen:=array_append(seen,p);
    facts:=bar_local.stock_forecast_facts(c.business_id,o,p,s,start_day);
    IF facts IS NULL OR facts IS DISTINCT FROM line->'facts' THEN
      PERFORM bar_local.raise_business('RECOMMENDATION_STALE','Stock or supplier changed. Refresh the forecast.'); END IF;
  END LOOP;
  INSERT INTO bar_local.stock_forecast_reviews(business_id,outlet_id,authority_id,authority_epoch,actor_staff_id,device_id,
    supplier_id,review_start,review_end,expected_draft_version,source_watermark,lines,expires_at)
    VALUES(c.business_id,o,a.authority_id,a.authority_epoch,c.staff_id,c.device_id,s,start_day,end_day,expected,source_mark,plan,
      clock_timestamp()+interval '15 minutes') RETURNING stock_forecast_reviews.id INTO id;
  RETURN id;
END;
$$;

-- The committed database watermark cannot reveal disconnected till work.
-- No live signed till-tail fencing protocol has been qualified. Until one can
-- hold every registered till's fence through this transaction's commit,
-- saving must fail closed even when all stored historical attestations match.
CREATE FUNCTION bar_local.assert_stock_forecast_live_till_fence(review_id uuid,device_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  PERFORM bar_local.raise_business('TILL_CATCHUP_REQUIRED',
    'A current verified till fence is required. The forecast draft was not saved.');
END;
$$;

-- Review-only operation. It cannot create an ordered PO, consume approval or
-- change stock. Replays use the original operation receipt.
CREATE FUNCTION bar_local.cmd_stock_forecast_draft_save(t text,dev uuid,e jsonb,h text,a_hash text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; cl record; seq record; r bar_local.stock_forecast_reviews%ROWTYPE;
  draft bar_local.stock_forecast_drafts%ROWTYPE; line jsonb; facts jsonb; result jsonb; receipt jsonb;
  code text; message text; err jsonb; p uuid;
BEGIN
  IF e->>'command' IS DISTINCT FROM 'stock.forecast_draft.save' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Invalid forecast draft command.'); END IF;
  c:=bar_local.current_session(t,dev,(e->>'authority_id')::uuid,(e->>'authority_epoch')::bigint,
    (e->>'business_id')::uuid,(e->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'inventory.manage');
  PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
  SELECT * INTO cl FROM bar_local.claim_operation(c,e,h);
  IF cl.replayed THEN
    IF cl.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',cl.receipt,'result',cl.result); END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',cl.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  BEGIN
    SELECT * INTO r FROM bar_local.stock_forecast_reviews WHERE id=(e->'payload'->>'review_id')::uuid
      AND business_id=c.business_id AND outlet_id=c.outlet_id AND actor_staff_id=c.staff_id AND device_id=c.device_id
      AND authority_id=(e->>'authority_id')::uuid AND authority_epoch=(e->>'authority_epoch')::bigint;
    IF NOT FOUND OR r.expires_at<=clock_timestamp() THEN
      PERFORM bar_local.raise_business('RECOMMENDATION_STALE','Review the forecast again before saving.'); END IF;
    IF r.review_start IS DISTINCT FROM bar_local.stock_forecast_business_day(c.business_id,c.outlet_id) THEN
      PERFORM bar_local.raise_business('RECOMMENDATION_STALE','The business day changed. Review the forecast again.'); END IF;
    IF seq.commit_sequence IS DISTINCT FROM r.source_watermark+1 THEN
      PERFORM bar_local.raise_business('RECOMMENDATION_STALE','The forecast changed. Review it again.'); END IF;
    -- Serialize creation even when no draft row exists yet.
    PERFORM pg_advisory_xact_lock(hashtextextended(c.business_id::text||':'||c.outlet_id::text||':'||
      r.supplier_id::text||':'||r.review_start::text||':'||r.review_end::text,3500035));
    SELECT * INTO draft FROM bar_local.stock_forecast_drafts WHERE business_id=c.business_id AND outlet_id=c.outlet_id
      AND supplier_id=r.supplier_id AND review_start=r.review_start AND review_end=r.review_end FOR UPDATE;
    IF coalesce(draft.version,0)<>r.expected_draft_version THEN
      PERFORM bar_local.raise_business('VERSION_CONFLICT','A draft already changed. Review the current draft.'); END IF;
    FOR line IN SELECT value FROM jsonb_array_elements(r.lines) ORDER BY value->>'product_id' LOOP
      p:=(line->>'product_id')::uuid;
      PERFORM 1 FROM bar_local.products WHERE business_id=c.business_id AND id=p FOR SHARE;
      PERFORM pg_advisory_xact_lock(hashtextextended(c.business_id::text||':'||c.outlet_id::text||':'||p::text,3500296));
      facts:=bar_local.stock_forecast_facts(c.business_id,c.outlet_id,p,r.supplier_id,r.review_start);
      IF facts IS NULL OR facts IS DISTINCT FROM line->'facts' THEN
        PERFORM bar_local.raise_business('RECOMMENDATION_STALE','Stock or supplier changed. Review the forecast again.'); END IF;
    END LOOP;
    PERFORM bar_local.assert_stock_forecast_live_till_fence(r.id,c.device_id);
    INSERT INTO bar_local.stock_forecast_drafts(business_id,outlet_id,supplier_id,review_start,review_end,version,lines,last_operation_id)
      VALUES(c.business_id,c.outlet_id,r.supplier_id,r.review_start,r.review_end,1,r.lines,(e->>'operation_id')::uuid)
      ON CONFLICT (business_id,outlet_id,supplier_id,review_start,review_end) DO UPDATE
      SET version=bar_local.stock_forecast_drafts.version+1,lines=excluded.lines,
        last_operation_id=excluded.last_operation_id,updated_at=clock_timestamp() RETURNING * INTO draft;
    result:=jsonb_build_object('draft_id',draft.id,'version',draft.version,'status','draft','supplier_id',r.supplier_id);
    PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,'stock.forecast_draft.save',
      (e->>'operation_id')::uuid,NULL,result);
    receipt:=bar_local.finish_committed((e->>'operation_id')::uuid,seq.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type','stock.forecast_draft.save','payload',result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',receipt,'result',result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
    err:=bar_local.record_refusal((e->>'operation_id')::uuid,code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;
-- The migration owner must explicitly qualify and provision all privileges.
ALTER TABLE bar_local.stock_forecast_policy_versions OWNER TO bar_local_migrator;
ALTER TABLE bar_local.stock_forecast_drafts OWNER TO bar_local_migrator;
ALTER TABLE bar_local.stock_forecast_reviews OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.stock_forecast_policy_versions,bar_local.stock_forecast_drafts,bar_local.stock_forecast_reviews FROM PUBLIC,bar_local_runtime;
DO $$ DECLARE f record; BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='bar_local' AND p.proname IN ('stock_forecast_policy_valid','stock_forecast_policy_guard',
      'cmd_stock_forecast_policy_set','stock_forecast_facts','stock_forecast_business_day','query_stock_forecast_evidence',
      'stage_stock_forecast_review','assert_stock_forecast_live_till_fence','cmd_stock_forecast_draft_save') LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO bar_local_migrator',f.signature);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,bar_local_runtime',f.signature);
  END LOOP;
END $$;
