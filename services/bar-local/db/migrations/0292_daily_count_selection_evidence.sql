-- Preserve the facts used to select new daily count jobs. Existing jobs remain
-- unknown. Evidence is visible only to authorized reviewers after a count.
ALTER TABLE bar_local.daily_count_jobs ADD COLUMN selection_evidence jsonb
  CHECK (selection_evidence IS NULL OR jsonb_typeof(selection_evidence)='object');

CREATE OR REPLACE FUNCTION bar_local.service_prepare_daily_count_plan() RETURNS boolean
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
  -- Read the counter in the ranking statement's MVCC snapshot. Holding a
  -- row lock on the global counter would block unrelated trading commands.
  WITH snapshot AS MATERIALIZED (
    SELECT commit_sequence FROM bar_local.authority_counter WHERE singleton
  ), eligible AS MATERIALIZED (
    SELECT p.id, b.quantity, b.version AS balance_version FROM bar_local.products p JOIN bar_local.stock_balances b
      ON b.business_id=p.business_id AND b.product_id=p.id AND b.outlet_id=scope.outlet_id
    WHERE p.business_id=scope.business_id AND p.active AND p.track_stock AND b.quantity>=0
      AND NOT EXISTS (SELECT 1 FROM bar_local.stock_count_evidence c WHERE c.business_id=scope.business_id
        AND c.outlet_id=scope.outlet_id AND c.product_id=p.id AND c.status='pending')
    ORDER BY p.id LIMIT 5001
  ), bounded AS (SELECT * FROM eligible WHERE (SELECT count(*) FROM eligible)<=5000),
  facts AS MATERIALIZED (
    SELECT e.id, e.quantity, e.balance_version, cost.unit_cost, cost.id AS cost_id, cost.operation_id AS cost_operation_id, e.quantity * cost.unit_cost AS value,
      COALESCE(v.days,0) AS variance_days, COALESCE(u.n,0) AS usage,
      (SELECT max((c.created_at AT TIME ZONE z)::date) FROM bar_local.stock_count_evidence c
       WHERE c.business_id=scope.business_id AND c.outlet_id=scope.outlet_id AND c.product_id=e.id
         AND c.status IN ('applied','no_variance')) AS last_count
    FROM bounded e
    LEFT JOIN LATERAL (SELECT m.id,m.operation_id,m.unit_cost FROM bar_local.stock_movements m JOIN bar_local.operations o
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
  numbered AS (SELECT *,row_number() OVER (ORDER BY tier,rank,id) AS position FROM chosen),
  inserted_jobs AS (INSERT INTO bar_local.daily_count_jobs(business_id,outlet_id,business_date,product_id,position,reason,selection_evidence)
    SELECT scope.business_id,scope.outlet_id,d,n.id,n.position,n.reason,
      jsonb_build_object(
        'version',1,'source_revision',(SELECT commit_sequence::text FROM snapshot),'business_date',d,'time_zone',z,
        'captured_at',transaction_timestamp(),
        'currency',(SELECT currency FROM bar_local.business WHERE id=scope.business_id),
        'balance_quantity',f.quantity::text,'balance_version',f.balance_version,
        'unit_cost',f.unit_cost::text,'recorded_value',f.value::text,
        'cost_movement_id',f.cost_id,'cost_operation_id',f.cost_operation_id,
        'variance_days',f.variance_days,'usage_operations',f.usage,'last_count_date',f.last_count,
        'variance_sources',COALESCE((
          SELECT jsonb_agg(jsonb_build_object('count_id',x.id,'created_at',x.created_at) ORDER BY x.created_at DESC,x.id DESC)
          FROM (SELECT c.id,c.created_at FROM bar_local.stock_count_evidence c
            WHERE c.business_id=scope.business_id AND c.outlet_id=scope.outlet_id AND c.product_id=n.id
              AND c.status='applied' AND c.counted_quantity<>c.baseline_quantity AND c.created_at>=now()-interval '45 days'
            ORDER BY c.created_at DESC,c.id DESC LIMIT 10) x
        ),'[]'::jsonb),
        'usage_sources',COALESCE((
          SELECT jsonb_agg(jsonb_build_object('movement_id',x.id,'operation_id',x.operation_id,'created_at',x.created_at) ORDER BY x.created_at DESC,x.id DESC)
          FROM (SELECT m.id,m.operation_id,m.created_at FROM bar_local.stock_movements m
            JOIN bar_local.operations o ON o.operation_id=m.operation_id AND o.status='committed' AND o.command IN ('sale.commit','tab.settle')
            WHERE m.business_id=scope.business_id AND m.outlet_id=scope.outlet_id AND m.product_id=n.id
              AND m.created_at>=now()-interval '45 days' AND m.delta<0 AND m.reason IN ('sale.depletion','sale.recipe.depletion')
            ORDER BY m.created_at DESC,m.id DESC LIMIT 10) x
        ),'[]'::jsonb)
      )
    FROM numbered n JOIN facts f ON f.id=n.id WHERE n.position<=cap
    RETURNING selection_evidence)
  SELECT max((selection_evidence->>'source_revision')::bigint) INTO revision FROM inserted_jobs;
  IF revision IS NULL THEN
    DELETE FROM bar_local.daily_count_plans WHERE business_id=scope.business_id AND outlet_id=scope.outlet_id AND business_date=d;
    RETURN false;
  END IF;
  UPDATE bar_local.daily_count_plans SET source_revision=revision
    WHERE business_id=scope.business_id AND outlet_id=scope.outlet_id AND business_date=d;
  RETURN true;
END;
$$;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_count_selection_evidence;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_count_selection_evidence(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(t text,d uuid,aid uuid,epoch bigint,q text,f jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; outlet uuid; result jsonb; items jsonb;
BEGIN
  IF q IS DISTINCT FROM 'stock.daily_count_shortlist' THEN
    RETURN bar_local.query_dispatch_before_count_selection_evidence(t,d,aid,epoch,q,f);
  END IF;
  c:=bar_local.query_session(t,d,aid,epoch);
  PERFORM bar_local.assert_capability(c.capabilities,'inventory.approve');
  outlet:=bar_local.query_outlet(c,COALESCE(f,'{}'::jsonb));
  result:=bar_local.query_dispatch_before_count_selection_evidence(t,d,aid,epoch,q,f);
  SELECT COALESCE(jsonb_agg(
    CASE WHEN x.item->>'count_id' IS NOT NULL
      THEN x.item || jsonb_build_object('selection_evidence',j.selection_evidence)
      ELSE x.item END ORDER BY x.ordinality),'[]'::jsonb)
  INTO items
  FROM jsonb_array_elements(result#>'{data,items}') WITH ORDINALITY x(item,ordinality)
  LEFT JOIN bar_local.daily_count_jobs j ON j.business_id=c.business_id AND j.outlet_id=outlet
    AND j.business_date=(result#>>'{data,date}')::date
    AND j.product_id=(x.item->>'product_id')::uuid AND j.count_id::text=x.item->>'count_id';
  RETURN jsonb_set(result,'{data,items}',items);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
