-- CANDIDATE ONLY. Do not install until the integration and disposable DB gates pass.
-- A service date starts at boundary_minute in the configured local zone.
-- Intervals are half-open wall-minute offsets from that boundary, 0..1440.
-- Monday is weekly[0]. Exceptions replace the entire schedule for one date.
CREATE TABLE bar_local.trading_calendar_versions (
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  version integer NOT NULL CHECK (version > 0),
  effective_from date NOT NULL,
  time_zone text NOT NULL,
  boundary_minute integer NOT NULL CHECK (boundary_minute BETWEEN 0 AND 1439),
  weekly jsonb NOT NULL,
  exceptions jsonb NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  actor_id uuid NOT NULL REFERENCES bar_local.staff(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (business_id,outlet_id,version)
);
CREATE INDEX trading_calendar_effective_idx ON bar_local.trading_calendar_versions
  (business_id,outlet_id,effective_from DESC,version DESC);
ALTER TABLE bar_local.trading_calendar_versions OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.trading_calendar_versions FROM PUBLIC,bar_local_runtime;

-- Validate shape before casting. Empty interval lists explicitly mean closed.
CREATE FUNCTION bar_local.trading_calendar_intervals_valid(p jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE x jsonb; a integer; b integer; previous_end integer:=0;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  IF jsonb_array_length(p)>4 THEN RETURN false; END IF;
  FOR x IN SELECT value FROM jsonb_array_elements(p) LOOP
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
    IF EXISTS(SELECT 1 FROM jsonb_object_keys(x) k WHERE k NOT IN ('start','end'))
      OR jsonb_typeof(x->'start') IS DISTINCT FROM 'number'
      OR jsonb_typeof(x->'end') IS DISTINCT FROM 'number'
      OR coalesce(x->>'start','') !~ '^(0|[1-9][0-9]{0,3})$'
      OR coalesce(x->>'end','') !~ '^(0|[1-9][0-9]{0,3})$' THEN RETURN false; END IF;
    a:=(x->>'start')::integer; b:=(x->>'end')::integer;
    IF a<previous_end OR a>=b OR b>1440 THEN RETURN false; END IF;
    previous_end:=b;
  END LOOP;
  RETURN true;
END;
$$;

CREATE FUNCTION bar_local.trading_calendar_spec_valid(p jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,bar_local AS $$
DECLARE x jsonb; day_value jsonb; d date; seen date[]:='{}'; first_day date;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
  IF octet_length(p::text)>16384 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) k
    WHERE k NOT IN ('expected_version','effective_from','time_zone','boundary_minute','weekly','exceptions','reason'))
    OR jsonb_typeof(p->'expected_version') IS DISTINCT FROM 'number'
    OR coalesce(p->>'expected_version','') !~ '^(0|[1-9][0-9]{0,8})$'
    OR jsonb_typeof(p->'boundary_minute') IS DISTINCT FROM 'number'
    OR coalesce(p->>'boundary_minute','') !~ '^(0|[1-9][0-9]{0,3})$'
    OR jsonb_typeof(p->'effective_from') IS DISTINCT FROM 'string'
    OR coalesce(p->>'effective_from','') !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$'
    OR jsonb_typeof(p->'time_zone') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p->'reason') IS DISTINCT FROM 'string'
    OR length(btrim(coalesce(p->>'reason',''))) NOT BETWEEN 1 AND 500
    OR jsonb_typeof(p->'weekly') IS DISTINCT FROM 'array'
    OR jsonb_typeof(p->'exceptions') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  IF (p->>'boundary_minute')::integer>1439 OR jsonb_array_length(p->'weekly')<>7
    OR jsonb_array_length(p->'exceptions')>64 THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=p->>'time_zone'
    AND (name='UTC' OR name ~ '^[A-Za-z_]+/[A-Za-z0-9_+/-]+$') AND name NOT LIKE 'posix/%' AND name NOT LIKE 'right/%')
    THEN RETURN false; END IF;
  first_day:=(p->>'effective_from')::date;
  IF to_char(first_day,'YYYY-MM-DD')<>p->>'effective_from' THEN RETURN false; END IF;
  FOR day_value IN SELECT value FROM jsonb_array_elements(p->'weekly') LOOP
    IF NOT bar_local.trading_calendar_intervals_valid(day_value) THEN RETURN false; END IF;
  END LOOP;
  FOR x IN SELECT value FROM jsonb_array_elements(p->'exceptions') LOOP
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
    IF EXISTS(SELECT 1 FROM jsonb_object_keys(x) k WHERE k NOT IN ('date','intervals'))
      OR jsonb_typeof(x->'date') IS DISTINCT FROM 'string'
      OR coalesce(x->>'date','') !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$'
      OR NOT bar_local.trading_calendar_intervals_valid(x->'intervals') THEN RETURN false; END IF;
    d:=(x->>'date')::date;
    IF to_char(d,'YYYY-MM-DD')<>x->>'date' OR d<first_day OR d>first_day+730 OR d=ANY(seen) THEN RETURN false; END IF;
    seen:=array_append(seen,d);
  END LOOP;
  RETURN true;
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR numeric_value_out_of_range THEN RETURN false;
END;
$$;

CREATE FUNCTION bar_local.cmd_trading_calendar_set(t text,d uuid,e jsonb,h text,a text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; cl record; seq record; p jsonb:=e->'payload';
  previous bar_local.trading_calendar_versions%ROWTYPE; v integer; effective date; z text;
  result jsonb; receipt jsonb; err jsonb; code text; message text;
BEGIN
  c:=bar_local.current_session(t,d,(e->>'authority_id')::uuid,(e->>'authority_epoch')::bigint,
    (e->>'business_id')::uuid,(e->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'settings.manage');
  IF c.role<>'owner' THEN PERFORM bar_local.raise_business('ENTITLEMENT_DENIED','Only the owner can change the trading calendar.'); END IF;
  PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
  SELECT * INTO cl FROM bar_local.claim_operation(c,e,h);
  IF cl.replayed THEN
    IF cl.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',cl.receipt,'result',cl.result); END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',cl.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  BEGIN
    IF NOT bar_local.trading_calendar_spec_valid(p) THEN PERFORM bar_local.raise_business('VALIDATION_FAILED','Review the calendar zone, date and intervals.'); END IF;
    effective:=(p->>'effective_from')::date; z:=p->>'time_zone';
    -- Serialize changes for this exact outlet, including its first version.
    PERFORM 1 FROM bar_local.outlets WHERE id=c.outlet_id AND business_id=c.business_id AND active FOR UPDATE;
    IF NOT FOUND THEN PERFORM bar_local.raise_business('VALIDATION_FAILED','The outlet is unavailable.'); END IF;
    SELECT * INTO previous FROM bar_local.trading_calendar_versions WHERE business_id=c.business_id
      AND outlet_id=c.outlet_id ORDER BY version DESC LIMIT 1;
    v:=coalesce(previous.version,0);
    IF (p->>'expected_version')::integer<>v OR v>=999999999 THEN
      PERFORM bar_local.raise_business('VERSION_CONFLICT','Calendar changed. Refresh and review.'); END IF;
    -- A two-day UTC margin also covers an older active zone when a future
    -- revision is being superseded with a different zone or boundary.
    IF effective<=(clock_timestamp() AT TIME ZONE 'UTC')::date+2 OR
      effective<=(clock_timestamp() AT TIME ZONE z)::date OR
      (previous.version IS NOT NULL AND (effective<previous.effective_from OR
       effective<=(clock_timestamp() AT TIME ZONE previous.time_zone)::date)) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose a future date on or after the last scheduled revision.'); END IF;
    INSERT INTO bar_local.trading_calendar_versions(business_id,outlet_id,version,effective_from,time_zone,
      boundary_minute,weekly,exceptions,reason,operation_id,actor_id)
    VALUES(c.business_id,c.outlet_id,v+1,effective,z,(p->>'boundary_minute')::integer,p->'weekly',p->'exceptions',
      btrim(p->>'reason'),(e->>'operation_id')::uuid,c.staff_id);
    result:=jsonb_build_object('business_id',c.business_id,'outlet_id',c.outlet_id,'version',v+1,'effective_from',effective);
    PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,'settings.trading_calendar.set',
      (e->>'operation_id')::uuid,CASE WHEN previous.version IS NULL THEN NULL ELSE to_jsonb(previous) END,
      result||jsonb_build_object('spec',p));
    receipt:=bar_local.finish_committed((e->>'operation_id')::uuid,seq.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type','settings.trading_calendar.set','payload',result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',receipt,'result',result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
    err:=bar_local.record_refusal((e->>'operation_id')::uuid,code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;

-- Resolve all possible UTC offsets exactly for this bounded three-wall-date
-- window. Second granularity handles historical second offsets and rejects
-- gaps and folds. Run only for explicit single-day review, never checkout.
CREATE FUNCTION bar_local.trading_calendar_offsets(d date,z text)
RETURNS integer[] LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT array_agg(DISTINCT extract(epoch FROM ((u AT TIME ZONE z)-(u AT TIME ZONE 'UTC')))::integer)
  FROM generate_series((d::timestamp AT TIME ZONE 'UTC')-interval '16 hours',
    ((d+2)::timestamp AT TIME ZONE 'UTC')+interval '16 hours',interval '1 second') u;
$$;
CREATE FUNCTION bar_local.trading_calendar_resolve(w timestamp,z text,offsets integer[])
RETURNS timestamptz LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN count(*)=1 THEN min(candidate) ELSE NULL END FROM (
    SELECT (w AT TIME ZONE 'UTC')-make_interval(secs=>n) AS candidate FROM unnest(offsets) n
  ) q WHERE candidate AT TIME ZONE z = w;
$$;

CREATE FUNCTION bar_local.query_trading_calendar_day(t text,device uuid,aid uuid,epoch bigint,f jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; outlet uuid; d date; v bar_local.trading_calendar_versions%ROWTYPE;
  nv bar_local.trading_calendar_versions%ROWTYPE; intervals jsonb; entry jsonb; output jsonb:='[]';
  offsets integer[]; next_offsets integer[]; start_at timestamptz; end_at timestamptz;
  a timestamptz; b timestamptz; wall timestamp; watermark bigint; unavailable jsonb:='[]';
BEGIN
  c:=bar_local.query_session(t,device,aid,epoch);
  IF NOT ('inventory.view'=ANY(coalesce(c.capabilities,ARRAY[]::text[])) OR
    'settings.manage'=ANY(coalesce(c.capabilities,ARRAY[]::text[]))) THEN
    PERFORM bar_local.assert_capability(c.capabilities,'inventory.view'); END IF;
  IF jsonb_typeof(f) IS DISTINCT FROM 'object' THEN PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose a business date.'); END IF;
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(f) k WHERE k NOT IN ('outlet_id','business_date'))
    OR jsonb_typeof(f->'business_date') IS DISTINCT FROM 'string'
    OR coalesce(f->>'business_date','') !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose a valid business date.'); END IF;
  BEGIN d:=(f->>'business_date')::date;
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose a valid business date.'); END;
  outlet:=bar_local.query_outlet(c,f);
  PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
  SELECT * INTO v FROM bar_local.trading_calendar_versions WHERE business_id=c.business_id AND outlet_id=outlet
    AND effective_from<=d ORDER BY effective_from DESC,version DESC LIMIT 1;
  SELECT * INTO nv FROM bar_local.trading_calendar_versions WHERE business_id=c.business_id AND outlet_id=outlet
    AND effective_from<=d+1 ORDER BY effective_from DESC,version DESC LIMIT 1;
  IF v.version IS NULL THEN unavailable:=jsonb_build_array('calendar_not_configured');
  ELSE
    offsets:=bar_local.trading_calendar_offsets(d,v.time_zone);
    IF nv.time_zone=v.time_zone THEN next_offsets:=offsets;
    ELSE next_offsets:=bar_local.trading_calendar_offsets(d,nv.time_zone); END IF;
    -- Conservatively refuse the entire transition window. This also rejects
    -- an interval spanning a gap/fold even when both endpoints are unique.
    IF cardinality(offsets) IS DISTINCT FROM 1 OR cardinality(next_offsets) IS DISTINCT FROM 1 THEN
      unavailable:=jsonb_build_array('timezone_transition_window_unverified');
    ELSE
    start_at:=bar_local.trading_calendar_resolve(d::timestamp+make_interval(mins=>v.boundary_minute),v.time_zone,offsets);
    end_at:=bar_local.trading_calendar_resolve((d+1)::timestamp+make_interval(mins=>nv.boundary_minute),nv.time_zone,next_offsets);
    IF start_at IS NULL OR end_at IS NULL OR start_at>=end_at THEN unavailable:=jsonb_build_array('ambiguous_or_nonexistent_boundary');
    ELSE
      SELECT x->'intervals' INTO intervals FROM jsonb_array_elements(v.exceptions) x WHERE x->>'date'=to_char(d,'YYYY-MM-DD');
      IF NOT FOUND THEN intervals:=v.weekly->(extract(isodow FROM d)::integer-1); END IF;
      FOR entry IN SELECT value FROM jsonb_array_elements(intervals) LOOP
        wall:=d::timestamp+make_interval(mins=>v.boundary_minute);
        a:=bar_local.trading_calendar_resolve(wall+make_interval(mins=>(entry->>'start')::integer),v.time_zone,offsets);
        b:=bar_local.trading_calendar_resolve(wall+make_interval(mins=>(entry->>'end')::integer),v.time_zone,offsets);
        IF a IS NULL OR b IS NULL OR a<start_at OR b>end_at OR a>=b THEN
          unavailable:=jsonb_build_array('ambiguous_or_nonexistent_interval'); output:='[]'; EXIT; END IF;
        output:=output||jsonb_build_array(jsonb_build_object('start',a,'end',b));
      END LOOP;
    END IF;
    END IF;
  END IF;
  SELECT commit_sequence INTO watermark FROM bar_local.authority_counter WHERE singleton;
  RETURN jsonb_build_object('data',jsonb_build_object('business_date',d,'calendar_version',v.version,
    'time_zone',v.time_zone,'boundary_minute',v.boundary_minute,'start',start_at,'end',end_at,
    'scheduled_intervals',output,'basis','planned_schedule_only'),
    'scope',jsonb_build_object('business_id',c.business_id,'outlet_id',outlet,'actor_staff_id',c.staff_id,
      'device_id',c.device_id,'role',c.role),'snapshot_watermark',coalesce(watermark,0),
    'complete',jsonb_array_length(unavailable)=0,'unavailable',unavailable,
    'pagination',jsonb_build_object('has_more',false,'next_cursor',NULL),
    'as_of',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;

CREATE FUNCTION bar_local.query_trading_calendar_settings(t text,device uuid,aid uuid,epoch bigint,f jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; outlet uuid; latest bar_local.trading_calendar_versions%ROWTYPE;
  watermark bigint;
BEGIN
  c:=bar_local.query_session(t,device,aid,epoch);
  PERFORM bar_local.assert_capability(c.capabilities,'settings.manage');
  IF c.role<>'owner' THEN PERFORM bar_local.raise_business('ENTITLEMENT_DENIED','Only the owner can review calendar settings.'); END IF;
  PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
  IF jsonb_typeof(f) IS DISTINCT FROM 'object' THEN PERFORM bar_local.raise_business('VALIDATION_FAILED','Invalid calendar filters.'); END IF;
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(f) k WHERE k<>'outlet_id') THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Invalid calendar filters.'); END IF;
  outlet:=bar_local.query_outlet(c,f);
  SELECT * INTO latest FROM bar_local.trading_calendar_versions
    WHERE business_id=c.business_id AND outlet_id=outlet ORDER BY version DESC LIMIT 1;
  SELECT commit_sequence INTO watermark FROM bar_local.authority_counter WHERE singleton;
  RETURN jsonb_build_object('data',jsonb_build_object('version',coalesce(latest.version,0),
    'latest',CASE WHEN latest.version IS NULL THEN NULL ELSE to_jsonb(latest) END),
    'scope',jsonb_build_object('business_id',c.business_id,'outlet_id',outlet,'actor_staff_id',c.staff_id,
      'device_id',c.device_id,'role',c.role),'snapshot_watermark',coalesce(watermark,0),
    'complete',true,'unavailable','[]'::jsonb,'pagination',jsonb_build_object('has_more',false,'next_cursor',NULL),
    'as_of',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_trading_calendar;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_trading_calendar(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(t text,d uuid,aid uuid,epoch bigint,q text,f jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF q='stock.trading_calendar_day' THEN RETURN bar_local.query_trading_calendar_day(t,d,aid,epoch,f); END IF;
  IF q='settings.trading_calendar' THEN RETURN bar_local.query_trading_calendar_settings(t,d,aid,epoch,f); END IF;
  RETURN bar_local.query_dispatch_before_trading_calendar(t,d,aid,epoch,q,f);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_trading_calendar_set(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.trading_calendar_intervals_valid(jsonb) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.trading_calendar_spec_valid(jsonb) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.trading_calendar_offsets(date,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.trading_calendar_resolve(timestamp,text,integer[]) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.query_trading_calendar_day(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.query_trading_calendar_settings(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_trading_calendar_set(text,uuid,jsonb,text,text),
  bar_local.trading_calendar_intervals_valid(jsonb),bar_local.trading_calendar_spec_valid(jsonb),
  bar_local.trading_calendar_offsets(date,text),bar_local.trading_calendar_resolve(timestamp,text,integer[]),
  bar_local.query_trading_calendar_day(text,uuid,uuid,bigint,jsonb),
  bar_local.query_trading_calendar_settings(text,uuid,uuid,bigint,jsonb),
  bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_trading_calendar_set(text,uuid,jsonb,text,text),
  bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES ('cmd_trading_calendar_set') ON CONFLICT DO NOTHING;
