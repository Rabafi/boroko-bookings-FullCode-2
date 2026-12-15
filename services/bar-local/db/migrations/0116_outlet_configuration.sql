-- Authoritative local outlet configuration. Only a business-scoped manager with
-- both settings and POS reporting rights and the multi-outlet entitlement can
-- add or edit an outlet. Edits are version-checked and audited; no cross-outlet
-- profit estimate is invented by the authority.

ALTER TABLE bar_local.outlets
  ADD COLUMN IF NOT EXISTS type text NOT NULL DEFAULT 'restaurant'
    CHECK (type IN ('restaurant','bar','beverage','pool','spa','mini_mart','gift_shop','room_service','accommodation','food','other')),
  ADD COLUMN IF NOT EXISTS cash_model text NOT NULL DEFAULT 'personal_bank'
    CHECK (cash_model IN ('personal_bank','shared_drawer')),
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES bar_local.staff(id),
  ADD COLUMN IF NOT EXISTS updated_by uuid REFERENCES bar_local.staff(id),
  ADD COLUMN IF NOT EXISTS create_operation_id uuid UNIQUE REFERENCES bar_local.operations(operation_id),
  ADD COLUMN IF NOT EXISTS updated_operation_id uuid REFERENCES bar_local.operations(operation_id),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE bar_local.outlets OWNER TO bar_local_migrator;

INSERT INTO bar_local.runtime_function_allowlist(function_name)
  VALUES ('cmd_outlet_upsert') ON CONFLICT DO NOTHING;

CREATE FUNCTION bar_local.cmd_outlet_upsert(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_outlet_id uuid := NULLIF(v_payload->>'outlet_id', '')::uuid;
  v_outlet bar_local.outlets%ROWTYPE;
  v_code text := lower(btrim(COALESCE(v_payload->>'code', '')));
  v_name text := btrim(COALESCE(v_payload->>'name', ''));
  v_type text := COALESCE(v_payload->>'type', 'restaurant');
  v_cash_model text := COALESCE(v_payload->>'cash_model', 'personal_bank');
  v_active boolean := COALESCE((v_payload->>'active')::boolean, true);
  v_result jsonb;
  v_before jsonb;
  v_code_error text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'settings.manage');
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.reports');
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
    IF length(v_name) < 1 OR length(v_name) > 120 OR v_code !~ '^[a-z0-9][a-z0-9._-]{0,31}$'
       OR v_type NOT IN ('restaurant','bar','beverage','pool','spa','mini_mart','gift_shop','room_service','accommodation','food','other')
       OR v_cash_model NOT IN ('personal_bank','shared_drawer') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED',
        'Enter an outlet name, a short code, a supported type and a cash-counting model.');
    END IF;
    IF v_outlet_id IS NOT NULL THEN
      SELECT * INTO v_outlet FROM bar_local.outlets
       WHERE id = v_outlet_id AND business_id = v_ctx.business_id FOR UPDATE;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('OUTLET_NOT_FOUND', 'The outlet was not found in this local business.');
      END IF;
      IF v_outlet.version <> (v_payload->>'expected_version')::integer THEN
        PERFORM bar_local.raise_business('OUTLET_VERSION_CONFLICT', 'The outlet changed. Refresh before saving again.');
      END IF;
      IF EXISTS (SELECT 1 FROM bar_local.outlets WHERE business_id = v_ctx.business_id
          AND lower(code) = v_code AND id <> v_outlet_id) THEN
        PERFORM bar_local.raise_business('DUPLICATE_RECORD', 'Another outlet in this business already uses that code.');
      END IF;
      v_before := to_jsonb(v_outlet);
      UPDATE bar_local.outlets
         SET name = v_name, code = v_code, type = v_type, cash_model = v_cash_model,
             active = v_active, version = version + 1, updated_by = v_ctx.staff_id,
             updated_operation_id = (p_envelope->>'operation_id')::uuid, updated_at = now()
       WHERE id = v_outlet_id
       RETURNING * INTO v_outlet;
    ELSE
      IF NULLIF(v_payload->>'expected_version', '') IS NOT NULL THEN
        PERFORM bar_local.raise_business('OUTLET_VERSION_CONFLICT', 'No outlet exists for the expected version. Refresh before saving again.');
      END IF;
      IF EXISTS (SELECT 1 FROM bar_local.outlets WHERE business_id = v_ctx.business_id AND lower(code) = v_code) THEN
        PERFORM bar_local.raise_business('DUPLICATE_RECORD', 'Another outlet in this business already uses that code.');
      END IF;
      INSERT INTO bar_local.outlets(id, business_id, name, code, type, cash_model, active,
        created_by, updated_by, create_operation_id)
        VALUES(COALESCE(v_outlet_id, gen_random_uuid()), v_ctx.business_id, v_name, v_code,
          v_type, v_cash_model, v_active, v_ctx.staff_id, v_ctx.staff_id, (p_envelope->>'operation_id')::uuid)
        RETURNING * INTO v_outlet;
      v_before := NULL;
    END IF;
    v_result := jsonb_build_object('id', v_outlet.id, 'name', v_outlet.name, 'code', v_outlet.code,
      'type', v_outlet.type, 'cash_model', v_outlet.cash_model, 'active', v_outlet.active,
      'version', v_outlet.version, 'is_current', v_outlet.id = v_ctx.outlet_id);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'outlet.upsert', (p_envelope->>'operation_id')::uuid, v_before, v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'outlet.upsert', 'payload', v_result)),
      bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN unique_violation THEN
    v_code_error := 'DUPLICATE_RECORD';
    v_message := 'Another outlet in this business already uses that code.';
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code_error, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code_error = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code_error, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_outlet_upsert(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_outlet_upsert(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_outlet_upsert(text,uuid,jsonb,text,text) TO bar_local_runtime;

-- outlets.admin_list: complete business-scoped configuration projection.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_outlet_admin;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_outlet_admin(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint,
  p_query text, p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_data jsonb;
  v_watermark bigint;
BEGIN
  IF p_query IS DISTINCT FROM 'outlets.admin_list' THEN
    RETURN bar_local.query_dispatch_before_outlet_admin(
      p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
  END IF;
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'settings.manage');
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.reports');
  PERFORM bar_local.assert_feature('bar_growth_multi_outlet');
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', o.id, 'name', o.name, 'code', o.code, 'type', o.type,
      'cash_model', o.cash_model, 'active', o.active, 'version', o.version,
      'is_current', o.id = v_ctx.outlet_id) ORDER BY o.active DESC, o.code, o.id), '[]'::jsonb)
    INTO v_data
    FROM bar_local.outlets o
   WHERE o.business_id = v_ctx.business_id;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  RETURN jsonb_build_object('data', v_data, 'complete', true, 'unavailable', '[]'::jsonb,
    'pagination', jsonb_build_object('next_cursor', NULL, 'has_more', false),
    'snapshot_watermark', COALESCE(v_watermark, 0),
    'scope', jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_ctx.outlet_id,
      'actor_staff_id', v_ctx.staff_id, 'role', v_ctx.role, 'device_id', v_ctx.device_id),
    'as_of', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
