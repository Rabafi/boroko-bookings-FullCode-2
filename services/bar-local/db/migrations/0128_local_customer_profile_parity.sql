-- Restore the original customer-profile editing controls in local Bar mode.
-- Notes and consent remain local to the Bar business and are never sent to a
-- hosted Restaurant/CRM service by this command.
ALTER TABLE bar_local.customers
  ADD COLUMN IF NOT EXISTS notes text,
  ADD COLUMN IF NOT EXISTS marketing_opt_in boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $customer_profile_notes_check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'bar_local.customers'::regclass
      AND conname = 'customers_notes_length_check'
  ) THEN
    ALTER TABLE bar_local.customers
      ADD CONSTRAINT customers_notes_length_check CHECK (notes IS NULL OR length(notes) <= 2000);
  END IF;
END
$customer_profile_notes_check$;

-- Keep the original customer.create operation idempotent while storing the
-- same notes and explicit-consent fields used by the existing edit form.
CREATE OR REPLACE FUNCTION bar_local.cmd_customer_create(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_id uuid;
  v_result jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'customers.manage');
  PERFORM bar_local.assert_feature('bar_growth_multi_outlet');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true,
        'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    INSERT INTO bar_local.customers (business_id, name, phone, email, credit_limit, notes, marketing_opt_in)
    VALUES (v_ctx.business_id, btrim(v_payload->>'name'), NULLIF(btrim(v_payload->>'phone'), ''),
      NULLIF(btrim(v_payload->>'email'), ''), COALESCE((v_payload->>'credit_limit')::numeric, 0),
      NULLIF(btrim(v_payload->>'notes'), ''), COALESCE((v_payload->>'marketing_opt_in')::boolean, false))
    RETURNING id INTO v_id;
    v_result := jsonb_build_object('customer_id', v_id, 'version', 1,
      'marketing_opt_in', COALESCE((v_payload->>'marketing_opt_in')::boolean, false));
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'customer.created', (p_envelope->>'operation_id')::uuid, NULL, v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result, jsonb_build_array(jsonb_build_object('event_type', 'customer.created', 'payload', v_result)),
      bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_customer_create(text, uuid, jsonb, text, text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_customer_create(text, uuid, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_customer_create(text, uuid, jsonb, text, text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_customer_create') ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION bar_local.cmd_customer_profile_update(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_customer bar_local.customers%ROWTYPE;
  v_before jsonb;
  v_result jsonb;
  v_changed text[];
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'customers.manage');
  PERFORM bar_local.assert_feature('bar_growth_multi_outlet');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true,
        'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    SELECT * INTO v_customer FROM bar_local.customers
     WHERE id = (v_payload->>'customer_id')::uuid AND business_id = v_ctx.business_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('CUSTOMER_NOT_FOUND', 'The customer account is not available in this Bar business.');
    END IF;
    IF v_customer.version <> (v_payload->>'expected_version')::integer THEN
      PERFORM bar_local.raise_business('CUSTOMER_VERSION_CONFLICT', 'The customer record changed. Refresh it and review the saved details before editing again.');
    END IF;

    v_changed := array_remove(ARRAY[
      CASE WHEN v_customer.name IS DISTINCT FROM v_payload->>'name' THEN 'name' END,
      CASE WHEN v_customer.phone IS DISTINCT FROM NULLIF(v_payload->>'phone', '') THEN 'phone' END,
      CASE WHEN v_customer.email IS DISTINCT FROM NULLIF(v_payload->>'email', '') THEN 'email' END,
      CASE WHEN v_customer.notes IS DISTINCT FROM NULLIF(v_payload->>'notes', '') THEN 'notes' END,
      CASE WHEN v_customer.marketing_opt_in IS DISTINCT FROM (v_payload->>'marketing_opt_in')::boolean THEN 'marketing_opt_in' END
    ], NULL);
    v_before := jsonb_build_object('customer_id', v_customer.id, 'version', v_customer.version,
      'changed_fields', to_jsonb(v_changed), 'marketing_opt_in', v_customer.marketing_opt_in);

    UPDATE bar_local.customers
       SET name = btrim(v_payload->>'name'),
           phone = NULLIF(btrim(v_payload->>'phone'), ''),
           email = NULLIF(btrim(v_payload->>'email'), ''),
           notes = NULLIF(btrim(v_payload->>'notes'), ''),
           marketing_opt_in = (v_payload->>'marketing_opt_in')::boolean,
           version = version + 1,
           updated_at = now()
     WHERE id = v_customer.id AND business_id = v_ctx.business_id
     RETURNING * INTO v_customer;

    v_result := jsonb_build_object('customer_id', v_customer.id, 'version', v_customer.version,
      'changed_fields', to_jsonb(v_changed), 'marketing_opt_in', v_customer.marketing_opt_in);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'customer.profile.updated', (p_envelope->>'operation_id')::uuid, v_before, v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'customer.profile.updated', 'payload', v_result)),
      bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_customer_profile_update(text, uuid, jsonb, text, text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_customer_profile_update(text, uuid, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_customer_profile_update(text, uuid, jsonb, text, text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_customer_profile_update') ON CONFLICT DO NOTHING;

-- Keep all other reads on the current dispatch chain and make customers.list
-- cursor ordering agree with its UUID continuation token.
ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb)
  RENAME TO query_dispatch_before_customer_profile;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_customer_profile(text, uuid, uuid, bigint, text, jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  f jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_limit integer;
  v_data jsonb := '[]'::jsonb;
  v_more boolean := false;
  v_next text;
  v_watermark bigint;
  v_scope jsonb;
  v_as_of text;
  v_cursor uuid;
BEGIN
  IF p_query <> 'customers.list' THEN
    RETURN bar_local.query_dispatch_before_customer_profile(
      p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
  END IF;

  c := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities, 'customers.manage');
  PERFORM bar_local.assert_feature('bar_growth_multi_outlet');
  v_cursor := NULLIF(f->>'cursor', '')::uuid;
  v_limit := bar_local.query_limit(f);
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope := jsonb_build_object('business_id', c.business_id, 'outlet_id', c.outlet_id,
    'actor_staff_id', c.staff_id, 'role', c.role, 'device_id', c.device_id);

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.customer_id), '[]'::jsonb) INTO v_data
  FROM (
    SELECT cst.id AS customer_id, cst.name, cst.phone, cst.email,
      cst.notes, cst.marketing_opt_in, cst.credit_limit, cst.status, cst.version,
      COALESCE((SELECT round(sum(cl.delta), 2) FROM bar_local.credit_ledger cl
        WHERE cl.customer_id = cst.id), 0)::text AS outstanding,
      COALESCE(history.total_visits, 0)::integer AS total_visits,
      COALESCE(history.total_spent, 0)::text AS total_spent,
      loyalty.points_balance AS loyalty_points
    FROM bar_local.customers cst
    LEFT JOIN LATERAL (
      SELECT count(*) FILTER (WHERE s.original_sale_id IS NULL AND s.status <> 'voided') AS total_visits,
        round(COALESCE(sum(s.total), 0), 2) AS total_spent
      FROM bar_local.sales s
      LEFT JOIN bar_local.sales original ON original.id = s.original_sale_id
        AND original.business_id = cst.business_id AND original.customer_id = cst.id
      WHERE s.business_id = cst.business_id AND s.customer_id = cst.id
        AND ((s.original_sale_id IS NULL AND s.status <> 'voided')
          OR (s.original_sale_id IS NOT NULL AND original.status <> 'voided'))
    ) history ON true
    LEFT JOIN bar_local.loyalty_accounts loyalty
      ON loyalty.business_id = cst.business_id AND loyalty.customer_id = cst.id
    WHERE cst.business_id = c.business_id
      AND (NULLIF(f->>'search', '') IS NULL OR cst.name ILIKE '%' || f->>'search' || '%'
        OR COALESCE(cst.phone, '') ILIKE '%' || f->>'search' || '%'
        OR COALESCE(cst.email, '') ILIKE '%' || f->>'search' || '%')
      AND (v_cursor IS NULL OR cst.id > v_cursor)
    ORDER BY cst.id LIMIT v_limit + 1
  ) x;

  IF jsonb_array_length(v_data) > v_limit THEN
    v_data := v_data - v_limit;
    v_more := true;
    v_next := v_data->-1->>'customer_id';
  END IF;
  RETURN jsonb_build_object('data', v_data, 'pagination', jsonb_build_object('has_more', v_more, 'next_cursor', v_next),
    'snapshot_watermark', COALESCE(v_watermark, 0), 'scope', v_scope, 'as_of', v_as_of,
    'complete', true, 'unavailable', '[]'::jsonb);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) TO bar_local_runtime;
