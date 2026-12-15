-- Bank import hardening (B1/B2/F19/F20): the CSV import path now submits a
-- frozen evidence envelope (statement digest, display file name, opening and
-- closing balances, and per-row debit/credit/balance_after) that is
-- certified inside the same locked transaction that deduplicates rows:
-- per-account advisory lock + locked account row, exact-repeat lines only
-- are skipped, any conflicting date+reference refuses atomically, and the
-- receipt carries imported/skipped counts and exact amounts so clients can
-- validate them against the reviewed statement. Legacy line-only payloads
-- (manual entry surfaces, queued operations) keep working unchanged and
-- gain the same amount fields in the receipt. Evidence payloads also record
-- an immutable bank_statement_imports header row.
CREATE OR REPLACE FUNCTION bar_local.cmd_bank_statement_import(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_account bar_local.bank_accounts%ROWTYPE;
  v_line jsonb;
  v_existing bar_local.bank_statement_lines%ROWTYPE;
  v_result jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
  v_evidence boolean := false;
  v_hash text;
  v_file_name text;
  v_opening numeric(14,2);
  v_closing numeric(14,2);
  v_refs text[] := '{}';
  v_dates date[] := '{}';
  v_amounts numeric(14,2)[] := '{}';
  v_descs text[] := '{}';
  v_debits numeric(14,2)[] := '{}';
  v_credits numeric(14,2)[] := '{}';
  v_balances numeric(14,2)[] := '{}';
  v_seen text[] := '{}';
  v_ref text;
  v_date_text text;
  v_date date;
  v_amount_text text;
  v_amount numeric(14,2);
  v_description text;
  v_debit numeric(14,2);
  v_credit numeric(14,2);
  v_balance numeric(14,2);
  v_line_evidence boolean;
  v_key text;
  v_idx integer;
  v_count integer;
  v_rising boolean := true;
  v_falling boolean := true;
  v_direction text := 'ascending';
  v_expected numeric(14,2);
  v_derived_opening numeric(14,2);
  v_derived_closing numeric(14,2);
  v_min_date date;
  v_max_date date;
  v_debit_total numeric(14,2) := 0;
  v_credit_total numeric(14,2) := 0;
  v_imported integer := 0;
  v_skipped integer := 0;
  v_imported_amount numeric(14,2) := 0;
  v_skipped_amount numeric(14,2) := 0;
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
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    SELECT * INTO v_account FROM bar_local.bank_accounts
     WHERE id = (v_payload->>'bank_account_id')::uuid
       AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('BANK_ACCOUNT_NOT_FOUND', 'The bank account could not be found in this outlet.');
    END IF;
    IF NOT v_account.active THEN
      PERFORM bar_local.raise_business('BANK_ACCOUNT_INACTIVE', 'Statement lines cannot be imported into an inactive bank account.');
    END IF;
    IF COALESCE(jsonb_typeof(v_payload->'lines'), '') <> 'array' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Statement lines must be an array.');
    END IF;
    v_count := jsonb_array_length(v_payload->'lines');
    IF v_count = 0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'At least one statement line is required.');
    END IF;
    IF v_count > 1000 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A statement import supports at most 1000 lines until an atomic multi-part import exists.');
    END IF;
    v_evidence := (v_payload ? 'statement_hash') OR (v_payload ? 'file_name')
      OR (v_payload ? 'opening_balance') OR (v_payload ? 'closing_balance');
    IF v_evidence THEN
      IF NOT ((v_payload ? 'statement_hash') AND (v_payload ? 'file_name')
          AND (v_payload ? 'opening_balance') AND (v_payload ? 'closing_balance')) THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED',
          'Statement evidence needs a statement hash, file name, opening balance and closing balance together.');
      END IF;
      v_hash := lower(btrim(COALESCE(v_payload->>'statement_hash', '')));
      v_file_name := btrim(COALESCE(v_payload->>'file_name', ''));
      IF v_hash !~ '^[0-9a-f]{64}$' OR length(v_file_name) NOT BETWEEN 1 AND 240
         OR COALESCE(v_payload->>'opening_balance', '') !~ '^-?[0-9]{1,12}(\.[0-9]{1,2})?$'
         OR COALESCE(v_payload->>'closing_balance', '') !~ '^-?[0-9]{1,12}(\.[0-9]{1,2})?$' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED',
          'Statement evidence needs a SHA-256 statement hash, a file name and exact opening/closing balances.');
      END IF;
      v_opening := (v_payload->>'opening_balance')::numeric(14,2);
      v_closing := (v_payload->>'closing_balance')::numeric(14,2);
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('bank_statement:' || v_account.id::text, 0));
    FOR v_idx, v_line IN SELECT ordinality::integer, value FROM jsonb_array_elements(v_payload->'lines') WITH ORDINALITY AS rows(value, ordinality) ORDER BY ordinality
    LOOP
      v_ref := trim(COALESCE(v_line->>'external_ref', ''));
      v_date_text := COALESCE(v_line->>'statement_date', '');
      v_amount_text := COALESCE(v_line->>'amount', '');
      IF length(v_ref) < 1 OR length(v_ref) > 120 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', format('Statement line %s needs an external reference of 1-120 characters; reference-free imports are refused.', v_idx));
      END IF;
      IF v_date_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', format('Statement line %s needs a statement date as YYYY-MM-DD.', v_idx));
      END IF;
      BEGIN
        v_date := v_date_text::date;
      EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', format('Statement line %s date %s is not a real calendar date.', v_idx, v_date_text));
      END;
      IF v_date::text <> v_date_text THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', format('Statement line %s date %s is not a real calendar date.', v_idx, v_date_text));
      END IF;
      IF v_amount_text !~ '^-?[0-9]{1,12}(\.[0-9]{1,2})?$' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', format('Statement line %s amount must be an exact decimal with at most two decimals.', v_idx));
      END IF;
      v_amount := v_amount_text::numeric(14,2);
      IF v_amount = 0 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', format('Statement line %s needs a non-zero amount.', v_idx));
      END IF;
      v_line_evidence := (v_line ? 'debit') OR (v_line ? 'credit') OR (v_line ? 'balance_after');
      IF v_evidence AND NOT v_line_evidence THEN
        PERFORM bar_local.raise_business('BANK_IMPORT_EVIDENCE_INVALID',
          format('Statement line %s is missing debit, credit and balance_after evidence.', v_idx));
      END IF;
      IF v_line_evidence AND NOT v_evidence THEN
        PERFORM bar_local.raise_business('BANK_IMPORT_EVIDENCE_INVALID',
          format('Statement line %s debit/credit evidence requires the statement hash, file name and opening/closing balances.', v_idx));
      END IF;
      v_debit := 0;
      v_credit := 0;
      v_balance := NULL;
      v_description := NULLIF(v_line->>'description', '');
      IF v_line_evidence THEN
        IF NOT ((v_line ? 'debit') AND (v_line ? 'credit') AND (v_line ? 'balance_after')) THEN
          PERFORM bar_local.raise_business('BANK_IMPORT_EVIDENCE_INVALID',
            format('Statement line %s debit, credit and balance_after must be supplied together.', v_idx));
        END IF;
        IF COALESCE(v_line->>'debit', '') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
           OR COALESCE(v_line->>'credit', '') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
           OR COALESCE(v_line->>'balance_after', '') !~ '^-?[0-9]{1,12}(\.[0-9]{1,2})?$' THEN
          PERFORM bar_local.raise_business('BANK_IMPORT_EVIDENCE_INVALID',
            format('Statement line %s debit/credit must be non-negative exact decimals and balance_after an exact decimal.', v_idx));
        END IF;
        v_debit := (v_line->>'debit')::numeric(14,2);
        v_credit := (v_line->>'credit')::numeric(14,2);
        v_balance := (v_line->>'balance_after')::numeric(14,2);
        IF NOT ((v_debit > 0 AND v_credit = 0) OR (v_credit > 0 AND v_debit = 0)) THEN
          PERFORM bar_local.raise_business('BANK_IMPORT_EVIDENCE_INVALID',
            format('Statement line %s must have exactly one positive side (debit or credit).', v_idx));
        END IF;
        IF v_amount <> v_credit - v_debit THEN
          PERFORM bar_local.raise_business('BANK_IMPORT_EVIDENCE_INVALID',
            format('Statement line %s amount does not equal credit minus debit.', v_idx));
        END IF;
        v_description := NULLIF(btrim(COALESCE(v_line->>'description', '')), '');
        IF v_description IS NULL OR length(v_description) > 500 THEN
          PERFORM bar_local.raise_business('BANK_IMPORT_EVIDENCE_INVALID',
            format('Statement line %s needs a description of 1-500 characters.', v_idx));
        END IF;
      END IF;
      v_key := v_date::text || '|' || v_ref;
      IF v_key = ANY (v_seen) THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED',
          format('Duplicate statement date and reference inside this import at line %s. Two genuine fees need distinct bank references.', v_idx));
      END IF;
      v_seen := array_append(v_seen, v_key);
      IF v_idx > 1 THEN
        IF v_date > v_dates[v_idx - 1] THEN v_falling := false; END IF;
        IF v_date < v_dates[v_idx - 1] THEN v_rising := false; END IF;
      END IF;
      v_refs := array_append(v_refs, v_ref);
      v_dates := array_append(v_dates, v_date);
      v_amounts := array_append(v_amounts, v_amount);
      v_descs := array_append(v_descs, v_description);
      v_debits := array_append(v_debits, v_debit);
      v_credits := array_append(v_credits, v_credit);
      v_balances := array_append(v_balances, v_balance);
      IF v_min_date IS NULL OR v_date < v_min_date THEN v_min_date := v_date; END IF;
      IF v_max_date IS NULL OR v_date > v_max_date THEN v_max_date := v_date; END IF;
      v_debit_total := v_debit_total + v_debits[v_idx];
      v_credit_total := v_credit_total + v_credits[v_idx];
    END LOOP;
    IF v_evidence THEN
      IF NOT v_rising AND NOT v_falling THEN
        PERFORM bar_local.raise_business('BANK_IMPORT_EVIDENCE_INVALID',
          'Statement dates change direction; rows must be in one consistent order.');
      END IF;
      v_direction := CASE WHEN v_falling AND NOT v_rising THEN 'descending' ELSE 'ascending' END;
      FOR v_idx IN 2 .. v_count LOOP
        v_expected := CASE WHEN v_direction = 'ascending'
          THEN v_balances[v_idx - 1] + v_amounts[v_idx]
          ELSE v_balances[v_idx - 1] - v_amounts[v_idx - 1] END;
        IF v_expected <> v_balances[v_idx] THEN
          PERFORM bar_local.raise_business('BANK_IMPORT_EVIDENCE_INVALID',
            format('Statement line %s running balance does not reconcile: expected %s from the previous row, statement shows %s.',
              v_idx, v_expected::text, v_balances[v_idx]::text));
        END IF;
      END LOOP;
      v_derived_opening := CASE WHEN v_direction = 'ascending'
        THEN v_balances[1] - v_amounts[1]
        ELSE v_balances[v_count] - v_amounts[v_count] END;
      v_derived_closing := CASE WHEN v_direction = 'ascending'
        THEN v_balances[v_count] ELSE v_balances[1] END;
      IF v_opening <> v_derived_opening OR v_closing <> v_derived_closing THEN
        PERFORM bar_local.raise_business('BANK_IMPORT_EVIDENCE_INVALID',
          format('Statement opening/closing evidence (%s to %s) does not match the balance evidence (%s to %s).',
            v_opening::text, v_closing::text, v_derived_opening::text, v_derived_closing::text));
      END IF;
    ELSE
      v_debit_total := 0;
      v_credit_total := 0;
      FOR v_idx IN 1 .. v_count LOOP
        IF v_amounts[v_idx] < 0 THEN
          v_debit_total := v_debit_total - v_amounts[v_idx];
        ELSE
          v_credit_total := v_credit_total + v_amounts[v_idx];
        END IF;
      END LOOP;
    END IF;
    FOR v_idx IN 1 .. v_count LOOP
      SELECT * INTO v_existing FROM bar_local.bank_statement_lines
       WHERE bank_account_id = v_account.id AND statement_date = v_dates[v_idx] AND external_ref = v_refs[v_idx]
       FOR UPDATE;
      IF FOUND THEN
        IF v_existing.amount = v_amounts[v_idx] AND COALESCE(v_existing.description, '') = COALESCE(v_descs[v_idx], '') THEN
          v_skipped := v_skipped + 1;
          v_skipped_amount := v_skipped_amount + v_amounts[v_idx];
          CONTINUE;
        END IF;
        PERFORM bar_local.raise_business('BANK_STATEMENT_CONFLICT', 'A statement line with this reference and date already exists with different content. Import was not applied.');
      END IF;
      INSERT INTO bar_local.bank_statement_lines
        (bank_account_id, business_id, outlet_id, statement_date, external_ref, description, amount,
         import_operation_id, imported_by)
      VALUES
        (v_account.id, v_ctx.business_id, v_ctx.outlet_id, v_dates[v_idx], v_refs[v_idx], v_descs[v_idx], v_amounts[v_idx],
         (p_envelope->>'operation_id')::uuid, v_ctx.staff_id);
      v_imported := v_imported + 1;
      v_imported_amount := v_imported_amount + v_amounts[v_idx];
    END LOOP;
    IF v_evidence THEN
      INSERT INTO bar_local.bank_statement_imports
        (business_id, outlet_id, bank_account_id, file_name, opening_balance, closing_balance, statement_hash,
         period_start, period_end, import_operation_id, imported_by)
      VALUES
        (v_ctx.business_id, v_ctx.outlet_id, v_account.id, v_file_name, v_opening, v_closing, v_hash,
         v_min_date, v_max_date, (p_envelope->>'operation_id')::uuid, v_ctx.staff_id);
    END IF;
    v_result := jsonb_build_object(
      'bank_account_id', v_account.id,
      'imported', v_imported,
      'skipped', v_skipped,
      'line_count', v_imported + v_skipped,
      'conflicted', 0,
      'imported_amount', v_imported_amount::text,
      'skipped_amount', v_skipped_amount::text,
      'debit_total', v_debit_total::text,
      'credit_total', v_credit_total::text,
      'signed_total', (v_credit_total - v_debit_total)::text
    );
    IF v_evidence THEN
      v_result := v_result || jsonb_build_object(
        'statement_hash', v_hash,
        'file_name', v_file_name,
        'opening_balance', v_opening::text,
        'closing_balance', v_closing::text
      );
    END IF;
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'accounting.bank.statement.imported', (p_envelope->>'operation_id')::uuid, NULL, v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'accounting.bank.statement.imported', 'payload', v_result)),
      bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION
    WHEN unique_violation THEN
      v_code := 'BANK_STATEMENT_CONFLICT';
      v_message := 'A statement line with this reference and date already exists. Import was not applied.';
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_bank_statement_import(text, uuid, jsonb, text, text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_bank_statement_import(text, uuid, jsonb, text, text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_bank_statement_import(text, uuid, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_bank_statement_import(text, uuid, jsonb, text, text) TO bar_local_runtime;
