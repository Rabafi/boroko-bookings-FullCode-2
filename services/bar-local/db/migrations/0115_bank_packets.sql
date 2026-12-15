-- Local bank reconciliation packets. Statement imports retain opening/closing
-- balance and a statement hash; a packet can only be completed by a different
-- accounting approver at zero difference with the period open. Allocation
-- proposals are reviewed independently. The existing single-line
-- accounting.bank.reconcile contract is deliberately left unchanged.

CREATE TABLE bar_local.bank_statement_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  bank_account_id uuid NOT NULL REFERENCES bar_local.bank_accounts(id),
  file_name text NOT NULL CHECK (length(btrim(file_name)) BETWEEN 1 AND 240),
  opening_balance numeric(14,2) NOT NULL,
  closing_balance numeric(14,2) NOT NULL,
  statement_hash text NOT NULL CHECK (statement_hash ~ '^[0-9a-f]{64}$'),
  period_start date NOT NULL,
  period_end date NOT NULL,
  import_operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  imported_by uuid NOT NULL REFERENCES bar_local.staff(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start)
);
ALTER TABLE bar_local.bank_statement_imports OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.bank_statement_imports FROM PUBLIC, bar_local_runtime;
CREATE INDEX bank_statement_imports_scope ON bar_local.bank_statement_imports(business_id, outlet_id, bank_account_id);

CREATE TABLE bar_local.bank_reconciliation_packets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  bank_account_id uuid NOT NULL REFERENCES bar_local.bank_accounts(id),
  statement_import_id uuid NOT NULL REFERENCES bar_local.bank_statement_imports(id),
  statement_balance numeric(14,2) NOT NULL,
  ledger_balance numeric(14,2) NOT NULL,
  difference numeric(14,2) NOT NULL,
  reconciliation_date date NOT NULL,
  note text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','completed')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  approved_by uuid REFERENCES bar_local.staff(id),
  approved_at timestamptz,
  create_operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  complete_operation_id uuid UNIQUE REFERENCES bar_local.operations(operation_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR approved_by <> created_by),
  CHECK (difference = statement_balance - ledger_balance)
);
ALTER TABLE bar_local.bank_reconciliation_packets OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.bank_reconciliation_packets FROM PUBLIC, bar_local_runtime;
CREATE INDEX bank_packets_scope ON bar_local.bank_reconciliation_packets(business_id, outlet_id, reconciliation_date);

CREATE TABLE bar_local.bank_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  statement_line_id uuid NOT NULL UNIQUE REFERENCES bar_local.bank_statement_lines(id),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 8 AND 500),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE bar_local.bank_exceptions OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.bank_exceptions FROM PUBLIC, bar_local_runtime;

CREATE TABLE bar_local.bank_allocation_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  statement_line_id uuid NOT NULL REFERENCES bar_local.bank_statement_lines(id),
  journal_entry_id uuid NOT NULL REFERENCES bar_local.journal_entries(id),
  allocated_amount numeric(14,2) NOT NULL CHECK (allocated_amount > 0),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 8 AND 500),
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','rejected')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  reviewed_by uuid REFERENCES bar_local.staff(id),
  reviewed_at timestamptz,
  create_operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  review_operation_id uuid UNIQUE REFERENCES bar_local.operations(operation_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (reviewed_by IS NULL OR reviewed_by <> created_by)
);
ALTER TABLE bar_local.bank_allocation_proposals OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.bank_allocation_proposals FROM PUBLIC, bar_local_runtime;
CREATE INDEX bank_allocations_scope ON bar_local.bank_allocation_proposals(business_id, outlet_id, statement_line_id);

INSERT INTO bar_local.runtime_function_allowlist(function_name)
  VALUES ('cmd_accounting_bank_reconciliation_create'), ('cmd_accounting_bank_reconciliation_complete'),
         ('cmd_accounting_bank_transaction_except'), ('cmd_accounting_bank_allocation_propose'),
         ('cmd_accounting_bank_allocation_review') ON CONFLICT DO NOTHING;

CREATE FUNCTION bar_local.cmd_accounting_bank_reconciliation_create(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_account bar_local.bank_accounts%ROWTYPE;
  v_import bar_local.bank_statement_imports%ROWTYPE;
  v_import_id uuid;
  v_ledger numeric(14,2) := 0;
  v_statement numeric(14,2);
  v_packet uuid;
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
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true,
        'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    SELECT * INTO v_account FROM bar_local.bank_accounts
     WHERE id = (v_payload->>'bank_account_id')::uuid AND business_id = v_ctx.business_id
       AND outlet_id = v_ctx.outlet_id AND active FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('BANK_ACCOUNT_NOT_FOUND', 'Choose an active local bank account in this outlet.');
    END IF;
    IF NULLIF(v_payload->>'statement_import_id', '') IS NULL THEN
      IF COALESCE(v_payload->>'statement_hash', '') !~ '^[0-9a-f]{64}$'
         OR COALESCE(v_payload->>'file_name', '') = ''
         OR COALESCE(v_payload->>'opening_balance', '') !~ '^-?[0-9]{1,12}(\.[0-9]{1,2})?$'
         OR COALESCE(v_payload->>'closing_balance', '') !~ '^-?[0-9]{1,12}(\.[0-9]{1,2})?$'
         OR COALESCE(v_payload->>'period_start', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
         OR COALESCE(v_payload->>'period_end', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED',
          'Statement evidence needs a file name, opening and closing balance, period and a SHA-256 statement hash.');
      END IF;
      INSERT INTO bar_local.bank_statement_imports(business_id, outlet_id, bank_account_id, file_name,
        opening_balance, closing_balance, statement_hash, period_start, period_end,
        import_operation_id, imported_by)
        VALUES(v_ctx.business_id, v_ctx.outlet_id, v_account.id, btrim(v_payload->>'file_name'),
          (v_payload->>'opening_balance')::numeric(14,2), (v_payload->>'closing_balance')::numeric(14,2),
          lower(btrim(v_payload->>'statement_hash')), (v_payload->>'period_start')::date,
          (v_payload->>'period_end')::date, (p_envelope->>'operation_id')::uuid, v_ctx.staff_id)
        RETURNING id INTO v_import_id;
      SELECT * INTO v_import FROM bar_local.bank_statement_imports WHERE id = v_import_id;
    ELSE
      SELECT * INTO v_import FROM bar_local.bank_statement_imports
       WHERE id = (v_payload->>'statement_import_id')::uuid AND business_id = v_ctx.business_id
         AND outlet_id = v_ctx.outlet_id AND bank_account_id = v_account.id;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('BANK_IMPORT_NOT_FOUND', 'Choose an imported statement for this bank account.');
      END IF;
    END IF;
    IF COALESCE(v_payload->>'statement_balance', '') !~ '^-?[0-9]{1,12}(\.[0-9]{1,2})?$'
       OR COALESCE(v_payload->>'reconciliation_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Enter an exact statement balance and a reconciliation date.');
    END IF;
    v_statement := (v_payload->>'statement_balance')::numeric(14,2);
    SELECT COALESCE(sum(jl.debit - jl.credit), 0) INTO v_ledger
      FROM bar_local.journal_lines jl
      JOIN bar_local.journal_entries je ON je.id = jl.entry_id
     WHERE jl.account_code = v_account.account_code AND je.business_id = v_ctx.business_id
       AND EXISTS (SELECT 1 FROM bar_local.operations o WHERE o.operation_id = je.operation_id
        AND o.business_id = v_ctx.business_id AND o.outlet_id = v_ctx.outlet_id);
    INSERT INTO bar_local.bank_reconciliation_packets(business_id, outlet_id, bank_account_id,
      statement_import_id, statement_balance, ledger_balance, difference, reconciliation_date, note,
      created_by, create_operation_id)
      VALUES(v_ctx.business_id, v_ctx.outlet_id, v_account.id, v_import.id,
        v_statement, v_ledger, v_statement - v_ledger, (v_payload->>'reconciliation_date')::date,
        NULLIF(btrim(COALESCE(v_payload->>'note', '')), ''), v_ctx.staff_id, (p_envelope->>'operation_id')::uuid)
      RETURNING id INTO v_packet;
    v_result := jsonb_build_object('id', v_packet, 'bank_account_id', v_account.id,
      'statement_import_id', v_import.id, 'statement_balance', v_statement, 'ledger_balance', v_ledger,
      'difference', v_statement - v_ledger, 'status', 'draft', 'version', 1);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'accounting.bank.reconciliation.create', (p_envelope->>'operation_id')::uuid, NULL, v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'accounting.bank.reconciliation.create', 'payload', v_result)),
      (v_payload->>'reconciliation_date')::date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_bank_reconciliation_create(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_bank_reconciliation_create(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_bank_reconciliation_create(text,uuid,jsonb,text,text) TO bar_local_runtime;

CREATE FUNCTION bar_local.cmd_accounting_bank_reconciliation_complete(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_packet bar_local.bank_reconciliation_packets%ROWTYPE;
  v_approval_id uuid;
  v_approver uuid;
  v_period text;
  v_before jsonb;
  v_result jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'accounting.approve');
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
    SELECT * INTO v_packet FROM bar_local.bank_reconciliation_packets
     WHERE id = (v_payload->>'packet_id')::uuid AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('BANK_PACKET_NOT_FOUND', 'The reconciliation packet was not found in this outlet.');
    END IF;
    IF v_packet.status <> 'draft' THEN
      PERFORM bar_local.raise_business('BANK_PACKET_STATE_CONFLICT', 'Only a draft packet can be completed.');
    END IF;
    IF v_packet.version <> (v_payload->>'expected_version')::integer THEN
      PERFORM bar_local.raise_business('BANK_PACKET_VERSION_CONFLICT', 'The packet changed. Refresh before completing it.');
    END IF;
    IF v_packet.difference <> 0 THEN
      PERFORM bar_local.raise_business('BANK_PACKET_DIFFERENCE', 'A packet can complete only at zero difference.');
    END IF;
    v_approval_id := bar_local.consume_approval((v_payload->>'approval_id')::uuid, p_approval_hash,
      'accounting.approve', v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id);
    SELECT approved_by INTO v_approver FROM bar_local.approvals WHERE id = v_approval_id;
    IF v_approver = v_packet.created_by THEN
      PERFORM bar_local.raise_business('MAKER_CHECKER_VIOLATION', 'The packet creator cannot complete it.');
    END IF;
    v_period := to_char(v_packet.reconciliation_date, 'YYYY-MM');
    PERFORM 1 FROM bar_local.accounting_periods WHERE period = v_period FOR UPDATE;
    PERFORM bar_local.assert_period_open(v_packet.reconciliation_date);
    v_before := to_jsonb(v_packet);
    UPDATE bar_local.bank_reconciliation_packets
       SET status = 'completed', approved_by = v_approver, approved_at = now(), version = version + 1,
           note = COALESCE(NULLIF(btrim(COALESCE(v_payload->>'note', '')), ''), note),
           complete_operation_id = (p_envelope->>'operation_id')::uuid
     WHERE id = v_packet.id
     RETURNING * INTO v_packet;
    v_result := jsonb_build_object('id', v_packet.id, 'status', v_packet.status, 'version', v_packet.version,
      'difference', v_packet.difference, 'approved_by', v_approver, 'reconciliation_date', v_packet.reconciliation_date);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'accounting.bank.reconciliation.complete', (p_envelope->>'operation_id')::uuid, v_before, v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'accounting.bank.reconciliation.complete', 'payload', v_result)),
      v_packet.reconciliation_date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_bank_reconciliation_complete(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_bank_reconciliation_complete(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_bank_reconciliation_complete(text,uuid,jsonb,text,text) TO bar_local_runtime;

CREATE FUNCTION bar_local.cmd_accounting_bank_transaction_except(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_line bar_local.bank_statement_lines%ROWTYPE;
  v_exception uuid;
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
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true,
        'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    SELECT * INTO v_line FROM bar_local.bank_statement_lines
     WHERE id = (v_payload->>'statement_line_id')::uuid AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('BANK_LINE_NOT_FOUND', 'The statement line was not found in this outlet.');
    END IF;
    IF length(btrim(COALESCE(v_payload->>'reason', ''))) NOT BETWEEN 8 AND 500 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Document the exception in at least eight characters.');
    END IF;
    IF EXISTS (SELECT 1 FROM bar_local.bank_reconciliations WHERE statement_line_id = v_line.id) THEN
      PERFORM bar_local.raise_business('BANK_LINE_RECONCILED', 'This statement line is already reconciled.');
    END IF;
    INSERT INTO bar_local.bank_exceptions(business_id, outlet_id, statement_line_id, reason, created_by, operation_id)
      VALUES(v_ctx.business_id, v_ctx.outlet_id, v_line.id, btrim(v_payload->>'reason'),
        v_ctx.staff_id, (p_envelope->>'operation_id')::uuid)
      RETURNING id INTO v_exception;
    v_result := jsonb_build_object('id', v_exception, 'statement_line_id', v_line.id,
      'reason', btrim(v_payload->>'reason'), 'status', 'open');
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'accounting.bank.transaction.except', (p_envelope->>'operation_id')::uuid, to_jsonb(v_line), v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'accounting.bank.transaction.except', 'payload', v_result)),
      v_line.statement_date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_bank_transaction_except(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_bank_transaction_except(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_bank_transaction_except(text,uuid,jsonb,text,text) TO bar_local_runtime;

CREATE FUNCTION bar_local.cmd_accounting_bank_allocation_propose(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_line bar_local.bank_statement_lines%ROWTYPE;
  v_entry bar_local.journal_entries%ROWTYPE;
  v_account text;
  v_matched numeric(14,2) := 0;
  v_target numeric(14,2);
  v_amount numeric(14,2);
  v_proposal uuid;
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
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true,
        'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    SELECT * INTO v_line FROM bar_local.bank_statement_lines
     WHERE id = (v_payload->>'statement_line_id')::uuid AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('BANK_LINE_NOT_FOUND', 'The statement line was not found in this outlet.');
    END IF;
    SELECT a.account_code INTO v_account FROM bar_local.bank_accounts a
     WHERE a.id = v_line.bank_account_id AND a.business_id = v_ctx.business_id AND a.outlet_id = v_ctx.outlet_id;
    SELECT COALESCE(sum(jl.debit - jl.credit), 0) INTO v_matched
      FROM bar_local.journal_lines jl WHERE jl.entry_id = (v_payload->>'journal_entry_id')::uuid
       AND jl.account_code = v_account;
    SELECT je.* INTO v_entry FROM bar_local.journal_entries je
     WHERE je.id = (v_payload->>'journal_entry_id')::uuid AND je.business_id = v_ctx.business_id
       AND EXISTS (SELECT 1 FROM bar_local.operations o WHERE o.operation_id = je.operation_id
        AND o.business_id = v_ctx.business_id AND o.outlet_id = v_ctx.outlet_id);
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('BANK_EVIDENCE_NOT_FOUND', 'Choose a posted local journal in this outlet.');
    END IF;
    IF COALESCE(v_payload->>'allocated_amount', '') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
       OR length(btrim(COALESCE(v_payload->>'reason', ''))) NOT BETWEEN 8 AND 500 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Enter a positive allocation amount and a reason of at least eight characters.');
    END IF;
    v_amount := (v_payload->>'allocated_amount')::numeric(14,2);
    v_target := CASE WHEN v_line.amount < 0 THEN -v_line.amount ELSE v_line.amount END;
    IF v_amount <= 0 OR v_amount > LEAST(abs(v_matched), v_target) THEN
      PERFORM bar_local.raise_business('BANK_ALLOCATION_INVALID',
        'The allocation must be positive and within the statement line and journal amounts.');
    END IF;
    PERFORM bar_local.assert_period_open(v_line.statement_date);
    INSERT INTO bar_local.bank_allocation_proposals(business_id, outlet_id, statement_line_id,
      journal_entry_id, allocated_amount, reason, created_by, create_operation_id)
      VALUES(v_ctx.business_id, v_ctx.outlet_id, v_line.id, v_entry.id, v_amount,
        btrim(v_payload->>'reason'), v_ctx.staff_id, (p_envelope->>'operation_id')::uuid)
      RETURNING id INTO v_proposal;
    v_result := jsonb_build_object('id', v_proposal, 'statement_line_id', v_line.id,
      'journal_entry_id', v_entry.id, 'allocated_amount', v_amount, 'status', 'proposed', 'version', 1);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'accounting.bank.allocation.propose', (p_envelope->>'operation_id')::uuid, NULL, v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'accounting.bank.allocation.propose', 'payload', v_result)),
      v_line.statement_date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_bank_allocation_propose(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_bank_allocation_propose(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_bank_allocation_propose(text,uuid,jsonb,text,text) TO bar_local_runtime;

CREATE FUNCTION bar_local.cmd_accounting_bank_allocation_review(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_proposal bar_local.bank_allocation_proposals%ROWTYPE;
  v_approval_id uuid;
  v_approver uuid;
  v_decision text := v_payload->>'decision';
  v_before jsonb;
  v_result jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'accounting.approve');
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
    IF v_decision NOT IN ('approved','rejected') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Approve or reject the proposed allocation.');
    END IF;
    SELECT * INTO v_proposal FROM bar_local.bank_allocation_proposals
     WHERE id = (v_payload->>'proposal_id')::uuid AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND OR v_proposal.status <> 'proposed' THEN
      PERFORM bar_local.raise_business('BANK_ALLOCATION_NOT_FOUND', 'The proposed allocation was not found or was already reviewed.');
    END IF;
    IF v_proposal.version <> (v_payload->>'expected_version')::integer THEN
      PERFORM bar_local.raise_business('BANK_ALLOCATION_VERSION_CONFLICT', 'The proposal changed. Refresh before reviewing it.');
    END IF;
    v_approval_id := bar_local.consume_approval((v_payload->>'approval_id')::uuid, p_approval_hash,
      'accounting.approve', v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id);
    SELECT approved_by INTO v_approver FROM bar_local.approvals WHERE id = v_approval_id;
    IF v_approver = v_proposal.created_by THEN
      PERFORM bar_local.raise_business('MAKER_CHECKER_VIOLATION', 'The proposer cannot review their own allocation.');
    END IF;
    v_before := to_jsonb(v_proposal);
    UPDATE bar_local.bank_allocation_proposals
       SET status = v_decision, reviewed_by = v_approver, reviewed_at = now(), version = version + 1,
           review_operation_id = (p_envelope->>'operation_id')::uuid
     WHERE id = v_proposal.id
     RETURNING * INTO v_proposal;
    v_result := jsonb_build_object('id', v_proposal.id, 'status', v_proposal.status,
      'version', v_proposal.version, 'reviewed_by', v_approver,
      'statement_line_id', v_proposal.statement_line_id, 'allocated_amount', v_proposal.allocated_amount);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'accounting.bank.allocation.review', (p_envelope->>'operation_id')::uuid, v_before, v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'accounting.bank.allocation.review', 'payload', v_result)),
      bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_bank_allocation_review(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_bank_allocation_review(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_bank_allocation_review(text,uuid,jsonb,text,text) TO bar_local_runtime;

-- Extend accounting.records with the new packet read models, preserving every
-- existing kind through the delegated current dispatch function.
CREATE FUNCTION bar_local.query_bank_packet_records(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_kind text := p_filters->>'kind';
  v_table text;
  v_limit integer;
  v_scope uuid;
  v_data jsonb;
  v_more boolean := false;
  v_next text;
BEGIN
  v_table := CASE v_kind
    WHEN 'bank_statement_imports' THEN 'bank_statement_imports'
    WHEN 'bank_reconciliation_packets' THEN 'bank_reconciliation_packets'
    WHEN 'bank_exceptions' THEN 'bank_exceptions'
    WHEN 'bank_allocation_proposals' THEN 'bank_allocation_proposals'
    ELSE NULL END;
  IF v_table IS NULL THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Choose a supported local bank record list.');
  END IF;
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'accounting.read');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  v_scope := bar_local.query_outlet(v_ctx, p_filters);
  v_limit := bar_local.query_limit(p_filters);
  EXECUTE format($q$
    SELECT COALESCE(jsonb_agg(x.document ORDER BY x.id), '[]'::jsonb) FROM (
      SELECT r.id, (SELECT jsonb_object_agg(e.key,
        CASE WHEN jsonb_typeof(e.value)='number' AND e.key NOT IN ('version','revision')
          THEN to_jsonb(e.value #>> '{}') ELSE e.value END)
        FROM jsonb_each(to_jsonb(r)) e) AS document
      FROM bar_local.%I r
     WHERE r.business_id = $1 AND r.outlet_id = $2
       AND ($3::text IS NULL OR r.id::text > $3)
       AND ($4::uuid IS NULL OR r.id = $4)
     ORDER BY r.id LIMIT $5
    ) x
  $q$, v_table) INTO v_data
  USING v_ctx.business_id, v_scope, p_filters->>'cursor', NULLIF(p_filters->>'record_id','')::uuid, v_limit + 1;
  IF jsonb_array_length(v_data) > v_limit THEN
    v_data := v_data - v_limit;
    v_more := true;
    v_next := v_data->-1->>'id';
  END IF;
  RETURN jsonb_build_object('data', v_data, 'complete', true, 'unavailable', '[]'::jsonb,
    'pagination', jsonb_build_object('has_more', v_more, 'next_cursor', v_next),
    'snapshot_watermark', (SELECT commit_sequence FROM bar_local.authority_counter WHERE singleton),
    'scope', jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_scope,
      'actor_staff_id', v_ctx.staff_id, 'device_id', v_ctx.device_id),
    'as_of', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;
ALTER FUNCTION bar_local.query_bank_packet_records(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_bank_packet_records(text,uuid,uuid,bigint,jsonb) FROM PUBLIC, bar_local_runtime;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_bank_packets;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_bank_packets(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint,
  p_query text, p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_kind text := COALESCE(p_filters->>'kind', '');
BEGIN
  IF p_query = 'accounting.records' AND v_kind IN
     ('bank_statement_imports','bank_reconciliation_packets','bank_exceptions','bank_allocation_proposals') THEN
    RETURN bar_local.query_bank_packet_records(p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_filters);
  END IF;
  RETURN bar_local.query_dispatch_before_bank_packets(
    p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
