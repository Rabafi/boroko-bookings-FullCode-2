-- Repair two query projections which predate the strict shared query-result
-- contract. Keep the metadata authenticated and scoped; do not weaken the
-- result validator or convert malformed data into an empty list.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_metadata_repairs;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_metadata_repairs(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_result jsonb;
  v_scope jsonb;
  v_role text;
  v_expected_outlet uuid;
BEGIN
  v_result:=bar_local.query_dispatch_before_metadata_repairs(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters
  );
  IF p_query NOT IN ('cashup.delegated_candidates','menu.modifiers') THEN
    RETURN v_result;
  END IF;

  v_ctx:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  v_expected_outlet:=CASE WHEN p_query='cashup.delegated_candidates'
    THEN bar_local.query_outlet(v_ctx,COALESCE(p_filters,'{}'::jsonb)) ELSE v_ctx.outlet_id END;
  v_scope:=v_result->'scope';
  IF v_result IS NULL OR jsonb_typeof(v_result)<>'object' OR jsonb_typeof(v_scope)<>'object'
    OR v_scope->>'business_id' IS DISTINCT FROM v_ctx.business_id::text
    OR v_scope->>'outlet_id' IS DISTINCT FROM v_expected_outlet::text
    OR v_scope->>'actor_staff_id' IS DISTINCT FROM v_ctx.staff_id::text
    OR v_scope->>'device_id' IS DISTINCT FROM v_ctx.device_id::text THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='The local query returned invalid authenticated scope metadata.';
  END IF;
  -- Repair only an omitted role projection. An explicit JSON null, number,
  -- array or object is a malformed response and must remain a hard failure.
  IF v_scope ? 'role' AND jsonb_typeof(v_scope->'role') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='The local query returned an invalid authenticated role projection.';
  END IF;
  v_role:=v_scope->>'role';
  IF v_role IS NULL AND p_query='cashup.delegated_candidates' THEN
    v_result:=jsonb_set(v_result,'{scope,role}',to_jsonb(v_ctx.role),true);
  ELSIF v_role IS DISTINCT FROM v_ctx.role THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='The local query returned a role outside the authenticated session.';
  END IF;

  IF p_query='menu.modifiers' THEN
    IF v_result->'data' IS NULL OR jsonb_typeof(v_result->'data')<>'object'
      OR v_result->>'complete' IS DISTINCT FROM 'true'
      OR v_result->'unavailable' IS NULL OR jsonb_typeof(v_result->'unavailable')<>'array'
      OR jsonb_typeof(v_result->'snapshot_watermark') IS DISTINCT FROM 'number'
      OR (v_result->>'snapshot_watermark') !~ '^(0|[1-9][0-9]*)$'
      OR (v_result->>'snapshot_watermark')::numeric>9007199254740991 THEN
      RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='The local menu configuration query returned incomplete metadata.';
    END IF;
    IF v_result ? 'pagination' THEN
      IF jsonb_typeof(v_result->'pagination')<>'object'
        OR v_result->'pagination'->>'has_more' IS DISTINCT FROM 'false'
        OR (v_result->'pagination' ? 'next_cursor'
          AND jsonb_typeof(v_result->'pagination'->'next_cursor') IS DISTINCT FROM 'null') THEN
        RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='The local menu configuration query returned invalid pagination metadata.';
      END IF;
    ELSE
      -- This endpoint returns a complete configuration snapshot, never a page.
      -- Add only the known-complete response envelope; malformed existing
      -- pagination is rejected instead of normalized to a success value.
      v_result:=jsonb_set(v_result,'{pagination}',jsonb_build_object('next_cursor',NULL,'has_more',false),true);
    END IF;
  END IF;
  RETURN v_result;
END;
$$;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
