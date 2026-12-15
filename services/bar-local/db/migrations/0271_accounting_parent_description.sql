-- A1: chart parent/description round-trip for the local Bar chart.
-- accounting_accounts gains parent_code (FK to the account code) and a
-- bounded description. The upsert (restated from 0105 with additions)
-- validates parent existence, same-type hierarchy, self-parent and
-- cycles under row lock; omitted parent/description keys preserve the
-- stored values on update, explicit null clears them. Optimistic
-- expected_version and posted-type protection are unchanged.

ALTER TABLE bar_local.accounting_accounts
  ADD COLUMN IF NOT EXISTS parent_code text REFERENCES bar_local.accounting_accounts(code) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS description text CHECK (description IS NULL OR char_length(description) <= 500);

CREATE OR REPLACE FUNCTION bar_local.cmd_accounting_account_upsert(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_existing bar_local.accounting_accounts%ROWTYPE;
  v_exists boolean;
  v_code text := trim(v_payload->>'code');
  v_name text := trim(v_payload->>'name');
  v_type text := v_payload->>'type';
  v_active boolean := COALESCE((v_payload->>'active')::boolean, true);
  v_has_classification boolean := v_payload ? 'cash_flow_classification';
  v_classification text := NULLIF(v_payload->>'cash_flow_classification', '');
  v_next_classification text;
  v_parent_code text := NULLIF(trim(v_payload->>'parent_code'), '');
  v_has_parent boolean := v_payload ? 'parent_code';
  v_description text := NULLIF(trim(v_payload->>'description'), '');
  v_has_description boolean := v_payload ? 'description';
  v_parent record;
  v_cursor text;
  v_depth integer;
  v_before jsonb;
  v_account jsonb;
  v_code_error text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'accounting.manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    PERFORM bar_local.assert_feature('bar_accounting_workforce');
    IF v_code IS NULL OR v_code !~ '^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'An account code must be 1-32 letters, digits, dots or hyphens.');
    END IF;
    IF v_name IS NULL OR length(v_name) < 1 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'An account name is required.');
    END IF;
    IF v_type NOT IN ('asset', 'liability', 'equity', 'revenue', 'expense') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The account type is not valid.');
    END IF;
    IF v_has_classification AND v_classification IS NOT NULL
       AND v_classification NOT IN ('cash','operating','investing','financing') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The cash-flow classification is not valid.');
    END IF;
    -- A1 parent validation: exists, same type, no self-parent, no cycle.
    IF v_has_parent AND v_parent_code IS NOT NULL THEN
      IF v_parent_code = v_code THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'An account cannot be its own parent.');
      END IF;
      SELECT * INTO v_parent FROM bar_local.accounting_accounts WHERE code = v_parent_code;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The parent account does not exist in this chart. Refresh and choose again.');
      END IF;
      IF v_parent.type <> v_type THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A parent account must have the same type as its child account.');
      END IF;
      v_cursor := v_parent_code;
      v_depth := 0;
      WHILE v_cursor IS NOT NULL AND v_depth < 100 LOOP
        IF v_cursor = v_code THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED', 'That parent would create a cycle in the chart hierarchy.');
        END IF;
        SELECT parent_code INTO v_cursor FROM bar_local.accounting_accounts WHERE code = v_cursor;
        v_depth := v_depth + 1;
      END LOOP;
      IF v_depth >= 100 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The parent chain is too deep to verify safely.');
      END IF;
    END IF;
    SELECT * INTO v_existing FROM bar_local.accounting_accounts WHERE code = v_code FOR UPDATE;
    v_exists := FOUND;
    IF v_exists THEN
      IF NULLIF(v_payload->>'expected_version', '') IS NULL THEN
        PERFORM bar_local.raise_business('DUPLICATE_RECORD', 'An account with this code already exists. Supply its expected version to update it.');
      END IF;
      IF v_existing.version <> (v_payload->>'expected_version')::integer THEN
        PERFORM bar_local.raise_business('ACCOUNT_VERSION_CONFLICT', 'The account changed since it was loaded. Refresh and try again.');
      END IF;
      IF v_type <> v_existing.type AND EXISTS (
        SELECT 1 FROM bar_local.journal_lines WHERE account_code = v_existing.code
      ) THEN
        PERFORM bar_local.raise_business('ACCOUNT_IN_USE', 'The account has posted journals; its financial type cannot be changed.');
      END IF;
      v_next_classification := CASE WHEN v_has_classification THEN v_classification ELSE v_existing.cash_flow_classification END;
      IF v_next_classification = 'cash' AND v_type <> 'asset' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Only an asset account can be classified as cash.');
      END IF;
      v_before := to_jsonb(v_existing);
      UPDATE bar_local.accounting_accounts
         SET name = v_name, type = v_type, active = v_active,
             parent_code = CASE WHEN v_has_parent THEN v_parent_code ELSE parent_code END,
             description = CASE WHEN v_has_description THEN v_description ELSE description END,
             cash_flow_classification = v_next_classification,
             version = version + 1, updated_by = v_ctx.staff_id, updated_at = now()
       WHERE code = v_existing.code
       RETURNING to_jsonb(accounting_accounts.*) INTO v_account;
    ELSE
      IF NULLIF(v_payload->>'expected_version', '') IS NOT NULL THEN
        PERFORM bar_local.raise_business('ACCOUNT_VERSION_CONFLICT', 'No account exists for the expected version. Refresh and try again.');
      END IF;
      IF v_classification = 'cash' AND v_type <> 'asset' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Only an asset account can be classified as cash.');
      END IF;
      INSERT INTO bar_local.accounting_accounts (code, name, type, active, parent_code, description, cash_flow_classification, created_by, updated_by)
      VALUES (v_code, v_name, v_type, v_active, v_parent_code, v_description, v_classification, v_ctx.staff_id, v_ctx.staff_id)
      RETURNING to_jsonb(accounting_accounts.*) INTO v_account;
      v_before := NULL;
    END IF;
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      CASE WHEN v_exists THEN 'accounting.account.updated' ELSE 'accounting.account.created' END,
      (p_envelope->>'operation_id')::uuid, v_before, v_account);
    v_account := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_account, v_account,
      jsonb_build_array(jsonb_build_object(
        'event_type', CASE WHEN v_exists THEN 'accounting.account.updated' ELSE 'accounting.account.created' END,
        'payload', v_account)),
      bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_account, 'result', v_account);
  EXCEPTION
    WHEN unique_violation THEN
      v_code_error := 'DUPLICATE_RECORD';
      v_message := 'An account with this code already exists.';
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code_error, v_message);
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code_error = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code_error, v_message);
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_accounting_account_upsert(text, uuid, jsonb, text, text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_accounting_account_upsert(text, uuid, jsonb, text, text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_account_upsert(text, uuid, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_account_upsert(text, uuid, jsonb, text, text) TO bar_local_runtime;

-- Enrich the accounts-list read with parent_code/description (the base
-- 0016 query selects explicit columns). Same wrapper pattern as 0105.
ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb)
  RENAME TO query_dispatch_before_account_parent;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_account_parent(text, uuid, uuid, bigint, text, jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint,
  p_query text, p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_result jsonb;
  v_data jsonb;
BEGIN
  v_result := bar_local.query_dispatch_before_account_parent(
    p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters
  );
  IF p_query IS DISTINCT FROM 'accounting.accounts.list' OR v_result IS NULL THEN
    RETURN v_result;
  END IF;
  SELECT COALESCE(jsonb_agg(
      item.value || jsonb_build_object('parent_code', aa.parent_code, 'description', aa.description)
      ORDER BY item.ordinality), '[]'::jsonb)
    INTO v_data
    FROM jsonb_array_elements(COALESCE(v_result->'data', '[]'::jsonb)) WITH ORDINALITY AS item(value, ordinality)
    LEFT JOIN bar_local.accounting_accounts aa
      ON aa.code = COALESCE(item.value->>'account_code', item.value->>'code');
  RETURN jsonb_set(v_result, '{data}', v_data, true);
END;
$$;

ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) TO bar_local_runtime;
