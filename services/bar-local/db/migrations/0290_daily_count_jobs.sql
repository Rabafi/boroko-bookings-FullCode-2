-- One immutable daily selection per outlet. Count evidence and adjustments
-- retain their existing independent authorization and approval contracts.
CREATE TABLE bar_local.daily_count_plans (
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  business_date date NOT NULL, source_revision bigint NOT NULL,
  time_zone text NOT NULL, item_limit integer NOT NULL CHECK (item_limit BETWEEN 1 AND 10),
  coverage_complete boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (business_id, outlet_id, business_date)
);
CREATE TABLE bar_local.daily_count_jobs (
  business_id uuid NOT NULL, outlet_id uuid NOT NULL, business_date date NOT NULL,
  product_id uuid NOT NULL REFERENCES bar_local.products(id),
  position integer NOT NULL CHECK (position BETWEEN 1 AND 10),
  reason text NOT NULL CHECK (reason IN ('current-value','repeated-variance','frequent-usage','rotation')),
  count_id uuid REFERENCES bar_local.stock_count_evidence(id),
  PRIMARY KEY (business_id, outlet_id, business_date, product_id),
  UNIQUE (business_id, outlet_id, business_date, position),
  FOREIGN KEY (business_id, outlet_id, business_date) REFERENCES bar_local.daily_count_plans
);
REVOKE ALL ON bar_local.daily_count_plans, bar_local.daily_count_jobs FROM PUBLIC, bar_local_runtime;
INSERT INTO bar_local.settings(key,value,version) VALUES ('daily_count_limit','10'::jsonb,1) ON CONFLICT DO NOTHING;
ALTER FUNCTION bar_local.validate_setting_value(text,jsonb) RENAME TO validate_setting_value_before_daily_count;
REVOKE ALL ON FUNCTION bar_local.validate_setting_value_before_daily_count(text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.validate_setting_value(k text,v jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF k='daily_count_limit' THEN
    IF jsonb_typeof(v) IS DISTINCT FROM 'number' OR (v #>> '{}') !~ '^([1-9]|10)$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Daily count limit must be an integer from 1 to 10.');
    END IF;
    RETURN;
  END IF;
  PERFORM bar_local.validate_setting_value_before_daily_count(k,v);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.validate_setting_value(text,jsonb) FROM PUBLIC,bar_local_runtime;

-- The observation links to the matching daily job in the same transaction.
-- A stale pending observation can be replaced by a new physical count.
CREATE FUNCTION bar_local.link_daily_count_observation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE z text; d date;
BEGIN
  IF NEW.lot_id IS NOT NULL THEN RETURN NEW; END IF;
  SELECT NULLIF(value #>> '{}','') INTO z FROM bar_local.settings WHERE key='timezone';
  IF z IS NULL THEN RETURN NEW; END IF;
  BEGIN d:=(NEW.created_at AT TIME ZONE z)::date;
  EXCEPTION WHEN invalid_parameter_value THEN RETURN NEW; END;
  UPDATE bar_local.daily_count_jobs j SET count_id=NEW.id
   FROM bar_local.daily_count_plans p
   WHERE j.business_id=NEW.business_id AND j.outlet_id=NEW.outlet_id AND j.product_id=NEW.product_id
     AND j.business_date=d AND p.business_id=j.business_id AND p.outlet_id=j.outlet_id AND p.business_date=j.business_date
     AND p.time_zone=z
     AND NEW.created_at>=p.created_at
     AND (j.count_id IS NULL OR EXISTS (
       SELECT 1 FROM bar_local.stock_count_evidence prior_count
       LEFT JOIN bar_local.stock_balances b ON b.business_id=prior_count.business_id AND b.outlet_id=prior_count.outlet_id AND b.product_id=prior_count.product_id
       WHERE prior_count.id=j.count_id AND prior_count.status='pending' AND COALESCE(b.version,0)<>prior_count.baseline_version));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.link_daily_count_observation() FROM PUBLIC, bar_local_runtime;
CREATE TRIGGER link_daily_count_observation AFTER INSERT ON bar_local.stock_count_evidence
FOR EACH ROW EXECUTE FUNCTION bar_local.link_daily_count_observation();

-- Generate one outlet per invocation, outside checkout. Repeated runs leave
-- the first selection unchanged. All ranking uses the same source snapshot.
CREATE FUNCTION bar_local.service_prepare_daily_count_plan() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE z text; d date; scope record; revision bigint; inserted boolean; candidate_count integer; cap integer;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('bar-daily-count-plan',0)) THEN RETURN false; END IF;
  SELECT NULLIF(value #>> '{}','') INTO z FROM bar_local.settings WHERE key='timezone';
  IF z IS NULL THEN RETURN false; END IF;
  SELECT (value #>> '{}')::integer INTO cap FROM bar_local.settings WHERE key='daily_count_limit'
    AND jsonb_typeof(value)='number' AND (value #>> '{}') ~ '^([1-9]|10)$';
  IF cap IS NULL THEN RETURN false; END IF;
  BEGIN d:=(now() AT TIME ZONE z)::date;
  EXCEPTION WHEN invalid_parameter_value THEN RETURN false; END;
  SELECT o.business_id,o.id AS outlet_id INTO scope FROM bar_local.outlets o
    JOIN bar_local.authority a ON a.business_id=o.business_id AND a.singleton AND a.commissioned_at IS NOT NULL
    WHERE o.active AND NOT EXISTS (SELECT 1 FROM bar_local.daily_count_plans p
      WHERE p.business_id=o.business_id AND p.outlet_id=o.id AND p.business_date=d)
    ORDER BY o.business_id,o.id LIMIT 1;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT commit_sequence INTO revision FROM bar_local.authority_counter WHERE singleton;
  IF revision IS NULL THEN RETURN false; END IF;
  INSERT INTO bar_local.daily_count_plans(business_id,outlet_id,business_date,source_revision,time_zone,item_limit)
    VALUES(scope.business_id,scope.outlet_id,d,revision,z,cap) ON CONFLICT DO NOTHING RETURNING true INTO inserted;
  IF inserted IS NOT TRUE THEN RETURN false; END IF;
  SELECT count(*) INTO candidate_count FROM (
    SELECT p.id FROM bar_local.products p JOIN bar_local.stock_balances b
      ON b.business_id=p.business_id AND b.product_id=p.id AND b.outlet_id=scope.outlet_id
    WHERE p.business_id=scope.business_id AND p.active AND p.track_stock AND b.quantity>=0
      AND NOT EXISTS (SELECT 1 FROM bar_local.stock_count_evidence c WHERE c.business_id=scope.business_id
        AND c.outlet_id=scope.outlet_id AND c.product_id=p.id AND c.status='pending')
    LIMIT 5001
  ) bounded_count;
  IF candidate_count=0 THEN
    -- A newly commissioned outlet may not have stock items yet. Do not freeze
    -- an empty daily selection before setup has produced any eligible items.
    DELETE FROM bar_local.daily_count_plans WHERE business_id=scope.business_id AND outlet_id=scope.outlet_id AND business_date=d;
    RETURN false;
  END IF;
  IF candidate_count>5000 THEN RETURN true; END IF;
  UPDATE bar_local.daily_count_plans SET coverage_complete=true
    WHERE business_id=scope.business_id AND outlet_id=scope.outlet_id AND business_date=d;
  -- A missing balance is unknown. Pending counts are excluded, including
  -- pending observations whose source has since changed.
  WITH eligible AS MATERIALIZED (
    SELECT p.id, b.quantity FROM bar_local.products p JOIN bar_local.stock_balances b
      ON b.business_id=p.business_id AND b.product_id=p.id AND b.outlet_id=scope.outlet_id
    WHERE p.business_id=scope.business_id AND p.active AND p.track_stock AND b.quantity>=0
      AND NOT EXISTS (SELECT 1 FROM bar_local.stock_count_evidence c WHERE c.business_id=scope.business_id
        AND c.outlet_id=scope.outlet_id AND c.product_id=p.id AND c.status='pending')
    ORDER BY p.id LIMIT 5001
  ), bounded AS (SELECT * FROM eligible WHERE (SELECT count(*) FROM eligible)<=5000),
  facts AS MATERIALIZED (
    SELECT e.id, e.quantity * cost.unit_cost AS value,
      COALESCE(v.days,0) AS variance_days, COALESCE(u.n,0) AS usage,
      (SELECT max((c.created_at AT TIME ZONE z)::date) FROM bar_local.stock_count_evidence c
       WHERE c.business_id=scope.business_id AND c.outlet_id=scope.outlet_id AND c.product_id=e.id
         AND c.status IN ('applied','no_variance')) AS last_count
    FROM bounded e
    LEFT JOIN LATERAL (SELECT m.unit_cost FROM bar_local.stock_movements m JOIN bar_local.operations o
      ON o.operation_id=m.operation_id AND o.status='committed'
      WHERE m.business_id=scope.business_id AND m.outlet_id=scope.outlet_id AND m.product_id=e.id
        AND m.delta>0 AND m.unit_cost>=0 AND m.reason IN ('opening_stock','stock.receive','purchase.receive')
      ORDER BY m.created_at DESC,m.id DESC LIMIT 1) cost ON true
    LEFT JOIN LATERAL (SELECT count(DISTINCT (c.created_at AT TIME ZONE z)::date) AS days
      FROM bar_local.stock_count_evidence c WHERE c.business_id=scope.business_id AND c.outlet_id=scope.outlet_id
        AND c.product_id=e.id AND c.status='applied' AND c.counted_quantity<>c.baseline_quantity
        AND c.created_at>=now()-interval '45 days') v ON true
    LEFT JOIN LATERAL (SELECT count(DISTINCT m.operation_id) AS n FROM bar_local.stock_movements m
      JOIN bar_local.operations o ON o.operation_id=m.operation_id AND o.status='committed' AND o.command IN ('sale.commit','tab.settle')
      WHERE m.business_id=scope.business_id AND m.outlet_id=scope.outlet_id AND m.product_id=e.id
        AND m.created_at>=now()-interval '45 days' AND m.delta<0 AND m.reason IN ('sale.depletion','sale.recipe.depletion')) u ON true
  ), valued AS MATERIALIZED (
    SELECT id,'current-value' AS reason,1 AS tier,row_number() OVER (ORDER BY value DESC,last_count NULLS FIRST,id) AS rank
      FROM facts WHERE value>0 ORDER BY value DESC,last_count NULLS FIRST,id LIMIT 4
  ), varied AS MATERIALIZED (
    SELECT id,'repeated-variance' AS reason,2 AS tier,row_number() OVER (ORDER BY variance_days DESC,last_count NULLS FIRST,id) AS rank
      FROM facts WHERE variance_days>=2 AND id NOT IN (SELECT id FROM valued)
      ORDER BY variance_days DESC,last_count NULLS FIRST,id LIMIT 3
  ), used AS MATERIALIZED (
    SELECT id,'frequent-usage' AS reason,3 AS tier,row_number() OVER (ORDER BY usage DESC,last_count NULLS FIRST,id) AS rank
      FROM facts WHERE usage>0 AND id NOT IN (SELECT id FROM valued UNION ALL SELECT id FROM varied)
      ORDER BY usage DESC,last_count NULLS FIRST,id LIMIT 2
  ), rotated AS MATERIALIZED (
    SELECT id,'rotation' AS reason,4 AS tier,row_number() OVER (ORDER BY md5(scope.business_id::text||scope.outlet_id::text||d::text||id::text),id) AS rank
      FROM facts WHERE id NOT IN (SELECT id FROM valued UNION ALL SELECT id FROM varied UNION ALL SELECT id FROM used)
      ORDER BY md5(scope.business_id::text||scope.outlet_id::text||d::text||id::text),id LIMIT 1
  ), chosen AS (SELECT * FROM valued UNION ALL SELECT * FROM varied UNION ALL SELECT * FROM used UNION ALL SELECT * FROM rotated),
  numbered AS (SELECT *,row_number() OVER (ORDER BY tier,rank,id) AS position FROM chosen)
  INSERT INTO bar_local.daily_count_jobs(business_id,outlet_id,business_date,product_id,position,reason)
    SELECT scope.business_id,scope.outlet_id,d,id,position,reason FROM numbered WHERE position<=cap;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.service_prepare_daily_count_plan() FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.service_prepare_daily_count_plan() TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES ('service_prepare_daily_count_plan') ON CONFLICT DO NOTHING;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_daily_count_plan;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_daily_count_plan(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(t text,dv uuid,aid uuid,epoch bigint,q text,f jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; outlet uuid; z text; day date; plan bar_local.daily_count_plans%ROWTYPE;
  items jsonb; watermark bigint; cap integer; cap_version integer; available boolean;
BEGIN
  IF q NOT IN ('stock.daily_count_shortlist','stock.daily_count_sheet') OR q IS NULL THEN
    RETURN bar_local.query_dispatch_before_daily_count_plan(t,dv,aid,epoch,q,f);
  END IF;
  c:=bar_local.query_session(t,dv,aid,epoch);
  IF q='stock.daily_count_sheet' THEN PERFORM bar_local.assert_capability(c.capabilities,'inventory.manage');
  ELSE PERFORM bar_local.assert_capability(c.capabilities,'inventory.approve'); END IF;
  outlet:=bar_local.query_outlet(c,COALESCE(f,'{}'::jsonb));
  SELECT NULLIF(value #>> '{}','') INTO z FROM bar_local.settings WHERE key='timezone';
  IF z IS NOT NULL THEN
    BEGIN day:=(now() AT TIME ZONE z)::date;
    EXCEPTION WHEN invalid_parameter_value THEN day:=NULL; END;
  END IF;
  SELECT * INTO plan FROM bar_local.daily_count_plans WHERE business_id=c.business_id AND outlet_id=outlet AND business_date=day;
  available:=COALESCE(plan.coverage_complete AND plan.time_zone=z,false);
  SELECT commit_sequence INTO watermark FROM bar_local.authority_counter WHERE singleton;
  IF q='stock.daily_count_sheet' THEN
    -- Counter projection deliberately omits ranking reasons, quantities and costs.
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.name,x.product_id),'[]'::jsonb) INTO items FROM (
      SELECT j.product_id,p.name,p.unit,b.version AS expected_stock_version
      FROM bar_local.daily_count_jobs j JOIN bar_local.products p ON p.id=j.product_id AND p.business_id=j.business_id
      JOIN bar_local.stock_balances b ON b.business_id=j.business_id AND b.outlet_id=j.outlet_id AND b.product_id=j.product_id
      LEFT JOIN bar_local.stock_count_evidence e ON e.id=j.count_id AND e.business_id=j.business_id AND e.outlet_id=j.outlet_id
      WHERE available AND j.business_id=c.business_id AND j.outlet_id=outlet AND j.business_date=day
        AND p.active AND p.track_stock AND (j.count_id IS NULL OR (e.status='pending' AND e.baseline_version<>b.version))
    ) x;
    RETURN jsonb_build_object('data',jsonb_build_object('date',day,'available',available,'items',items),
      'scope',jsonb_build_object('business_id',c.business_id,'outlet_id',outlet,'actor_staff_id',c.staff_id,'device_id',c.device_id,'role',c.role),
      'snapshot_watermark',watermark,'complete',true,'unavailable','[]'::jsonb,
      'pagination',jsonb_build_object('has_more',false,'next_cursor',NULL),
      'as_of',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.position),'[]'::jsonb) INTO items FROM (
    SELECT j.product_id,p.name,p.unit,j.position,CASE WHEN j.count_id IS NOT NULL THEN j.reason END AS reason,j.count_id,
      CASE WHEN NOT p.active OR NOT p.track_stock THEN 'unavailable'
        WHEN e.status='pending' AND COALESCE(b.version,0)<>e.baseline_version THEN 'conflict'
        WHEN e.status IS NOT NULL THEN e.status ELSE 'open' END AS status
    FROM bar_local.daily_count_jobs j JOIN bar_local.products p ON p.id=j.product_id AND p.business_id=j.business_id
    LEFT JOIN bar_local.stock_count_evidence e ON e.id=j.count_id AND e.business_id=j.business_id AND e.outlet_id=j.outlet_id
    LEFT JOIN bar_local.stock_balances b ON b.business_id=j.business_id AND b.outlet_id=j.outlet_id AND b.product_id=j.product_id
    WHERE j.business_id=c.business_id AND j.outlet_id=outlet AND j.business_date=day
  ) x;
  SELECT (value #>> '{}')::integer,version INTO cap,cap_version FROM bar_local.settings WHERE key='daily_count_limit'
    AND jsonb_typeof(value)='number' AND (value #>> '{}') ~ '^([1-9]|10)$';
  RETURN jsonb_build_object('data',jsonb_build_object('date',day,'available',available,
    'source_revision',plan.source_revision::text,'item_limit',plan.item_limit,'configured_limit',cap,
    'setting_version',cap_version,'items',items),
    'scope',jsonb_build_object('business_id',c.business_id,'outlet_id',outlet,'actor_staff_id',c.staff_id,'device_id',c.device_id,'role',c.role),
    'snapshot_watermark',watermark,'complete',true,'unavailable','[]'::jsonb,
    'pagination',jsonb_build_object('has_more',false,'next_cursor',NULL),
    'as_of',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
