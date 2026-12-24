-- UNINSTALLED CANDIDATE. Requires next35-stock-observations/candidate.sql and 0296.
-- These helpers are private. A future command must claim and finish the matching
-- operation in the same transaction, and enforce trading state on every sale path.
CREATE TABLE bar_local.outlet_trading_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL, outlet_id uuid NOT NULL,
  authority_id uuid NOT NULL, authority_epoch bigint NOT NULL CHECK (authority_epoch > 0),
  business_date date NOT NULL, calendar_revision integer NOT NULL,
  interval_number integer NOT NULL CHECK (interval_number BETWEEN 1 AND 64),
  kind text NOT NULL CHECK (kind IN ('open','close')),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  actor_staff_id uuid NOT NULL, device_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (business_id,outlet_id,business_date,interval_number,kind),
  FOREIGN KEY (business_id,outlet_id,calendar_revision)
    REFERENCES bar_local.trading_calendar_versions(business_id,outlet_id,version)
);
CREATE TRIGGER outlet_trading_observations_immutable BEFORE UPDATE OR DELETE
  ON bar_local.outlet_trading_observations FOR EACH ROW
  EXECUTE FUNCTION bar_local.stock_observation_immutable();

-- Called only inside a future authoritative trading.open / trading.close
-- command, after claim_operation and before finish_committed. No caller-provided
-- timestamp, stock, proof or interval number is accepted. The claimed operation
-- supplies the exact scope and payload. Existing till shifts are independent.
CREATE FUNCTION bar_local.record_outlet_trading_observation(
  token_hash text, device uuid, authority uuid, epoch bigint, operation uuid,
  day date, calendar_v integer, transition text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; op bar_local.operations%ROWTYPE;
  prev bar_local.outlet_trading_observations%ROWTYPE; result uuid; n integer;
  product uuid; product_count integer;
BEGIN
  IF token_hash IS NULL OR device IS NULL OR authority IS NULL OR epoch IS NULL OR operation IS NULL THEN
    RAISE EXCEPTION 'Trading authority is required'; END IF;
  c:=bar_local.query_session(token_hash,device,authority,epoch);
  PERFORM bar_local.assert_capability(c.capabilities,'pos.manage');
  IF c.role NOT IN ('owner','manager') THEN
    RAISE EXCEPTION 'Only an owner or manager may record outlet trading transitions';
  END IF;
  IF transition IS NULL OR transition NOT IN ('open','close') OR day IS NULL OR calendar_v IS NULL THEN
    RAISE EXCEPTION 'Invalid trading transition'; END IF;
  SELECT * INTO STRICT op FROM bar_local.operations WHERE operation_id=operation FOR UPDATE;
  IF op.authority_id<>authority OR op.authority_epoch<>epoch OR op.business_id<>c.business_id
    OR op.outlet_id<>c.outlet_id OR op.device_id<>c.device_id OR op.actor_staff_id<>c.staff_id
    OR op.command<>('trading.'||transition)
    OR op.payload IS DISTINCT FROM jsonb_build_object('business_date',day,'calendar_revision',calendar_v) THEN
    RAISE EXCEPTION 'Trading operation scope or payload mismatch'; END IF;
  IF op.status NOT IN ('executing','committed') THEN RAISE EXCEPTION 'Trading operation was refused'; END IF;
  SELECT id INTO result FROM bar_local.outlet_trading_observations WHERE operation_id=operation;
  IF FOUND THEN RETURN result; END IF;
  IF op.status<>'executing' THEN RAISE EXCEPTION 'Trading operation is not executing'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(c.business_id::text||':'||c.outlet_id::text, 3500297));
  SELECT * INTO prev FROM bar_local.outlet_trading_observations
    WHERE business_id=c.business_id AND outlet_id=c.outlet_id
    ORDER BY recorded_at DESC,id DESC LIMIT 1;
  IF FOUND AND (prev.authority_id<>authority OR prev.authority_epoch<>epoch) THEN
    RAISE EXCEPTION 'Trading authority changed; reconcile the prior interval first'; END IF;
  IF transition='open' THEN
    IF prev.id IS NOT NULL AND (prev.kind<>'close' OR prev.business_date>day) THEN
      RAISE EXCEPTION 'An outlet trading interval is already open or the date regressed'; END IF;
    IF prev.id IS NOT NULL AND prev.business_date=day THEN
      IF prev.calendar_revision<>calendar_v THEN RAISE EXCEPTION 'Calendar changed during trading day'; END IF;
      n:=prev.interval_number+1;
    ELSE n:=1; END IF;
  ELSE
    IF prev.id IS NULL OR prev.kind<>'open' OR prev.business_date<>day OR prev.calendar_revision<>calendar_v THEN
      RAISE EXCEPTION 'No matching open trading interval'; END IF;
    n:=prev.interval_number;
  END IF;
  IF n>64 THEN RAISE EXCEPTION 'Trading interval limit exceeded'; END IF;
  SELECT count(*) INTO product_count FROM bar_local.products WHERE business_id=c.business_id AND track_stock;
  IF product_count>2048 THEN RAISE EXCEPTION 'Too many products for a bounded trading capture'; END IF;
  INSERT INTO bar_local.outlet_trading_observations
    (business_id,outlet_id,authority_id,authority_epoch,business_date,calendar_revision,interval_number,
     kind,operation_id,actor_staff_id,device_id)
  VALUES(c.business_id,c.outlet_id,authority,epoch,day,calendar_v,n,transition,operation,c.staff_id,c.device_id)
  RETURNING id INTO result;
  -- Product order is deterministic. The existing capture function checks the
  -- current business date and reconciles balances and lots under its stock lock.
  FOR product IN SELECT id FROM bar_local.products WHERE business_id=c.business_id AND track_stock ORDER BY id LOOP
    PERFORM bar_local.capture_stock_observation_boundary(c.business_id,c.outlet_id,product,day,calendar_v,n,transition,
      result::text||':'||product::text);
  END LOOP;
  RETURN result;
END;
$$;

-- Internal raw reader for a future trusted collector. No attestation is created.
-- Every boundary must correspond exactly to an authoritative outlet transition.
CREATE FUNCTION bar_local.read_stock_observation_raw(b uuid,o uuid,p uuid,d date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE a bar_local.authority%ROWTYPE; first_b bar_local.stock_observation_boundaries%ROWTYPE;
  last_b bar_local.stock_observation_boundaries%ROWTYPE; r record; bounds jsonb:='[]'; events jsonb;
  n integer:=0; expected integer; unit_identity uuid; event_count integer; previous_at timestamptz;
  unknown_result jsonb:=jsonb_build_object('status','unknown','reason','incomplete-authority-intervals');
BEGIN
  SELECT * INTO a FROM bar_local.authority WHERE singleton AND business_id=b AND commissioned_at IS NOT NULL;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM bar_local.outlets WHERE business_id=b AND id=o)
    OR NOT EXISTS(SELECT 1 FROM bar_local.products WHERE business_id=b AND id=p AND track_stock) THEN RETURN unknown_result; END IF;
  FOR r IN SELECT t.id AS transition_id,t.kind AS transition_kind,t.interval_number AS transition_number,
      t.calendar_revision AS transition_calendar,t.recorded_at AS transition_at,t.authority_id AS transition_authority,
      t.authority_epoch AS transition_epoch, op.status AS operation_status, s.*
      FROM bar_local.outlet_trading_observations t
      LEFT JOIN bar_local.operations op ON op.operation_id=t.operation_id
        AND op.authority_id=t.authority_id AND op.authority_epoch=t.authority_epoch
        AND op.business_id=t.business_id AND op.outlet_id=t.outlet_id
        AND op.actor_staff_id=t.actor_staff_id AND op.device_id=t.device_id
        AND op.command='trading.'||t.kind
        AND op.payload=jsonb_build_object('business_date',t.business_date,'calendar_revision',t.calendar_revision)
      LEFT JOIN bar_local.stock_observation_boundaries s ON s.business_id=b AND s.outlet_id=o AND s.product_id=p
        AND s.business_date=d AND s.source_reference=t.id::text||':'||p::text
    WHERE t.business_id=b AND t.outlet_id=o AND t.business_date=d ORDER BY t.recorded_at,t.id
  LOOP
    n:=n+1; expected:=(n+1)/2;
    IF n>128 OR r.id IS NULL OR r.operation_status IS DISTINCT FROM 'committed'
      OR r.transition_kind<>(CASE WHEN n%2=1 THEN 'open' ELSE 'close' END)
      OR r.transition_number<>expected OR r.kind<>r.transition_kind OR r.interval_number<>expected
      OR r.authority_id<>a.authority_id OR r.authority_epoch<>a.authority_epoch
      OR r.transition_authority<>a.authority_id OR r.transition_epoch<>a.authority_epoch
      OR r.calendar_revision<>r.transition_calendar OR (n>1 AND r.recorded_at<=previous_at) THEN RETURN unknown_result; END IF;
    IF n=1 THEN
      SELECT * INTO first_b FROM bar_local.stock_observation_boundaries WHERE id=r.id;
    ELSIF r.unit_revision<>first_b.unit_revision OR r.calendar_revision<>first_b.calendar_revision THEN RETURN unknown_result;
    END IF;
    previous_at:=r.recorded_at;
    SELECT * INTO last_b FROM bar_local.stock_observation_boundaries WHERE id=r.id;
    bounds:=bounds||jsonb_build_array(to_jsonb(last_b)||jsonb_build_object(
      'balance',last_b.balance::text,'event_cursor',last_b.event_cursor::text,'transaction_id',last_b.transaction_id::text));
  END LOOP;
  IF n<2 OR n%2<>0 THEN RETURN unknown_result; END IF;
  IF (SELECT count(*) FROM bar_local.stock_observation_boundaries WHERE business_id=b AND outlet_id=o
      AND product_id=p AND business_date=d)<>n THEN RETURN unknown_result; END IF;
  SELECT unit_id INTO unit_identity FROM bar_local.stock_observation_units
    WHERE business_id=b AND product_id=p AND revision=first_b.unit_revision;
  IF unit_identity IS NULL THEN RETURN unknown_result; END IF;
  SELECT count(*) INTO event_count FROM bar_local.stock_observation_events WHERE business_id=b AND outlet_id=o AND product_id=p
    AND sequence>first_b.event_cursor AND sequence<=last_b.event_cursor;
  IF event_count>4096 OR EXISTS(SELECT 1 FROM bar_local.stock_observation_events WHERE business_id=b AND outlet_id=o AND product_id=p
    AND kind='movement' AND business_date=d AND movement_reason IN ('sale.depletion','sale.recipe.depletion','sale.return.restock')
    AND (sequence<=first_b.event_cursor OR sequence>last_b.event_cursor)) THEN RETURN unknown_result; END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(e)||jsonb_build_object('sequence',e.sequence::text,
    'transaction_id',e.transaction_id::text,'movement_delta',e.movement_delta::text) ORDER BY e.sequence),'[]') INTO events
  FROM bar_local.stock_observation_events e WHERE e.business_id=b AND e.outlet_id=o AND e.product_id=p
    AND e.sequence>first_b.event_cursor AND e.sequence<=last_b.event_cursor;
  RETURN jsonb_build_object('status','raw-unverified','scope',jsonb_build_object(
    'authority_id',a.authority_id,'authority_epoch',a.authority_epoch,'business_id',b,'outlet_id',o,'product_id',p,
    'business_date',d,'calendar_revision',first_b.calendar_revision,'unit_revision',first_b.unit_revision,'unit_id',unit_identity),
    'boundaries',bounds,'events',events);
END;
$$;
ALTER TABLE bar_local.outlet_trading_observations OWNER TO bar_local_migrator;
REVOKE ALL ON TABLE bar_local.outlet_trading_observations FROM PUBLIC,bar_local_runtime;
ALTER FUNCTION bar_local.record_outlet_trading_observation(text,uuid,uuid,bigint,uuid,date,integer,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.read_stock_observation_raw(uuid,uuid,uuid,date) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.record_outlet_trading_observation(text,uuid,uuid,bigint,uuid,date,integer,text),
  bar_local.read_stock_observation_raw(uuid,uuid,uuid,date) FROM PUBLIC,bar_local_runtime;
