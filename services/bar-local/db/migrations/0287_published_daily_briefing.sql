-- Explicit owner publication of a redacted, immutable daily sales summary.
-- The existing Cloud Sync outbox is the only delivery path.
CREATE TABLE bar_local.published_daily_briefings (
  business_id uuid NOT NULL, outlet_id uuid NOT NULL, business_date date NOT NULL,
  revision integer NOT NULL CHECK(revision>0), operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  snapshot jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(business_id,outlet_id,business_date,revision)
);
ALTER TABLE bar_local.published_daily_briefings OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.published_daily_briefings FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.cmd_briefing_publish(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  c bar_local.session_context; cl record; seq record; p jsonb:=p_envelope->'payload';
  day date; d date; source jsonb; report jsonb; coverage jsonb; dates jsonb:='[]'::jsonb;
  date_value jsonb; windows jsonb; currency text; tz text; watermark bigint; rev integer;
  gross numeric; returns_amount numeric; net numeric; tax numeric; tips numeric; n bigint;
  median numeric; delta numeric; bps numeric; snapshot jsonb; result jsonb; err jsonb; code text; message text;
BEGIN
  c:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'settings.manage');
  PERFORM bar_local.assert_capability(c.capabilities,'pos.reports');
  IF c.role<>'owner' THEN PERFORM bar_local.raise_business('CAPABILITY_DENIED','Only the owner can publish a daily briefing.'); END IF;
  SELECT * INTO cl FROM bar_local.claim_operation(c,p_envelope,p_payload_hash);
  IF cl.replayed THEN
    IF cl.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',cl.receipt,'result',cl.result); END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',cl.error);
  END IF;
  BEGIN
    -- All normal committed operations allocate the counter before changing
    -- business data. Hold it while reading the report and its source dates.
    SELECT commit_sequence INTO watermark FROM bar_local.authority_counter WHERE singleton FOR UPDATE;
    IF watermark IS NULL OR p->'consent' IS DISTINCT FROM 'true'::jsonb OR p->'calculation_version' IS DISTINCT FROM '1'::jsonb
      OR jsonb_typeof(p->'comparison_dates') IS DISTINCT FROM 'array'
      OR jsonb_array_length(p->'comparison_dates') NOT IN (0,4)
      OR NOT EXISTS(SELECT 1 FROM bar_local.cloud_sync_config WHERE singleton AND enabled AND business_id=c.business_id) THEN
      PERFORM bar_local.raise_business('BRIEFING_CONSENT_REQUIRED','Enable Cloud Sync and explicitly review the summary before publishing.');
    END IF;
    day:=(p->>'business_date')::date;
    IF day IS DISTINCT FROM bar_local.current_business_date()-1 THEN
      PERFORM bar_local.raise_business('BRIEFING_DATE_CHANGED','Refresh the previous completed business day before publishing.');
    END IF;
    SELECT b.currency INTO currency FROM bar_local.business b WHERE b.id=c.business_id;
    SELECT value #>> '{}' INTO tz FROM bar_local.settings WHERE key='timezone' AND version=2;
    IF currency NOT IN ('BWP','ZAR','USD') OR tz IS NULL
      OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=tz)
      OR NOT EXISTS(SELECT 1 FROM bar_local.settings WHERE key='currency' AND version=2 AND value #>> '{}' = currency) THEN
      PERFORM bar_local.raise_business('BRIEFING_PROFILE_UNVERIFIED','The historical currency and timezone cannot be verified.');
    END IF;
    report:=bar_local.query_reports_sales_controls(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
      (p_envelope->>'authority_epoch')::bigint,jsonb_build_object('from',day,'to',day));
    source:=report->'data'; coverage:=source->'comparison_coverage'; windows:=coverage->'windows';
    IF report->>'complete' IS DISTINCT FROM 'true' OR source->>'dataset_complete' IS DISTINCT FROM 'true'
      OR (report #>> '{snapshot_watermark}')::bigint IS DISTINCT FROM watermark
      OR report #>> '{scope,business_id}' IS DISTINCT FROM c.business_id::text
      OR report #>> '{scope,outlet_id}' IS DISTINCT FROM c.outlet_id::text THEN
      PERFORM bar_local.raise_business('BRIEFING_SOURCE_CHANGED','The report scope or source changed. Refresh before publishing.');
    END IF;
    gross:=(source->>'gross_sales')::numeric; returns_amount:=(source->>'returns')::numeric;
    net:=(source->>'net_recorded_sales')::numeric; tax:=(source->>'tax')::numeric; tips:=(source->>'tips')::numeric;
    n:=(source->>'completed_sale_count')::bigint;
    IF gross IS NULL OR returns_amount IS NULL OR net IS NULL OR tax IS NULL OR tips IS NULL OR n IS NULL
      OR gross<0 OR returns_amount<0 OR n<0 OR net<>gross-returns_amount
      OR greatest(abs(gross),abs(returns_amount),abs(net),abs(tax),abs(tips))*100>9007199254740991 OR n>9007199254740991 THEN
      PERFORM bar_local.raise_business('BRIEFING_SOURCE_INVALID','The recorded sales totals could not be verified.');
    END IF;
    IF jsonb_array_length(p->'comparison_dates')=4 THEN
      IF coverage->>'closed' IS DISTINCT FROM 'true' OR coverage->>'timezone' IS DISTINCT FROM tz OR n<=0 THEN
        PERFORM bar_local.raise_business('BRIEFING_COVERAGE_MISSING','Closed-shift coverage is required for comparison.');
      END IF;
      FOR date_value IN SELECT * FROM jsonb_array_elements(p->'comparison_dates') LOOP
        d:=(date_value #>> '{}')::date;
        IF d>=day OR day-d NOT BETWEEN 7 AND 56 OR (day-d)%7<>0 OR EXISTS(
          SELECT 1 FROM jsonb_array_elements(dates) x WHERE x->>'date'=d::text) THEN
          PERFORM bar_local.raise_business('BRIEFING_DATE_INVALID','Choose distinct matching weekdays within eight weeks.');
        END IF;
        report:=bar_local.query_reports_sales_controls(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
          (p_envelope->>'authority_epoch')::bigint,jsonb_build_object('from',d,'to',d));
        IF report->>'complete' IS DISTINCT FROM 'true' OR report #>> '{data,dataset_complete}' IS DISTINCT FROM 'true'
          OR (report->>'snapshot_watermark')::bigint IS DISTINCT FROM watermark
          OR report #>> '{data,comparison_coverage,closed}' IS DISTINCT FROM 'true'
          OR report #>> '{data,comparison_coverage,timezone}' IS DISTINCT FROM tz
          OR report #> '{data,comparison_coverage,windows}' IS DISTINCT FROM windows
          OR COALESCE((report #>> '{data,completed_sale_count}')::bigint,0)<=0
          OR (report #>> '{data,net_recorded_sales}') IS NULL
          OR abs((report #>> '{data,net_recorded_sales}')::numeric)*100>9007199254740991
          OR (report #>> '{data,net_recorded_sales}')::numeric <>
             (report #>> '{data,gross_sales}')::numeric-(report #>> '{data,returns}')::numeric THEN
          PERFORM bar_local.raise_business('BRIEFING_COVERAGE_MISSING','A comparison date has incomplete or changed coverage.');
        END IF;
        dates:=dates||jsonb_build_array(jsonb_build_object('date',d,'netCents',round((report #>> '{data,net_recorded_sales}')::numeric*100)));
      END LOOP;
      SELECT round((a[2]+a[3])/2) INTO median FROM (
        SELECT array_agg((x->>'netCents')::numeric ORDER BY (x->>'netCents')::numeric) a FROM jsonb_array_elements(dates) x
      ) s;
      IF median>0 THEN delta:=net*100-median; IF median>=100 THEN bps:=round(abs(delta)*10000/median)*sign(delta); END IF; END IF;
    END IF;
    SELECT COALESCE(max(revision),0)+1 INTO rev FROM bar_local.published_daily_briefings
      WHERE business_id=c.business_id AND outlet_id=c.outlet_id AND business_date=day;
    snapshot:=jsonb_build_object('version',1,'calculation_version',1,'revision',rev,'business_date',day,
      'authority_id',p_envelope->>'authority_id','authority_epoch',(p_envelope->>'authority_epoch')::bigint,
      'business_id',c.business_id,'outlet_id',c.outlet_id,'source_watermark',watermark,'currency',currency,'timezone',tz,
      'published_at',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'count',n,'average_cents',CASE WHEN n>0 THEN round(gross*100/n) ELSE NULL END,
      'amounts',jsonb_build_object('gross_sales',round(gross*100),'returns',round(returns_amount*100),
        'net_recorded_sales',round(net*100),'tax',round(tax*100),'tips',round(tips*100)),
      'coverage',jsonb_build_object('closed_shift_windows',COALESCE(coverage->>'closed'='true',false),
        'comparable_weekdays',CASE WHEN median>0 THEN 4 ELSE 0 END,'expense',false,'profit',false),
      'comparison',CASE WHEN median>0 THEN jsonb_build_object('days',dates,'medianCents',median,'deltaCents',delta,'percentBps',bps) ELSE NULL END);
    SELECT * INTO seq FROM bar_local.allocate_sequence();
    INSERT INTO bar_local.published_daily_briefings(business_id,outlet_id,business_date,revision,operation_id,snapshot)
      VALUES(c.business_id,c.outlet_id,day,rev,(p_envelope->>'operation_id')::uuid,snapshot);
    PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,'briefing.published',
      (p_envelope->>'operation_id')::uuid,NULL,jsonb_build_object('business_date',day,'revision',rev,'consent',true));
    result:=jsonb_build_object('business_date',day,'revision',rev);
    result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,seq.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type','briefing.published','payload',jsonb_build_object('snapshot',snapshot))),
      bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',result,'result',jsonb_build_object('business_date',day,'revision',rev));
  EXCEPTION WHEN SQLSTATE 'BL001' OR data_exception OR integrity_constraint_violation THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
    IF SQLSTATE<>'BL001' THEN code:='VALIDATION_FAILED'; message:='The briefing source could not be verified.'; END IF;
    err:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_briefing_publish(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_briefing_publish(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_briefing_publish(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES('cmd_briefing_publish') ON CONFLICT DO NOTHING;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_published_briefing;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_published_briefing(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; data jsonb; watermark bigint;
BEGIN
  IF p_query IS DISTINCT FROM 'briefing.snapshot' THEN
    RETURN bar_local.query_dispatch_before_published_briefing(p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  c:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities,'pos.reports');
  SELECT snapshot INTO data FROM bar_local.published_daily_briefings WHERE business_id=c.business_id AND outlet_id=c.outlet_id
    AND business_date=(p_filters->>'business_date')::date ORDER BY revision DESC LIMIT 1;
  SELECT commit_sequence INTO watermark FROM bar_local.authority_counter WHERE singleton;
  RETURN jsonb_build_object('data',data,'pagination',jsonb_build_object('has_more',false,'next_cursor',NULL),
    'scope',jsonb_build_object('business_id',c.business_id,'outlet_id',c.outlet_id,'actor_staff_id',c.staff_id,'device_id',c.device_id,'role',c.role),
    'snapshot_watermark',COALESCE(watermark,0),'as_of',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'complete',true,'unavailable','[]'::jsonb);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
REVOKE EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
