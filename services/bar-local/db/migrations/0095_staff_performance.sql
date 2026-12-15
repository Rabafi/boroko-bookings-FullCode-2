-- Scoped staff activity for the established Workforce performance screen.
-- Signed sale/correction rows are attributed to the operator who posted each
-- row, matching the outlet sales ledger; attendance hours include closed periods only.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_staff_performance;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_staff_performance(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context; v_filters jsonb; v_outlet uuid; v_from date; v_to date;
  v_limit integer; v_cursor uuid; v_data jsonb; v_more boolean:=false; v_next text; v_watermark bigint;
BEGIN
  IF p_query IS DISTINCT FROM 'workforce.performance' THEN
    RETURN bar_local.query_dispatch_before_staff_performance(p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  v_ctx:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'staff.manage');
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.reports');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  v_filters:=COALESCE(p_filters,'{}'::jsonb);
  v_outlet:=bar_local.query_outlet(v_ctx,v_filters);
  v_from:=COALESCE(NULLIF(v_filters->>'from','')::date,bar_local.current_business_date());
  v_to:=COALESCE(NULLIF(v_filters->>'to','')::date,v_from);
  IF v_to<v_from OR v_to-v_from>365 THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose a report period of at most 366 days with an end date on or after its start.');
  END IF;
  v_limit:=bar_local.query_limit(v_filters);
  IF NULLIF(v_filters->>'cursor','') IS NOT NULL THEN
    IF (v_filters->>'cursor') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','The report cursor is invalid. Refresh the report.');
    END IF;
    v_cursor:=(v_filters->>'cursor')::uuid;
  END IF;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  WITH activity AS (
    SELECT actor_staff_id AS staff_id FROM bar_local.sales WHERE business_id=v_ctx.business_id AND outlet_id=v_outlet AND business_date BETWEEN v_from AND v_to
    UNION
    SELECT staff_id FROM bar_local.workforce_attendance WHERE business_id=v_ctx.business_id AND outlet_id=v_outlet AND work_date BETWEEN v_from AND v_to
  ), page AS (
    SELECT st.id AS staff_id,st.display_name,
      COALESCE(s.net_sales,0)::text AS net_processed,
      COALESCE(s.order_count,0) AS order_count,COALESCE(s.void_count,0) AS void_count,
      COALESCE(s.discount_count,0) AS discount_count,COALESCE(a.shift_count,0) AS shift_count,
      COALESCE(a.closed_seconds,0)::text AS closed_seconds,COALESCE(a.open_count,0) AS open_count
    FROM activity x JOIN bar_local.staff st ON st.id=x.staff_id AND st.business_id=v_ctx.business_id
    LEFT JOIN LATERAL (
      SELECT sum(sale.total) AS net_sales,
        count(*) FILTER (WHERE sale.original_sale_id IS NULL AND sale.status<>'voided') AS order_count,
        count(*) FILTER (WHERE sale.original_sale_id IS NOT NULL AND original.status='voided') AS void_count,
        count(*) FILTER (WHERE sale.original_sale_id IS NULL AND sale.discount>0) AS discount_count
      FROM bar_local.sales sale LEFT JOIN bar_local.sales original ON original.id=sale.original_sale_id
      WHERE sale.business_id=v_ctx.business_id AND sale.outlet_id=v_outlet AND sale.actor_staff_id=st.id AND sale.business_date BETWEEN v_from AND v_to
    ) s ON true
    LEFT JOIN LATERAL (
      SELECT count(*) AS shift_count,
        sum(extract(epoch FROM (clocked_out_at-clocked_in_at))) FILTER (WHERE status='closed') AS closed_seconds,
        count(*) FILTER (WHERE status='open') AS open_count
      FROM bar_local.workforce_attendance WHERE business_id=v_ctx.business_id AND outlet_id=v_outlet AND staff_id=st.id AND work_date BETWEEN v_from AND v_to
    ) a ON true
    WHERE v_cursor IS NULL OR st.id>v_cursor ORDER BY st.id LIMIT v_limit+1
  ) SELECT COALESCE(jsonb_agg(to_jsonb(page) ORDER BY staff_id),'[]'::jsonb) INTO v_data FROM page;
  IF jsonb_array_length(v_data)>v_limit THEN
    v_data:=v_data-v_limit; v_more:=true; v_next:=v_data->-1->>'staff_id';
  END IF;
  RETURN jsonb_build_object('data',v_data,'pagination',jsonb_build_object('next_cursor',v_next,'has_more',v_more),
    'snapshot_watermark',COALESCE(v_watermark,0),'scope',jsonb_build_object('business_id',v_ctx.business_id,'outlet_id',v_outlet,
    'actor_staff_id',v_ctx.staff_id,'role',v_ctx.role,'device_id',v_ctx.device_id),
    'as_of',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'complete',true,'unavailable','[]'::jsonb);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
