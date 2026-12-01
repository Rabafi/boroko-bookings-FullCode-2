-- Local AP credit notes with independent approval and a compensating journal.
-- A credit note is drafted, submitted, then approved by a different accounting
-- approver; approval posts a NEW journal and never edits an original invoice.
-- The supplier statement is a scoped, watermarked projection of authoritative
-- AP invoices, payments and approved credit notes.

CREATE TABLE bar_local.ap_credit_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  ap_invoice_id uuid NOT NULL REFERENCES bar_local.ap_invoices(id),
  supplier_id uuid NOT NULL REFERENCES bar_local.suppliers(id),
  note_number text NOT NULL CHECK (length(btrim(note_number)) BETWEEN 1 AND 80),
  note_date date NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 8 AND 1000),
  source_document_ref text NOT NULL CHECK (length(btrim(source_document_ref)) BETWEEN 1 AND 240),
  source_document_hash text NOT NULL CHECK (source_document_hash ~ '^[0-9a-f]{64}$'),
  subtotal numeric(14,2) NOT NULL CHECK (subtotal >= 0),
  tax_total numeric(14,2) NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
  total numeric(14,2) NOT NULL CHECK (total > 0),
  payload jsonb NOT NULL,
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  approved_by uuid REFERENCES bar_local.staff(id),
  approved_at timestamptz,
  journal_entry_id uuid UNIQUE REFERENCES bar_local.journal_entries(id),
  create_operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  submit_operation_id uuid UNIQUE REFERENCES bar_local.operations(operation_id),
  approve_operation_id uuid UNIQUE REFERENCES bar_local.operations(operation_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (total = subtotal + tax_total),
  CHECK (approved_by IS NULL OR approved_by <> created_by)
);
ALTER TABLE bar_local.ap_credit_notes OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.ap_credit_notes FROM PUBLIC, bar_local_runtime;
CREATE INDEX ap_credit_notes_scope ON bar_local.ap_credit_notes(business_id, outlet_id, ap_invoice_id, created_at);
CREATE UNIQUE INDEX ap_credit_notes_number_key ON bar_local.ap_credit_notes(business_id, supplier_id, lower(note_number));

CREATE TABLE bar_local.ap_credit_note_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ap_credit_note_id uuid NOT NULL REFERENCES bar_local.ap_credit_notes(id) ON DELETE CASCADE,
  line_number integer NOT NULL CHECK (line_number > 0),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 240),
  expense_account_code text NOT NULL REFERENCES bar_local.accounting_accounts(code),
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
  unit_price numeric(14,2) NOT NULL CHECK (unit_price >= 0),
  tax_rate numeric(7,4) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 1),
  line_subtotal numeric(14,2) NOT NULL CHECK (line_subtotal >= 0),
  line_tax numeric(14,2) NOT NULL DEFAULT 0 CHECK (line_tax >= 0),
  line_total numeric(14,2) NOT NULL CHECK (line_total >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ap_credit_note_id, line_number),
  CHECK (line_total = line_subtotal + line_tax)
);
ALTER TABLE bar_local.ap_credit_note_lines OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.ap_credit_note_lines FROM PUBLIC, bar_local_runtime;

INSERT INTO bar_local.runtime_function_allowlist(function_name)
  VALUES ('cmd_accounting_ap_credit_note_upsert'), ('cmd_accounting_ap_credit_note_submit'),
         ('cmd_accounting_ap_credit_note_approve') ON CONFLICT DO NOTHING;

CREATE FUNCTION bar_local.cmd_accounting_ap_credit_note_upsert(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_note_id uuid := NULLIF(v_payload->>'note_id', '')::uuid;
  v_invoice bar_local.ap_invoices%ROWTYPE;
  v_note bar_local.ap_credit_notes%ROWTYPE;
  v_item jsonb;
  v_subtotal numeric(14,2) := 0;
  v_tax numeric(14,2) := 0;
  v_total numeric(14,2) := 0;
  v_line integer := 0;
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
    IF jsonb_typeof(v_payload->'lines') IS DISTINCT FROM 'array'
       OR jsonb_array_length(v_payload->'lines') NOT BETWEEN 1 AND 200
       OR length(btrim(COALESCE(v_payload->>'note_number', ''))) NOT BETWEEN 1 AND 80
       OR length(btrim(COALESCE(v_payload->>'reason', ''))) NOT BETWEEN 8 AND 1000
       OR length(btrim(COALESCE(v_payload->>'source_document_ref', ''))) NOT BETWEEN 1 AND 240
       OR COALESCE(v_payload->>'source_document_hash', '') !~ '^[0-9a-f]{64}$'
       OR COALESCE(v_payload->>'note_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED',
        'A dated credit note needs a number, a reason, a document hash and at least one line.');
    END IF;
    SELECT * INTO v_invoice FROM bar_local.ap_invoices
     WHERE id = (v_payload->>'invoice_id')::uuid AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND OR v_invoice.status <> 'approved' THEN
      PERFORM bar_local.raise_business('AP_INVOICE_NOT_FOUND', 'Choose an approved invoice in this outlet.');
    END IF;
    PERFORM bar_local.assert_period_open((v_payload->>'note_date')::date);

    IF v_note_id IS NOT NULL THEN
      SELECT * INTO v_note FROM bar_local.ap_credit_notes
       WHERE id = v_note_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
       FOR UPDATE;
      IF NOT FOUND OR v_note.status <> 'draft' OR v_note.created_by <> v_ctx.staff_id THEN
        PERFORM bar_local.raise_business('AP_CREDIT_STATE_CONFLICT', 'Only the drafting operator can edit a draft credit note.');
      END IF;
      IF v_note.version <> (v_payload->>'expected_version')::integer THEN
        PERFORM bar_local.raise_business('AP_CREDIT_VERSION_CONFLICT', 'The credit note changed. Refresh before saving again.');
      END IF;
      DELETE FROM bar_local.ap_credit_note_lines WHERE ap_credit_note_id = v_note.id;
    END IF;

    FOR v_item IN SELECT value FROM jsonb_array_elements(v_payload->'lines')
    LOOP
      v_line := v_line + 1;
      IF COALESCE(v_item->>'line_subtotal', '') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
         OR COALESCE(v_item->>'line_tax', '') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
         OR COALESCE(v_item->>'quantity', '') !~ '^[0-9]{1,12}(\.[0-9]{1,6})?$'
         OR COALESCE(v_item->>'unit_price', '') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
         OR COALESCE(v_item->>'tax_rate', '') !~ '^(0(\.[0-9]{1,4})?|1(\.0{1,4})?)$'
         OR length(btrim(COALESCE(v_item->>'description', ''))) NOT BETWEEN 1 AND 240
         OR NOT EXISTS (SELECT 1 FROM bar_local.accounting_accounts WHERE code = v_item->>'expense_account_code' AND active) THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Each credit-note line needs an active expense account and exact amounts.');
      END IF;
      v_subtotal := v_subtotal + (v_item->>'line_subtotal')::numeric;
      v_tax := v_tax + (v_item->>'line_tax')::numeric;
    END LOOP;
    v_total := v_subtotal + v_tax;
    IF v_total <= 0 OR v_total > 999999999999.99 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The credit-note total is outside the supported amount.');
    END IF;

    IF v_note_id IS NULL THEN
      INSERT INTO bar_local.ap_credit_notes(business_id, outlet_id, ap_invoice_id, supplier_id,
        note_number, note_date, reason, source_document_ref, source_document_hash,
        subtotal, tax_total, total, payload, payload_hash, created_by, create_operation_id)
        VALUES(v_ctx.business_id, v_ctx.outlet_id, v_invoice.id, v_invoice.supplier_id,
          btrim(v_payload->>'note_number'), (v_payload->>'note_date')::date, btrim(v_payload->>'reason'),
          btrim(v_payload->>'source_document_ref'), btrim(v_payload->>'source_document_hash'),
          v_subtotal, v_tax, v_total, v_payload,
          encode(sha256(convert_to(bar_local.canonical_jsonb_text(v_payload), 'UTF8')), 'hex'),
          v_ctx.staff_id, (p_envelope->>'operation_id')::uuid)
        RETURNING id INTO v_note_id;
    ELSE
      UPDATE bar_local.ap_credit_notes
         SET note_number = btrim(v_payload->>'note_number'), note_date = (v_payload->>'note_date')::date,
             reason = btrim(v_payload->>'reason'), source_document_ref = btrim(v_payload->>'source_document_ref'),
             source_document_hash = btrim(v_payload->>'source_document_hash'),
             subtotal = v_subtotal, tax_total = v_tax, total = v_total, payload = v_payload,
             payload_hash = encode(sha256(convert_to(bar_local.canonical_jsonb_text(v_payload), 'UTF8')), 'hex'),
             version = version + 1, updated_at = now()
       WHERE id = v_note_id
       RETURNING * INTO v_note;
    END IF;

    v_line := 0;
    FOR v_item IN SELECT value FROM jsonb_array_elements(v_payload->'lines')
    LOOP
      v_line := v_line + 1;
      INSERT INTO bar_local.ap_credit_note_lines(ap_credit_note_id, line_number, description,
        expense_account_code, quantity, unit_price, tax_rate, line_subtotal, line_tax, line_total)
        VALUES(v_note_id, v_line, btrim(v_item->>'description'), v_item->>'expense_account_code',
          (v_item->>'quantity')::numeric, (v_item->>'unit_price')::numeric,
          (v_item->>'tax_rate')::numeric, (v_item->>'line_subtotal')::numeric,
          (v_item->>'line_tax')::numeric, ((v_item->>'line_subtotal')::numeric + (v_item->>'line_tax')::numeric));
    END LOOP;
    SELECT * INTO v_note FROM bar_local.ap_credit_notes WHERE id = v_note_id;
    v_result := jsonb_build_object('id', v_note_id, 'invoice_id', v_invoice.id,
      'note_number', v_note.note_number, 'status', v_note.status, 'version', v_note.version,
      'subtotal', v_subtotal, 'tax_total', v_tax, 'total', v_total);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'accounting.ap.credit_note.upsert', (p_envelope->>'operation_id')::uuid, NULL, v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'accounting.ap.credit_note.upsert', 'payload', v_result)),
      (v_payload->>'note_date')::date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_ap_credit_note_upsert(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_ap_credit_note_upsert(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_ap_credit_note_upsert(text,uuid,jsonb,text,text) TO bar_local_runtime;

CREATE FUNCTION bar_local.cmd_accounting_ap_credit_note_submit(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_note bar_local.ap_credit_notes%ROWTYPE;
  v_result jsonb;
  v_before jsonb;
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
    SELECT * INTO v_note FROM bar_local.ap_credit_notes
     WHERE id = (v_payload->>'note_id')::uuid AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('AP_CREDIT_NOT_FOUND', 'The credit note was not found in this outlet.');
    END IF;
    IF v_note.status <> 'draft' OR v_note.created_by <> v_ctx.staff_id THEN
      PERFORM bar_local.raise_business('AP_CREDIT_STATE_CONFLICT', 'Only the drafting operator can submit a draft credit note.');
    END IF;
    IF v_note.version <> (v_payload->>'expected_version')::integer THEN
      PERFORM bar_local.raise_business('AP_CREDIT_VERSION_CONFLICT', 'The credit note changed. Refresh before submitting again.');
    END IF;
    IF v_note.payload_hash <> encode(sha256(convert_to(bar_local.canonical_jsonb_text(v_note.payload), 'UTF8')), 'hex') THEN
      PERFORM bar_local.raise_business('AP_CREDIT_EVIDENCE_CHANGED',
        'The stored credit-note evidence changed. Keep the record and contact support.');
    END IF;
    v_before := to_jsonb(v_note);
    UPDATE bar_local.ap_credit_notes
       SET status = 'submitted', version = version + 1, updated_at = now(),
           submit_operation_id = (p_envelope->>'operation_id')::uuid
     WHERE id = v_note.id
     RETURNING * INTO v_note;
    v_result := jsonb_build_object('id', v_note.id, 'status', v_note.status, 'version', v_note.version,
      'note_number', v_note.note_number, 'total', v_note.total);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'accounting.ap.credit_note.submit', (p_envelope->>'operation_id')::uuid, v_before, v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'accounting.ap.credit_note.submit', 'payload', v_result)),
      v_note.note_date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_ap_credit_note_submit(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_ap_credit_note_submit(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_ap_credit_note_submit(text,uuid,jsonb,text,text) TO bar_local_runtime;

CREATE FUNCTION bar_local.cmd_accounting_ap_credit_note_approve(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_note bar_local.ap_credit_notes%ROWTYPE;
  v_invoice bar_local.ap_invoices%ROWTYPE;
  v_approval_id uuid;
  v_approver uuid;
  v_line record;
  v_account record;
  v_period text;
  v_entry uuid;
  v_subtotal numeric(14,2) := 0;
  v_tax numeric(14,2) := 0;
  v_before jsonb;
  v_result jsonb;
  v_evidence jsonb;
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
    SELECT * INTO v_note FROM bar_local.ap_credit_notes
     WHERE id = (v_payload->>'note_id')::uuid AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('AP_CREDIT_NOT_FOUND', 'The credit note was not found in this outlet.');
    END IF;
    IF v_note.status <> 'submitted' THEN
      PERFORM bar_local.raise_business('AP_CREDIT_STATE_CONFLICT', 'Only a submitted credit note can be approved.');
    END IF;
    IF v_note.version <> (v_payload->>'expected_version')::integer THEN
      PERFORM bar_local.raise_business('AP_CREDIT_VERSION_CONFLICT', 'The credit note changed. Refresh before approving again.');
    END IF;
    IF v_note.payload_hash <> encode(sha256(convert_to(bar_local.canonical_jsonb_text(v_note.payload), 'UTF8')), 'hex') THEN
      PERFORM bar_local.raise_business('AP_CREDIT_EVIDENCE_CHANGED',
        'The approved credit-note evidence changed. Keep the record and contact support.');
    END IF;
    v_approval_id := bar_local.consume_approval((v_payload->>'approval_id')::uuid, p_approval_hash,
      'accounting.approve', v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id);
    SELECT approved_by INTO v_approver FROM bar_local.approvals WHERE id = v_approval_id;
    IF v_approver = v_note.created_by THEN
      PERFORM bar_local.raise_business('MAKER_CHECKER_VIOLATION', 'The credit-note creator cannot approve it.');
    END IF;
    SELECT * INTO v_invoice FROM bar_local.ap_invoices WHERE id = v_note.ap_invoice_id FOR UPDATE;
    v_period := to_char(v_note.note_date, 'YYYY-MM');
    PERFORM 1 FROM bar_local.accounting_periods WHERE period = v_period FOR UPDATE;
    PERFORM bar_local.assert_period_open(v_note.note_date);
    SELECT COALESCE(sum(line_subtotal), 0), COALESCE(sum(line_tax), 0)
      INTO v_subtotal, v_tax FROM bar_local.ap_credit_note_lines WHERE ap_credit_note_id = v_note.id;
    IF v_subtotal <> v_note.subtotal OR v_tax <> v_note.tax_total
       OR NOT EXISTS (SELECT 1 FROM bar_local.ap_credit_note_lines WHERE ap_credit_note_id = v_note.id) THEN
      PERFORM bar_local.raise_business('AP_AMOUNT_MISMATCH', 'The credit-note lines no longer match the approved totals.');
    END IF;
    SELECT * INTO v_account FROM bar_local.accounting_accounts
     WHERE code = v_invoice.payable_account_code AND active;
    IF NOT FOUND OR v_account.type <> 'liability' THEN
      PERFORM bar_local.raise_business('ACCOUNT_NOT_FOUND', 'The invoice payable account is not an active liability account.');
    END IF;
    INSERT INTO bar_local.journal_entries(business_id, entry_date, period, memo, source_type, source_id, operation_id)
      VALUES(v_ctx.business_id, v_note.note_date, v_period,
        'Approved credit note ' || v_note.note_number, 'ap_credit_note', v_note.id,
        (p_envelope->>'operation_id')::uuid)
      RETURNING id INTO v_entry;
    INSERT INTO bar_local.journal_lines(entry_id, account_code, debit, credit, description)
      VALUES(v_entry, v_invoice.payable_account_code, v_note.total, 0,
        'Credit note ' || v_note.note_number || ' reduces payable');
    FOR v_line IN SELECT * FROM bar_local.ap_credit_note_lines WHERE ap_credit_note_id = v_note.id ORDER BY line_number
    LOOP
      SELECT * INTO v_account FROM bar_local.accounting_accounts
       WHERE code = v_line.expense_account_code AND active;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('ACCOUNT_NOT_FOUND', 'A credit-note expense account is no longer active.');
      END IF;
      INSERT INTO bar_local.journal_lines(entry_id, account_code, debit, credit, description)
        VALUES(v_entry, v_line.expense_account_code, 0, v_line.line_total, v_line.description);
    END LOOP;
    v_before := to_jsonb(v_note);
    UPDATE bar_local.ap_credit_notes
       SET status = 'approved', approved_by = v_approver, approved_at = now(),
           journal_entry_id = v_entry, version = version + 1, updated_at = now(),
           approve_operation_id = (p_envelope->>'operation_id')::uuid
     WHERE id = v_note.id
     RETURNING * INTO v_note;
    v_result := jsonb_build_object('id', v_note.id, 'status', v_note.status, 'version', v_note.version,
      'note_number', v_note.note_number, 'total', v_note.total, 'journal_entry_id', v_entry,
      'approved_by', v_approver);
    v_evidence := v_result || jsonb_build_object('invoice_id', v_invoice.id, 'reason', v_note.reason);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'accounting.ap.credit_note.approve', (p_envelope->>'operation_id')::uuid, v_before, v_evidence);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'accounting.ap.credit_note.approve', 'payload', v_evidence)),
      v_note.note_date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_ap_credit_note_approve(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_ap_credit_note_approve(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_ap_credit_note_approve(text,uuid,jsonb,text,text) TO bar_local_runtime;

-- Read models: credit notes are embedded in their own record kind so the
-- original AP page receives complete scoped rows with their line detail.
CREATE FUNCTION bar_local.query_ap_credit_notes(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_limit integer;
  v_data jsonb;
  v_more boolean := false;
  v_next text;
  v_scope uuid;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'accounting.read');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  v_scope := bar_local.query_outlet(v_ctx, p_filters);
  v_limit := bar_local.query_limit(p_filters);
  SELECT COALESCE(jsonb_agg(x.document ORDER BY x.id), '[]'::jsonb) INTO v_data
    FROM (
      SELECT n.id, (to_jsonb(n) - 'payload') || jsonb_build_object('lines',
        COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'id', l.id, 'description', l.description, 'expense_account_code', l.expense_account_code,
            'quantity', l.quantity::text, 'unit_price', l.unit_price::text,
            'tax_rate', l.tax_rate::text, 'line_subtotal', l.line_subtotal::text,
            'line_tax', l.line_tax::text, 'line_total', l.line_total::text) ORDER BY l.line_number)
          FROM bar_local.ap_credit_note_lines l WHERE l.ap_credit_note_id = n.id), '[]'::jsonb)) AS document
        FROM bar_local.ap_credit_notes n
       WHERE n.business_id = v_ctx.business_id AND n.outlet_id = v_scope
         AND (p_filters->>'cursor' IS NULL OR n.id::text > p_filters->>'cursor')
         AND (NULLIF(p_filters->>'record_id','') IS NULL OR n.id = NULLIF(p_filters->>'record_id','')::uuid)
       ORDER BY n.id LIMIT v_limit + 1
    ) x;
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
ALTER FUNCTION bar_local.query_ap_credit_notes(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_ap_credit_notes(text,uuid,uuid,bigint,jsonb) FROM PUBLIC, bar_local_runtime;

-- accounting.ap_supplier_statement: authoritative supplier projection.
CREATE FUNCTION bar_local.query_ap_supplier_statement(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_supplier uuid := (p_filters->>'supplier_id')::uuid;
  v_watermark bigint;
  v_rows jsonb;
  v_bills numeric(14,2) := 0;
  v_payments numeric(14,2) := 0;
  v_credits numeric(14,2) := 0;
  v_outstanding numeric(14,2) := 0;
  v_gl numeric(14,2) := 0;
  v_difference numeric(14,2) := 0;
  v_result jsonb;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'accounting.read');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  IF v_supplier IS NULL OR NOT EXISTS (SELECT 1 FROM bar_local.suppliers
      WHERE id = v_supplier AND business_id = v_ctx.business_id) THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Choose a supplier in this local business.');
  END IF;
  SELECT COALESCE(sum(total), 0) INTO v_bills FROM bar_local.ap_invoices
   WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     AND supplier_id = v_supplier AND status = 'approved';
  SELECT COALESCE(sum(CASE WHEN status = 'posted' THEN amount ELSE -amount END), 0) INTO v_payments
    FROM bar_local.ap_payments
   WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     AND ap_invoice_id IN (SELECT id FROM bar_local.ap_invoices
        WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id AND supplier_id = v_supplier);
  SELECT COALESCE(sum(total), 0) INTO v_credits FROM bar_local.ap_credit_notes
   WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     AND supplier_id = v_supplier AND status = 'approved';
  v_outstanding := v_bills - v_payments - v_credits;

  SELECT COALESCE(sum(jl.credit - jl.debit), 0) INTO v_gl
    FROM bar_local.journal_lines jl
    JOIN bar_local.journal_entries je ON je.id = jl.entry_id
   WHERE jl.account_code IN (SELECT DISTINCT payable_account_code FROM bar_local.ap_invoices
        WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id AND supplier_id = v_supplier)
     AND je.business_id = v_ctx.business_id
     AND EXISTS (SELECT 1 FROM bar_local.operations o WHERE o.operation_id = je.operation_id
        AND o.business_id = v_ctx.business_id AND o.outlet_id = v_ctx.outlet_id)
     AND (je.source_type IN ('ap_invoice','ap_credit_note') OR je.id IN (
        SELECT j2.id FROM bar_local.journal_entries j2
         WHERE j2.source_type = 'ap_payment'));
  v_difference := v_outstanding - v_gl;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'event_type', e.event_type, 'event_id', e.event_id, 'event_date', e.event_date,
      'reference', e.reference, 'debit', to_jsonb(e.debit), 'credit', to_jsonb(e.credit),
      'balance', to_jsonb(e.balance)) ORDER BY e.event_date, e.event_id), '[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT 'ap_invoice' AS event_type, i.id AS event_id, i.invoice_date AS event_date,
             i.invoice_number AS reference, 0::numeric(14,2) AS debit, i.total AS credit,
             (sum(i.total) OVER (ORDER BY i.invoice_date, i.id)
              - COALESCE((SELECT sum(p.amount) FROM bar_local.ap_payments p WHERE p.ap_invoice_id = i.id AND p.status='posted'), 0)
             ) AS balance
        FROM bar_local.ap_invoices i
       WHERE i.business_id = v_ctx.business_id AND i.outlet_id = v_ctx.outlet_id
         AND i.supplier_id = v_supplier AND i.status = 'approved'
      UNION ALL
      SELECT 'ap_payment', p.id, p.payment_date, COALESCE(p.reference, p.id::text), p.amount, 0,
             -(sum(p.amount) OVER (ORDER BY p.payment_date, p.id))
        FROM bar_local.ap_payments p
       WHERE p.business_id = v_ctx.business_id AND p.outlet_id = v_ctx.outlet_id
         AND p.status = 'posted'
         AND p.ap_invoice_id IN (SELECT id FROM bar_local.ap_invoices
              WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id AND supplier_id = v_supplier)
      UNION ALL
      SELECT 'ap_credit_note', c.id, c.note_date, c.note_number, c.total, 0,
             -(sum(c.total) OVER (ORDER BY c.note_date, c.id))
        FROM bar_local.ap_credit_notes c
       WHERE c.business_id = v_ctx.business_id AND c.outlet_id = v_ctx.outlet_id
         AND c.supplier_id = v_supplier AND c.status = 'approved'
    ) e;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_result := jsonb_build_object(
    'reconciliation', jsonb_build_object('status',
      CASE WHEN v_difference = 0 THEN 'reconciled' ELSE 'exception' END,
      'difference', v_difference::text),
    'opening_balance', '0.00',
    'control_totals', jsonb_build_object(
      'recognized_bills', v_bills::text, 'payments', v_payments::text,
      'credit_notes', v_credits::text, 'outstanding', v_outstanding::text,
      'gl_balance', v_gl::text),
    'rows', v_rows);
  RETURN jsonb_build_object('data', v_result, 'complete', true, 'unavailable', '[]'::jsonb,
    'pagination', jsonb_build_object('next_cursor', NULL, 'has_more', false),
    'snapshot_watermark', COALESCE(v_watermark, 0),
    'scope', jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_ctx.outlet_id,
      'actor_staff_id', v_ctx.staff_id, 'role', v_ctx.role, 'device_id', v_ctx.device_id),
    'as_of', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;
ALTER FUNCTION bar_local.query_ap_supplier_statement(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_ap_supplier_statement(text,uuid,uuid,bigint,jsonb) FROM PUBLIC, bar_local_runtime;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_ap_credit_notes;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_ap_credit_notes(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint,
  p_query text, p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_kind text := COALESCE(p_filters->>'kind', '');
BEGIN
  IF p_query = 'accounting.ap_supplier_statement' THEN
    RETURN bar_local.query_ap_supplier_statement(p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_filters);
  END IF;
  IF p_query = 'accounting.records' AND v_kind = 'ap_credit_notes' THEN
    RETURN bar_local.query_ap_credit_notes(p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_filters);
  END IF;
  RETURN bar_local.query_dispatch_before_ap_credit_notes(
    p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
