-- Enrich the existing authorized report with closed shift coverage for a
-- single business date. Overlapping staff shifts count once. This is shift
-- coverage, and does not establish unrecorded opening hours.
ALTER FUNCTION bar_local.query_reports_sales_controls(text,uuid,uuid,bigint,jsonb)
  RENAME TO query_reports_sales_controls_before_briefing_coverage;
REVOKE ALL ON FUNCTION bar_local.query_reports_sales_controls_before_briefing_coverage(text,uuid,uuid,bigint,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.query_reports_sales_controls(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  result jsonb;
  scope jsonb;
  day date;
  shift_count bigint;
  all_closed boolean;
  spans tstzmultirange;
  elapsed numeric;
  tz text;
  windows jsonb;
BEGIN
  -- This function checks the active session and pos.reports capability first.
  result:=bar_local.query_reports_sales_controls_before_briefing_coverage(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_filters);
  IF NULLIF(p_filters->>'from','') IS NULL OR p_filters->>'from' IS DISTINCT FROM p_filters->>'to' THEN
    RETURN result;
  END IF;
  scope:=result->'scope';
  day:=(result #>> '{data,from}')::date;
  SELECT count(*),bool_and(s.status='closed' AND s.closed_at IS NOT NULL
      AND s.closed_at>s.opened_at AND s.closed_at<=now()),
    range_agg(tstzrange(s.opened_at,s.closed_at,'[)')) FILTER
      (WHERE s.status='closed' AND s.closed_at IS NOT NULL AND s.closed_at>s.opened_at AND s.closed_at<=now())
    INTO shift_count,all_closed,spans
    FROM bar_local.shifts s
   WHERE s.business_id=(scope->>'business_id')::uuid AND s.outlet_id=(scope->>'outlet_id')::uuid
     AND s.business_date=day;
  SELECT name INTO tz FROM pg_catalog.pg_timezone_names
    WHERE name=(SELECT value #>> '{}' FROM bar_local.settings WHERE key='timezone');
  IF tz IS NOT NULL THEN
    SELECT COALESCE(sum(extract(epoch FROM upper(span)-lower(span))*1000000),0),
      COALESCE(jsonb_agg(jsonb_build_array(
        round(extract(epoch FROM lower(span)-(day::timestamp AT TIME ZONE tz))*1000000,0)::text,
        round(extract(epoch FROM upper(span)-(day::timestamp AT TIME ZONE tz))*1000000,0)::text
      ) ORDER BY lower(span)), '[]'::jsonb)
      INTO elapsed,windows FROM unnest(spans) AS span;
  ELSE
    elapsed:=0;
    windows:='[]'::jsonb;
  END IF;
  RETURN jsonb_set(result,'{data,comparison_coverage}',jsonb_build_object(
    'version',1,'closed',COALESCE(shift_count>0 AND all_closed AND tz IS NOT NULL
      AND jsonb_array_length(windows) BETWEEN 1 AND 100,false),
    'shift_count',shift_count,'timezone',tz,'windows',windows,
    'elapsed_microseconds',round(elapsed,0)::text),true);
END;
$$;
ALTER FUNCTION bar_local.query_reports_sales_controls(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_reports_sales_controls(text,uuid,uuid,bigint,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE INDEX IF NOT EXISTS shifts_briefing_date_idx ON bar_local.shifts(business_id,outlet_id,business_date);
