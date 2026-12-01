-- Original General Ledger reversals in local Bar mode. A correction is always a
-- NEW sign-negated journal entry; an original posted journal is never updated.
-- The original is locked, cannot be reversed twice, and cannot be corrected in
-- a closed period. Business/outlet scope travels through the signed operation.

CREATE TABLE bar_local.journal_reversals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  original_entry_id uuid NOT NULL UNIQUE REFERENCES bar_local.journal_entries(id),
  reversal_entry_id uuid NOT NULL UNIQUE REFERENCES bar_local.journal_entries(id),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 8 AND 500),
  entry_date date NOT NULL,
  create_operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE bar_local.journal_reversals OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.journal_reversals FROM PUBLIC, bar_local_runtime;
CREATE INDEX journal_reversals_scope ON bar_local.journal_reversals(business_id, outlet_id, created_at);

INSERT INTO bar_local.runtime_function_allowlist(function_name)
  VALUES ('cmd_accounting_journal_reverse') ON CONFLICT DO NOTHING;

CREATE FUNCTION bar_local.cmd_accounting_journal_reverse(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_original bar_local.journal_entries%ROWTYPE;
  v_outlet uuid;
  v_reversal_period text;
  v_reason text := btrim(COALESCE(v_payload->>'reason', ''));
  v_entry_date text := COALESCE(v_payload->>'entry_date', '');
  v_entry_id uuid := (v_payload->>'entry_id')::uuid;
  v_operation_id uuid := (p_envelope->>'operation_id')::uuid;
  v_entry uuid;
  v_reversal_id uuid;
  v_line record;
  v_debits numeric(14,2) := 0;
  v_credits numeric(14,2) := 0;
  v_result jsonb;
  v_evidence jsonb;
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
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true,
        'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF v_entry_id IS NULL OR length(v_reason) < 8 OR length(v_reason) > 500
       OR v_entry_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED',
        'Choose a posted journal, a reversal date and a reason of at least eight characters.');
    END IF;
    -- Lock the original and resolve the outlet from its signed operation; the
    -- journal ledger itself has no outlet column.
    SELECT je.* INTO v_original
      FROM bar_local.journal_entries je
     WHERE je.id = v_entry_id AND je.business_id = v_ctx.business_id
     FOR UPDATE OF je;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('JOURNAL_NOT_FOUND', 'The original journal was not found in this business.');
    END IF;
    SELECT o.outlet_id INTO v_outlet FROM bar_local.operations o
     WHERE o.operation_id = v_original.operation_id;
    IF v_outlet IS DISTINCT FROM v_ctx.outlet_id THEN
      PERFORM bar_local.raise_business('JOURNAL_NOT_FOUND', 'The original journal was not posted from this outlet.');
    END IF;
    IF EXISTS (SELECT 1 FROM bar_local.journal_reversals WHERE original_entry_id = v_entry_id) THEN
      PERFORM bar_local.raise_business('JOURNAL_ALREADY_REVERSED',
        'This journal already has a reversal. The original and its correction are preserved.');
    END IF;
    v_reversal_period := to_char(v_entry_date::date, 'YYYY-MM');
    PERFORM 1 FROM bar_local.accounting_periods WHERE period = v_reversal_period FOR UPDATE;
    PERFORM bar_local.assert_period_open(v_entry_date::date);
    PERFORM bar_local.assert_period_open(v_original.entry_date);
    IF NOT EXISTS (SELECT 1 FROM bar_local.journal_lines WHERE entry_id = v_entry_id) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The original journal has no lines to reverse.');
    END IF;

    INSERT INTO bar_local.journal_entries(business_id, entry_date, period, memo, source_type, source_id, operation_id)
      VALUES(v_ctx.business_id, v_entry_date::date, v_reversal_period,
        'Reversal of ' || COALESCE(v_original.memo, v_entry_id::text) || ': ' || v_reason,
        'journal.reversal', v_entry_id, v_operation_id)
      RETURNING id INTO v_entry;

    FOR v_line IN SELECT * FROM bar_local.journal_lines WHERE entry_id = v_entry_id ORDER BY id
    LOOP
      IF v_line.debit < 0 OR v_line.credit < 0 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The original journal has an invalid line amount.');
      END IF;
      INSERT INTO bar_local.journal_lines(entry_id, account_code, debit, credit, description)
        VALUES(v_entry, v_line.account_code, v_line.credit, v_line.debit,
          'Reversal: ' || COALESCE(v_line.description, v_original.memo, 'Original journal'));
      v_debits := v_debits + v_line.credit;
      v_credits := v_credits + v_line.debit;
    END LOOP;
    IF v_debits <> v_credits OR v_debits <= 0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The sign-negated reversal did not balance.');
    END IF;

    INSERT INTO bar_local.journal_reversals(business_id, outlet_id, original_entry_id, reversal_entry_id,
      reason, entry_date, create_operation_id, created_by)
      VALUES(v_ctx.business_id, v_ctx.outlet_id, v_entry_id, v_entry,
        v_reason, v_entry_date::date, v_operation_id, v_ctx.staff_id)
      RETURNING id INTO v_reversal_id;

    v_result := jsonb_build_object('id', v_reversal_id, 'original_entry_id', v_entry_id,
      'reversal_entry_id', v_entry, 'entry_date', v_entry_date::date,
      'reason', v_reason, 'debits', v_debits, 'credits', v_credits);
    v_evidence := v_result || jsonb_build_object('original_source_type', v_original.source_type,
      'original_source_id', v_original.source_id);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'accounting.journal.reverse', v_operation_id, to_jsonb(v_original), v_evidence);
    v_result := bar_local.finish_committed(v_operation_id, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'accounting.journal.reverse', 'payload', v_evidence)),
      v_entry_date::date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal(v_operation_id, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_accounting_journal_reverse(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_journal_reverse(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_journal_reverse(text,uuid,jsonb,text,text) TO bar_local_runtime;
