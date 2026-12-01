-- Business-admin scoped multi-outlet overview for the original Outlet Control page.
-- The session's selected outlet remains the source for every stock mutation;
-- this read model only spans outlets belonging to that authenticated business.

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_multi_outlet_control;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_multi_outlet_control(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,
  p_device_id uuid,
  p_authority_id uuid,
  p_authority_epoch bigint,
  p_query text,
  p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,bar_local AS $$
DECLARE
  c bar_local.session_context;
  filters jsonb:=COALESCE(p_filters,'{}'::jsonb);
  date_from date;
  date_to date;
  outlet_data jsonb;
  outlet_count integer;
  watermark bigint;
  result_data jsonb;
BEGIN
  IF p_query IS DISTINCT FROM 'outlets.overview' THEN
    RETURN bar_local.query_dispatch_before_multi_outlet_control(
      p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters
    );
  END IF;

  c:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities,'settings.manage');
  PERFORM bar_local.assert_capability(c.capabilities,'pos.reports');
  PERFORM bar_local.assert_feature('bar_growth_multi_outlet');

  IF (filters ? 'from' AND COALESCE(filters->>'from','') !~ '^\d{4}-\d{2}-\d{2}$')
     OR (filters ? 'to' AND COALESCE(filters->>'to','') !~ '^\d{4}-\d{2}-\d{2}$') THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Use calendar dates in YYYY-MM-DD format.');
  END IF;
  BEGIN
    date_from:=COALESCE(NULLIF(filters->>'from','')::date,date_trunc('month',bar_local.current_business_date())::date);
    date_to:=COALESCE(NULLIF(filters->>'to','')::date,bar_local.current_business_date());
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose valid calendar dates for the outlet sales period.');
  END;
  IF date_to<date_from THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The end date cannot be before the start date.');
  END IF;

  SELECT count(*)::integer INTO outlet_count
    FROM bar_local.outlets o
   WHERE o.business_id=c.business_id;
  IF outlet_count>500 THEN
    PERFORM bar_local.raise_business('RESULT_TOO_LARGE','This business has more than 500 outlets. Ask an administrator to review the local outlet configuration.');
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id',o.id,
      'name',o.name,
      'code',o.code,
      'active',o.active,
      'is_current',o.id=c.outlet_id,
      'net_sales',COALESCE(s.net_sales,0)::text,
      'transaction_count',COALESCE(s.transaction_count,0)::integer
    ) ORDER BY o.active DESC,o.code,o.id),'[]'::jsonb)
    INTO outlet_data
    FROM bar_local.outlets o
    LEFT JOIN LATERAL (
      SELECT COALESCE(sum(sale.total),0) AS net_sales,
        count(*) FILTER (WHERE sale.original_sale_id IS NULL AND sale.status<>'voided') AS transaction_count
        FROM bar_local.sales sale
       WHERE sale.business_id=c.business_id
         AND sale.outlet_id=o.id
         AND sale.business_date BETWEEN date_from AND date_to
    ) s ON true
   WHERE o.business_id=c.business_id;

  SELECT commit_sequence INTO watermark FROM bar_local.authority_counter WHERE singleton;
  result_data:=jsonb_build_object(
    'period',jsonb_build_object('from',date_from,'to',date_to),
    'outlets',outlet_data,
    'outlet_count',outlet_count,
    'sales_basis','net_receipts_including_tax_and_tips'
  );
  RETURN jsonb_build_object(
    'data',result_data,
    'pagination',jsonb_build_object('next_cursor',NULL,'has_more',false),
    'snapshot_watermark',COALESCE(watermark,0),
    'scope',jsonb_build_object('business_id',c.business_id,'outlet_id',c.outlet_id,
      'actor_staff_id',c.staff_id,'role',c.role,'device_id',c.device_id),
    'as_of',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'complete',true,
    'unavailable','[]'::jsonb
  );
END;
$$;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;

-- The original stock-transfer command predates feature entitlements. Keep its
-- atomic stock movement contract, but enforce the multi-outlet add-on at the
-- service boundary so callers cannot bypass the page gate.
ALTER FUNCTION bar_local.cmd_stock_transfer(text,uuid,jsonb,text,text)
  RENAME TO cmd_stock_transfer_before_multi_outlet_entitlement;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_transfer_before_multi_outlet_entitlement(text,uuid,jsonb,text,text)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.cmd_stock_transfer(
  p_token_hash text,
  p_device_id uuid,
  p_envelope jsonb,
  p_payload_hash text,
  p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,bar_local AS $$
DECLARE
  c bar_local.session_context;
BEGIN
  c:=bar_local.current_session(
    p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,
    (p_envelope->>'outlet_id')::uuid
  );
  PERFORM bar_local.assert_feature('bar_growth_multi_outlet');
  RETURN bar_local.cmd_stock_transfer_before_multi_outlet_entitlement(
    p_token_hash,p_device_id,p_envelope,p_payload_hash,p_approval_hash
  );
END;
$$;
ALTER FUNCTION bar_local.cmd_stock_transfer(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_transfer(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_stock_transfer(text,uuid,jsonb,text,text) TO bar_local_runtime;
