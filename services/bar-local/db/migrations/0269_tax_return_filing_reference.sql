-- A5: local tax filing-reference record. A prepared working paper can
-- carry the operator-recorded external filing reference (who filed, what
-- reference the authority issued, when it was recorded here). This is
-- local evidence only: statutory_submission stays 'external_required'
-- and nothing here claims the authority accepted a submission.
-- One reference per return: a second recording is refused (the original
-- evidence is never overwritten); revision is optimistic-locked.
ALTER TABLE bar_local.tax_return_periods
  ADD COLUMN IF NOT EXISTS filing_reference text,
  ADD COLUMN IF NOT EXISTS filed_by uuid REFERENCES bar_local.staff(id),
  ADD COLUMN IF NOT EXISTS filed_at timestamptz;

CREATE OR REPLACE FUNCTION bar_local.cmd_tax_return_record_filing(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_return_id uuid := NULLIF(v_payload->>'return_id', '')::uuid;
  v_reference text := btrim(COALESCE(v_payload->>'filing_reference', ''));
  v_expected_revision integer := NULLIF(v_payload->>'expected_revision', '')::integer;
  v_row bar_local.tax_return_periods%ROWTYPE;
  v_filed_at timestamptz;
  v_before jsonb;
  v_result jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'accounting.manage');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  IF v_claim.operation_status = 'refused' THEN
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF v_return_id IS NULL OR v_reference = '' OR length(v_reference) > 120 OR v_expected_revision IS NULL OR v_expected_revision < 1 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A tax return, filing reference and expected revision are required.');
    END IF;
    SELECT * INTO v_row FROM bar_local.tax_return_periods
     WHERE id = v_return_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'That tax return draft does not exist in this outlet. Refresh the working papers.');
    END IF;
    IF v_row.filing_reference IS NOT NULL THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A filing reference is already recorded for this return. The original evidence is preserved; it cannot be replaced here.');
    END IF;
    IF v_row.revision <> v_expected_revision THEN
      PERFORM bar_local.raise_business('VERSION_CONFLICT', 'This tax return changed since it was loaded. Refresh the working papers before recording the filing reference.');
    END IF;
    v_before := to_jsonb(v_row);
    v_filed_at := now();
    UPDATE bar_local.tax_return_periods
       SET filing_reference = v_reference, filed_by = v_ctx.staff_id, filed_at = v_filed_at,
           revision = revision + 1, operation_id = (p_envelope->>'operation_id')::uuid, updated_at = v_filed_at
     WHERE id = v_row.id;
    v_result := jsonb_build_object(
      'tax_return_id', v_row.id,
      'period', v_row.period,
      'status', v_row.status,
      'statutory_submission', v_row.statutory_submission,
      'filing_reference', v_reference,
      'filed_by', v_ctx.staff_id,
      'filed_at', to_char(v_filed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'revision', v_expected_revision + 1
    );
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'accounting.tax.return.filing_recorded', (p_envelope->>'operation_id')::uuid, v_before, v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'accounting.tax.return.filing_recorded', 'payload', v_result)),
      bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_tax_return_record_filing(text, uuid, jsonb, text, text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_tax_return_record_filing(text, uuid, jsonb, text, text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_tax_return_record_filing(text, uuid, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_tax_return_record_filing(text, uuid, jsonb, text, text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist (function_name) VALUES ('cmd_tax_return_record_filing') ON CONFLICT DO NOTHING;
