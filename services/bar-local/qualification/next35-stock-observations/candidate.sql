-- Candidate only. Install after 0296 in an isolated database for qualification.
-- The trusted service must independently verify real opening/closing and till
-- attestations before using the private capture functions. No runtime grants.
CREATE TABLE bar_local.stock_observation_units (
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  -- Keep the historical identity even when an unused catalogue item is deleted.
  -- A foreign key to products would turn every new item into an undeletable one.
  product_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  unit_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  unit_name text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (business_id,product_id,revision)
);
-- This records the current unit only. It does not establish historical units.
INSERT INTO bar_local.stock_observation_units(business_id,product_id,revision,unit_name)
SELECT business_id,id,1,unit FROM bar_local.products;

CREATE TABLE bar_local.stock_observation_events (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  business_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  product_id uuid NOT NULL,
  unit_revision integer NOT NULL,
  transaction_id bigint NOT NULL DEFAULT txid_current(),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  kind text NOT NULL CHECK (kind IN ('lot','balance','movement')),
  source_row_id uuid,
  before_state jsonb,
  after_state jsonb,
  movement_reason text,
  movement_delta numeric(18,6),
  business_date date,
  FOREIGN KEY (business_id,product_id,unit_revision)
    REFERENCES bar_local.stock_observation_units(business_id,product_id,revision)
);
CREATE INDEX stock_observation_events_scope_idx ON bar_local.stock_observation_events
  (business_id,outlet_id,product_id,sequence);

CREATE TABLE bar_local.stock_observation_boundaries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  product_id uuid NOT NULL,
  authority_id uuid NOT NULL,
  authority_epoch bigint NOT NULL CHECK (authority_epoch>0),
  unit_revision integer NOT NULL,
  calendar_revision integer NOT NULL,
  business_date date NOT NULL,
  interval_number integer NOT NULL CHECK (interval_number BETWEEN 1 AND 64),
  kind text NOT NULL CHECK (kind IN ('open','close')),
  source_reference text NOT NULL UNIQUE CHECK (length(source_reference) BETWEEN 1 AND 160),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  transaction_id bigint NOT NULL DEFAULT txid_current(),
  event_cursor bigint NOT NULL,
  balance numeric(18,6) NOT NULL CHECK (balance>=0),
  lots jsonb NOT NULL CHECK (jsonb_typeof(lots)='object'),
  UNIQUE (business_id,outlet_id,product_id,business_date,interval_number,kind),
  FOREIGN KEY (business_id,product_id,unit_revision)
    REFERENCES bar_local.stock_observation_units(business_id,product_id,revision),
  FOREIGN KEY (business_id,outlet_id,calendar_revision)
    REFERENCES bar_local.trading_calendar_versions(business_id,outlet_id,version)
);

-- Only an independently verified service attestation may be inserted here.
-- The future service must verify actual interval evidence and each signed till
-- journal tail against terminal operations; this table cannot prove those facts.
CREATE TABLE bar_local.stock_observation_attestations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  product_id uuid NOT NULL,
  authority_id uuid NOT NULL,
  authority_epoch bigint NOT NULL,
  business_date date NOT NULL,
  boundary_ids uuid[] NOT NULL CHECK (cardinality(boundary_ids) BETWEEN 2 AND 128),
  till_proofs jsonb NOT NULL CHECK (jsonb_typeof(till_proofs)='array'),
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (business_id,outlet_id,product_id,business_date)
);

CREATE FUNCTION bar_local.stock_observation_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'Stock observation evidence is immutable'; END;
$$;
CREATE TRIGGER stock_observation_units_immutable BEFORE UPDATE OR DELETE ON bar_local.stock_observation_units
  FOR EACH ROW EXECUTE FUNCTION bar_local.stock_observation_immutable();
CREATE TRIGGER stock_observation_events_immutable BEFORE UPDATE OR DELETE ON bar_local.stock_observation_events
  FOR EACH ROW EXECUTE FUNCTION bar_local.stock_observation_immutable();
CREATE TRIGGER stock_observation_boundaries_immutable BEFORE UPDATE OR DELETE ON bar_local.stock_observation_boundaries
  FOR EACH ROW EXECUTE FUNCTION bar_local.stock_observation_immutable();
CREATE TRIGGER stock_observation_attestations_immutable BEFORE UPDATE OR DELETE ON bar_local.stock_observation_attestations
  FOR EACH ROW EXECUTE FUNCTION bar_local.stock_observation_immutable();

CREATE FUNCTION bar_local.stock_observation_unit_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE v integer;
BEGIN
  IF TG_OP='UPDATE' AND NEW.unit IS NOT DISTINCT FROM OLD.unit THEN RETURN NEW; END IF;
  SELECT coalesce(max(revision),0)+1 INTO v FROM bar_local.stock_observation_units
    WHERE business_id=NEW.business_id AND product_id=NEW.id;
  INSERT INTO bar_local.stock_observation_units(business_id,product_id,revision,unit_name)
    VALUES(NEW.business_id,NEW.id,v,NEW.unit);
  RETURN NEW;
END;
$$;

-- Private evidence reader. It reconciles captured row transitions against the
-- immutable opening/closing snapshots and movement totals. It returns raw
-- evidence for the projection adapter, never a fabricated availability rate.
CREATE FUNCTION bar_local.read_stock_observation_day(b uuid,o uuid,p uuid,d date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE a bar_local.authority%ROWTYPE; att bar_local.stock_observation_attestations%ROWTYPE;
  first_row bar_local.stock_observation_boundaries%ROWTYPE; last_row bar_local.stock_observation_boundaries%ROWTYPE;
  r bar_local.stock_observation_boundaries%ROWTYPE; ev record; g record; proof jsonb;
  ids uuid[]:='{}'; spans jsonb:='[]'; events jsonb:='[]'; state jsonb; bal numeric; prev timestamptz;
  n integer:=0; expect_kind text:='open'; opened timestamptz; event_count integer; device_count integer;
  unknown_result jsonb;
BEGIN
  unknown_result:=jsonb_build_object('status','unknown','reason','incomplete-observation');
  SELECT * INTO a FROM bar_local.authority WHERE singleton AND business_id=b;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM bar_local.outlets WHERE id=o AND business_id=b)
    OR NOT EXISTS(SELECT 1 FROM bar_local.products WHERE id=p AND business_id=b) THEN RETURN unknown_result; END IF;
  SELECT * INTO att FROM bar_local.stock_observation_attestations
    WHERE business_id=b AND outlet_id=o AND product_id=p AND business_date=d;
  IF NOT FOUND OR att.authority_id<>a.authority_id OR att.authority_epoch<>a.authority_epoch THEN RETURN unknown_result; END IF;
  FOR r IN SELECT * FROM bar_local.stock_observation_boundaries
    WHERE business_id=b AND outlet_id=o AND product_id=p AND business_date=d ORDER BY recorded_at,id
  LOOP
    n:=n+1;
    IF n>128 OR r.kind<>expect_kind OR r.interval_number<>(n+1)/2 OR
      r.authority_id<>a.authority_id OR r.authority_epoch<>a.authority_epoch OR
      (n>1 AND (r.unit_revision<>first_row.unit_revision OR r.calendar_revision<>first_row.calendar_revision OR r.recorded_at<=prev))
      THEN RETURN unknown_result; END IF;
    IF n=1 THEN first_row:=r; END IF;
    ids:=array_append(ids,r.id); prev:=r.recorded_at; last_row:=r;
    IF r.kind='open' THEN opened:=r.recorded_at; expect_kind:='close';
    ELSE
      spans:=spans||jsonb_build_array(jsonb_build_object('start',opened,'end',r.recorded_at));
      expect_kind:='open';
    END IF;
  END LOOP;
  IF n<2 OR expect_kind<>'open' OR ids IS DISTINCT FROM att.boundary_ids OR att.verified_at<last_row.recorded_at
    THEN RETURN unknown_result; END IF;
  -- The service must independently verify signatures and exact terminal
  -- operation reconciliation before inserting the attestation. The database
  -- checks the exact registered device set and binding to this closing boundary.
  SELECT count(*)::integer INTO device_count FROM bar_local.devices
    WHERE business_id=b AND outlet_id=o AND paired_at<=last_row.recorded_at;
  IF device_count<1 OR device_count>1000 OR jsonb_array_length(att.till_proofs)<>device_count THEN RETURN unknown_result; END IF;
  IF EXISTS(SELECT 1 FROM bar_local.devices dev WHERE dev.business_id=b AND dev.outlet_id=o
      AND dev.paired_at<=last_row.recorded_at AND
      (SELECT count(*) FROM jsonb_array_elements(att.till_proofs) x
       WHERE x->>'device_id'=dev.id::text AND x->>'closing_id'=last_row.id::text
        AND x->>'journal_key_fingerprint'=dev.journal_public_key_fingerprint
        AND x->>'last_sequence' ~ '^(0|[1-9][0-9]{0,15})$'
        AND x->>'reconciled_sequence'=x->>'last_sequence'
        AND x->>'proof_sha256' ~ '^[0-9a-f]{64}$')<>1) THEN RETURN unknown_result; END IF;
  SELECT count(*)::integer INTO event_count FROM bar_local.stock_observation_events
    WHERE business_id=b AND outlet_id=o AND product_id=p AND sequence>first_row.event_cursor
      AND sequence<=last_row.event_cursor;
  IF event_count>4096 OR EXISTS(SELECT 1 FROM bar_local.stock_observation_events
    WHERE business_id=b AND outlet_id=o AND product_id=p AND kind='movement' AND business_date=d
      AND movement_reason IN ('sale.depletion','sale.recipe.depletion','sale.return.restock')
      AND (sequence<=first_row.event_cursor OR sequence>last_row.event_cursor)) THEN RETURN unknown_result; END IF;
  IF EXISTS(SELECT 1 FROM bar_local.stock_observation_events
    WHERE business_id=b AND outlet_id=o AND product_id=p AND sequence>first_row.event_cursor
      AND sequence<=last_row.event_cursor AND
      (unit_revision<>first_row.unit_revision OR recorded_at<first_row.recorded_at OR recorded_at>last_row.recorded_at
       OR transaction_id IN (SELECT transaction_id FROM bar_local.stock_observation_boundaries WHERE id=ANY(ids))))
    THEN RETURN unknown_result; END IF;
  -- Every quantity-changing transaction must reconcile its lot and balance
  -- deltas to its movement. Policy-only changes may have zero quantity delta.
  FOR g IN SELECT transaction_id,
      coalesce(sum(CASE WHEN kind='lot' THEN coalesce((after_state->>'quantity')::numeric,0)-coalesce((before_state->>'quantity')::numeric,0) ELSE 0 END),0) AS lot_delta,
      coalesce(sum(CASE WHEN kind='balance' THEN coalesce((after_state #>> '{}')::numeric,0)-coalesce((before_state #>> '{}')::numeric,0) ELSE 0 END),0) AS balance_delta,
      coalesce(sum(movement_delta),0) AS movement_delta,
      count(*) FILTER (WHERE kind='movement') AS movement_count
    FROM bar_local.stock_observation_events WHERE business_id=b AND outlet_id=o AND product_id=p
      AND sequence>first_row.event_cursor AND sequence<=last_row.event_cursor GROUP BY transaction_id
  LOOP
    IF g.lot_delta<>g.movement_delta OR g.balance_delta<>g.movement_delta OR g.movement_count>1
      THEN RETURN unknown_result; END IF;
  END LOOP;
  state:=first_row.lots; bal:=first_row.balance;
  FOR ev IN SELECT * FROM bar_local.stock_observation_events WHERE business_id=b AND outlet_id=o AND product_id=p
    AND sequence>first_row.event_cursor AND sequence<=last_row.event_cursor ORDER BY sequence
  LOOP
    IF ev.kind='lot' THEN
      IF state->(ev.source_row_id::text) IS DISTINCT FROM ev.before_state THEN RETURN unknown_result; END IF;
      IF ev.after_state IS NULL THEN state:=state-(ev.source_row_id::text);
      ELSE state:=jsonb_set(state,ARRAY[ev.source_row_id::text],ev.after_state,true); END IF;
    ELSIF ev.kind='balance' THEN
      IF bal IS DISTINCT FROM (ev.before_state #>> '{}')::numeric OR ev.after_state IS NULL THEN RETURN unknown_result; END IF;
      bal:=(ev.after_state #>> '{}')::numeric;
    ELSIF ev.kind='movement' AND (ev.business_date<>d OR ev.recorded_at<first_row.recorded_at OR ev.recorded_at>=last_row.recorded_at) THEN
      RETURN unknown_result;
    END IF;
    events:=events||jsonb_build_array(to_jsonb(ev)||jsonb_build_object(
      'sequence',ev.sequence::text,'transaction_id',ev.transaction_id::text,'movement_delta',ev.movement_delta::text));
  END LOOP;
  IF state IS DISTINCT FROM last_row.lots OR bal IS DISTINCT FROM last_row.balance THEN RETURN unknown_result; END IF;
  RETURN jsonb_build_object('status','evidence','scope',jsonb_build_object('authority_id',a.authority_id,
    'authority_epoch',a.authority_epoch,'business_id',b,'outlet_id',o,'product_id',p,'business_date',d,
    'unit_revision',first_row.unit_revision,'unit_id',(SELECT unit_id FROM bar_local.stock_observation_units
      WHERE business_id=b AND product_id=p AND revision=first_row.unit_revision),
    'calendar_revision',first_row.calendar_revision),
    'intervals',spans,'opening',to_jsonb(first_row)||jsonb_build_object('balance',first_row.balance::text,
      'event_cursor',first_row.event_cursor::text,'transaction_id',first_row.transaction_id::text),
    'closing',to_jsonb(last_row)||jsonb_build_object('balance',last_row.balance::text,
      'event_cursor',last_row.event_cursor::text,'transaction_id',last_row.transaction_id::text),'events',events,
    'attestation_id',att.id,'evidence_sha256',att.evidence_sha256);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RETURN unknown_result;
END;
$$;

-- A bounded, scope-checked read. This candidate is deliberately not registered
-- in query_dispatch. Only the service may expose it after the adapter and
-- attestation producer have passed independent qualification.
CREATE FUNCTION bar_local.query_stock_observation_candidates(
  token_hash text,device uuid,authority_id uuid,authority_epoch bigint,filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; o uuid; d date; lim integer; cursor_id uuid; watermark bigint; snapshot_id text;
  next_calendar bar_local.trading_calendar_versions%ROWTYPE; offsets integer[]; end_at timestamptz;
  items jsonb; more boolean; next_id uuid;
BEGIN
  c:=bar_local.query_session(token_hash,device,authority_id,authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities,'inventory.view');
  PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
  o:=bar_local.query_outlet(c,filters);
  IF coalesce(filters->>'business_date','') !~ '^\d{4}-\d{2}-\d{2}$' THEN RAISE EXCEPTION 'Invalid business date'; END IF;
  d:=(filters->>'business_date')::date;
  IF d>=bar_local.current_business_date() OR d<bar_local.current_business_date()-366 THEN
    RAISE EXCEPTION 'Only completed dates within the last 366 days may be read'; END IF;
  SELECT * INTO next_calendar FROM bar_local.trading_calendar_versions
    WHERE business_id=c.business_id AND outlet_id=o AND effective_from<=d+1
    ORDER BY effective_from DESC,version DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'The outlet business-day boundary is unverified'; END IF;
  offsets:=bar_local.trading_calendar_offsets(d+1,next_calendar.time_zone);
  IF cardinality(offsets) IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'The outlet business-day boundary is ambiguous'; END IF;
  end_at:=bar_local.trading_calendar_resolve((d+1)::timestamp+make_interval(mins=>next_calendar.boundary_minute),
    next_calendar.time_zone,offsets);
  IF end_at IS NULL OR clock_timestamp()<end_at THEN RAISE EXCEPTION 'The outlet business day has not completed'; END IF;
  lim:=bar_local.query_limit(filters,8,8);
  cursor_id:=nullif(filters->>'cursor','')::uuid;
  SELECT commit_sequence INTO STRICT watermark FROM bar_local.authority_counter WHERE singleton;
  -- Conservative snapshot identity also covers boundary and attestation writes
  -- that do not allocate an ordinary business operation sequence.
  snapshot_id:=pg_current_snapshot()::text;
  IF cursor_id IS NOT NULL AND (nullif(filters->>'watermark','')::bigint IS DISTINCT FROM watermark
    OR filters->>'snapshot_id' IS DISTINCT FROM snapshot_id) THEN
    RAISE EXCEPTION 'Observation page watermark changed'; END IF;
  WITH page AS (SELECT id FROM bar_local.products WHERE business_id=c.business_id AND track_stock
    AND (cursor_id IS NULL OR id>cursor_id) ORDER BY id LIMIT lim+1),
    selected AS (SELECT id FROM page ORDER BY id LIMIT lim)
  SELECT coalesce(jsonb_agg(jsonb_build_object('product_id',id,'result',
    bar_local.read_stock_observation_day(c.business_id,o,id,d)) ORDER BY id),'[]'::jsonb),
    (SELECT count(*)>lim FROM page), (SELECT id FROM selected ORDER BY id DESC LIMIT 1)
    INTO items,more,next_id FROM selected;
  RETURN jsonb_build_object('business_id',c.business_id,'outlet_id',o,'business_date',d,
    'watermark',watermark,'snapshot_id',snapshot_id,'rows',items,'has_more',more,
    'next_cursor',CASE WHEN more THEN next_id ELSE NULL END);
END;
$$;

CREATE TRIGGER stock_observation_unit_change AFTER INSERT OR UPDATE OF unit ON bar_local.products
  FOR EACH ROW EXECUTE FUNCTION bar_local.stock_observation_unit_change();

-- All stock writes and boundary captures take the same transaction lock.
-- Product row share locks serialize base-unit changes with stock capture.
CREATE FUNCTION bar_local.stock_observation_lock(b uuid,o uuid,p uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  PERFORM 1 FROM bar_local.products WHERE business_id=b AND id=p FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown stock product scope'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(b::text||':'||o::text||':'||p::text, 3500296));
END;
$$;
CREATE FUNCTION bar_local.stock_observation_lock_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    PERFORM bar_local.stock_observation_lock(OLD.business_id,OLD.outlet_id,OLD.product_id);
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' AND (NEW.business_id,NEW.outlet_id,NEW.product_id)
      IS DISTINCT FROM (OLD.business_id,OLD.outlet_id,OLD.product_id) THEN
    RAISE EXCEPTION 'Stock observation scope cannot be moved';
  END IF;
  PERFORM bar_local.stock_observation_lock(NEW.business_id,NEW.outlet_id,NEW.product_id);
  RETURN NEW;
END;
$$;
CREATE FUNCTION bar_local.stock_observation_lot_state(l bar_local.stock_lots) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN (l).id IS NULL OR (l).remaining_quantity=0 THEN NULL ELSE jsonb_build_object(
    'id',(l).id,'quantity',(l).remaining_quantity::text,'sale_eligible',(l).sale_eligible,
    'source_kind',(l).source_kind,'expires_on',(l).expires_on,'conversion_version',(l).conversion_version) END
$$;
CREATE FUNCTION bar_local.stock_observation_capture() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE b uuid; o uuid; p uuid; rev integer; before_value jsonb; after_value jsonb;
BEGIN
  IF TG_OP='DELETE' THEN b:=OLD.business_id; o:=OLD.outlet_id; p:=OLD.product_id;
  ELSE b:=NEW.business_id; o:=NEW.outlet_id; p:=NEW.product_id; END IF;
  SELECT max(revision) INTO STRICT rev FROM bar_local.stock_observation_units
    WHERE business_id=b AND product_id=p;
  IF TG_TABLE_NAME='stock_lots' THEN
    IF TG_OP<>'INSERT' THEN before_value:=bar_local.stock_observation_lot_state(OLD); END IF;
    IF TG_OP<>'DELETE' THEN after_value:=bar_local.stock_observation_lot_state(NEW); END IF;
    IF before_value IS DISTINCT FROM after_value THEN
      INSERT INTO bar_local.stock_observation_events
        (business_id,outlet_id,product_id,unit_revision,kind,source_row_id,before_state,after_state)
      VALUES(b,o,p,rev,'lot',CASE WHEN TG_OP='DELETE' THEN OLD.id ELSE NEW.id END,before_value,after_value);
    END IF;
  ELSIF TG_TABLE_NAME='stock_balances' THEN
    -- The existing stock contract treats a missing balance as zero. A first
    -- receipt may create the row inside its transaction.
    before_value:=to_jsonb(CASE WHEN TG_OP='INSERT' THEN '0.000000' ELSE OLD.quantity::text END);
    after_value:=to_jsonb(CASE WHEN TG_OP='DELETE' THEN '0.000000' ELSE NEW.quantity::text END);
    IF before_value IS DISTINCT FROM after_value THEN
      INSERT INTO bar_local.stock_observation_events
        (business_id,outlet_id,product_id,unit_revision,kind,before_state,after_state)
      VALUES(b,o,p,rev,'balance',before_value,after_value);
    END IF;
  ELSE
    IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Stock movements are immutable after observation starts'; END IF;
    INSERT INTO bar_local.stock_observation_events
      (business_id,outlet_id,product_id,unit_revision,kind,source_row_id,movement_reason,movement_delta,business_date)
    VALUES(b,o,p,rev,'movement',NEW.id,NEW.reason,NEW.delta,NEW.business_date);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER stock_observation_lot_lock BEFORE INSERT OR UPDATE OR DELETE ON bar_local.stock_lots
  FOR EACH ROW EXECUTE FUNCTION bar_local.stock_observation_lock_trigger();
CREATE TRIGGER stock_observation_balance_lock BEFORE INSERT OR UPDATE OR DELETE ON bar_local.stock_balances
  FOR EACH ROW EXECUTE FUNCTION bar_local.stock_observation_lock_trigger();
CREATE TRIGGER stock_observation_movement_lock BEFORE INSERT OR UPDATE OR DELETE ON bar_local.stock_movements
  FOR EACH ROW EXECUTE FUNCTION bar_local.stock_observation_lock_trigger();
CREATE TRIGGER stock_observation_lot_capture AFTER INSERT OR UPDATE OR DELETE ON bar_local.stock_lots
  FOR EACH ROW EXECUTE FUNCTION bar_local.stock_observation_capture();
CREATE TRIGGER stock_observation_balance_capture AFTER INSERT OR UPDATE OR DELETE ON bar_local.stock_balances
  FOR EACH ROW EXECUTE FUNCTION bar_local.stock_observation_capture();
-- The lot ledger's AFTER INSERT trigger must run before this movement marker.
CREATE TRIGGER zz_stock_observation_movement_capture AFTER INSERT OR UPDATE OR DELETE ON bar_local.stock_movements
  FOR EACH ROW EXECUTE FUNCTION bar_local.stock_observation_capture();

CREATE FUNCTION bar_local.capture_stock_observation_boundary(
  b uuid,o uuid,p uuid,d date,calendar_v integer,n integer,k text,reference text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE a bar_local.authority%ROWTYPE; rev integer; bal numeric(18,6); lot_sum numeric;
  lot_map jsonb; cnt integer; cursor_value bigint; result uuid; zone text; boundary integer; observed timestamptz;
BEGIN
  PERFORM bar_local.stock_observation_lock(b,o,p);
  SELECT * INTO STRICT a FROM bar_local.authority WHERE singleton AND business_id=b;
  IF NOT EXISTS(SELECT 1 FROM bar_local.outlets WHERE id=o AND business_id=b AND active) THEN
    RAISE EXCEPTION 'Invalid outlet scope';
  END IF;
  SELECT time_zone,boundary_minute INTO STRICT zone,boundary FROM bar_local.trading_calendar_versions
    WHERE business_id=b AND outlet_id=o AND version=calendar_v AND effective_from<=d;
  IF calendar_v IS DISTINCT FROM (SELECT version FROM bar_local.trading_calendar_versions
    WHERE business_id=b AND outlet_id=o AND effective_from<=d ORDER BY effective_from DESC,version DESC LIMIT 1)
  THEN RAISE EXCEPTION 'Calendar revision is not effective'; END IF;
  observed:=clock_timestamp();
  IF ((observed AT TIME ZONE zone)-make_interval(mins=>boundary))::date<>d THEN
    RAISE EXCEPTION 'Boundary must be captured during its business date';
  END IF;
  SELECT max(revision) INTO STRICT rev FROM bar_local.stock_observation_units
    WHERE business_id=b AND product_id=p;
  SELECT coalesce((SELECT quantity FROM bar_local.stock_balances
    WHERE business_id=b AND outlet_id=o AND product_id=p),0) INTO bal;
  SELECT count(*)::integer,coalesce(sum(remaining_quantity),0),
    coalesce(jsonb_object_agg(id::text,bar_local.stock_observation_lot_state(l)),'{}'::jsonb)
    INTO cnt,lot_sum,lot_map FROM bar_local.stock_lots l
    WHERE business_id=b AND outlet_id=o AND product_id=p AND remaining_quantity>0;
  IF cnt>2048 OR bal<0 OR bal<>lot_sum THEN RAISE EXCEPTION 'Stock opening or closing is not reconciled'; END IF;
  SELECT coalesce(max(sequence),0) INTO cursor_value FROM bar_local.stock_observation_events
    WHERE business_id=b AND outlet_id=o AND product_id=p;
  INSERT INTO bar_local.stock_observation_boundaries
    (business_id,outlet_id,product_id,authority_id,authority_epoch,unit_revision,calendar_revision,
     business_date,interval_number,kind,source_reference,recorded_at,event_cursor,balance,lots)
  VALUES(b,o,p,a.authority_id,a.authority_epoch,rev,calendar_v,d,n,k,reference,observed,cursor_value,bal,lot_map)
  RETURNING id INTO result;
  RETURN result;
END;
$$;

-- Explicitly deny direct application access. Provision only reviewed paths
-- after integration. All objects belong to the migrator.
ALTER TABLE bar_local.stock_observation_units OWNER TO bar_local_migrator;
ALTER TABLE bar_local.stock_observation_events OWNER TO bar_local_migrator;
ALTER TABLE bar_local.stock_observation_boundaries OWNER TO bar_local_migrator;
ALTER TABLE bar_local.stock_observation_attestations OWNER TO bar_local_migrator;
REVOKE ALL ON TABLE bar_local.stock_observation_units,bar_local.stock_observation_events,
  bar_local.stock_observation_boundaries,bar_local.stock_observation_attestations FROM PUBLIC,bar_local_runtime;
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='bar_local' AND p.proname IN (
      'stock_observation_immutable','stock_observation_unit_change','stock_observation_lock',
      'stock_observation_lock_trigger','stock_observation_lot_state','stock_observation_capture',
      'capture_stock_observation_boundary','read_stock_observation_day','query_stock_observation_candidates')
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO bar_local_migrator',f.signature);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,bar_local_runtime',f.signature);
  END LOOP;
END;
$$;
