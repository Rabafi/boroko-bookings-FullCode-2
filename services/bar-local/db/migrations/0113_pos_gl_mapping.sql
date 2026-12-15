-- Local POS-to-GL mappings and one deterministic, retry-safe journal per sale.
-- A mapping is versioned and points only to an active chart account. When no
-- mapping is configured, the neutral source posting rules from 0105 apply.

CREATE TABLE bar_local.pos_gl_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  mapping_type text NOT NULL CHECK (mapping_type IN ('category','tender','discount','tax','tips')),
  source_key text NOT NULL CHECK (length(btrim(source_key)) BETWEEN 1 AND 80),
  account_code text NOT NULL REFERENCES bar_local.accounting_accounts(code),
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  updated_by uuid REFERENCES bar_local.staff(id),
  create_operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  updated_operation_id uuid REFERENCES bar_local.operations(operation_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE bar_local.pos_gl_mappings OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.pos_gl_mappings FROM PUBLIC, bar_local_runtime;
CREATE UNIQUE INDEX pos_gl_mappings_scope_key ON bar_local.pos_gl_mappings(business_id, outlet_id, mapping_type, lower(source_key));
CREATE INDEX pos_gl_mappings_scope ON bar_local.pos_gl_mappings(business_id, outlet_id, mapping_type);

CREATE TABLE bar_local.pos_order_postings (
  sale_id uuid PRIMARY KEY REFERENCES bar_local.sales(id),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  journal_entry_id uuid NOT NULL UNIQUE REFERENCES bar_local.journal_entries(id),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  payload_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE bar_local.pos_order_postings OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.pos_order_postings FROM PUBLIC, bar_local_runtime;
CREATE INDEX pos_order_postings_scope ON bar_local.pos_order_postings(business_id, outlet_id, created_at);

INSERT INTO bar_local.runtime_function_allowlist(function_name)
  VALUES ('cmd_accounting_pos_mapping_upsert'), ('cmd_accounting_pos_order_post') ON CONFLICT DO NOTHING;

-- Resolve an active configured account first, then the neutral source rule.
CREATE FUNCTION bar_local.pos_mapping_account(
  p_business_id uuid, p_outlet_id uuid, p_type text, p_key text, p_purpose text
) RETURNS text LANGUAGE plpgsql STABLE SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_code text;
  v_active boolean;
BEGIN
  SELECT m.account_code, a.active INTO v_code, v_active
    FROM bar_local.pos_gl_mappings m
    JOIN bar_local.accounting_accounts a ON a.code = m.account_code
   WHERE m.business_id = p_business_id AND m.outlet_id = p_outlet_id
     AND m.mapping_type = p_type AND lower(m.source_key) = lower(COALESCE(p_key, ''))
     AND m.active
   ORDER BY m.version DESC LIMIT 1;
  IF FOUND THEN
    IF NOT v_active THEN
      PERFORM bar_local.raise_business('SOURCE_POSTING_ACCOUNT_MISSING',
        'A POS mapping points to an inactive chart account. Update the mapping before posting this sale.');
    END IF;
    RETURN v_code;
  END IF;
  RETURN bar_local.source_posting_account(p_purpose);
END;
$$;
ALTER FUNCTION bar_local.pos_mapping_account(uuid,uuid,text,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.pos_mapping_account(uuid,uuid,text,text,text) FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.cmd_accounting_pos_mapping_upsert(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_type text := v_payload->>'mapping_type';
  v_key text := btrim(COALESCE(v_payload->>'source_key', ''));
  v_code text := btrim(COALESCE(v_payload->>'account_code', ''));
  v_active boolean := COALESCE((v_payload->>'active')::boolean, true);
  v_existing bar_local.pos_gl_mappings%ROWTYPE;
  v_mapping jsonb;
  v_before jsonb;
  v_result jsonb;
  v_code_error text;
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
    IF v_type NOT IN ('category','tender','discount','tax','tips') OR length(v_key) < 1 OR length(v_key) > 80
       OR v_code = '' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED',
        'Choose a mapping type, a source key and an active ledger account.');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM bar_local.accounting_accounts WHERE code = v_code AND active) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Choose an active chart account for this mapping.');
    END IF;
    SELECT * INTO v_existing FROM bar_local.pos_gl_mappings
     WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
       AND mapping_type = v_type AND lower(source_key) = lower(v_key)
     FOR UPDATE;
    IF FOUND THEN
      IF v_existing.version <> (v_payload->>'expected_version')::integer THEN
        PERFORM bar_local.raise_business('POS_MAPPING_VERSION_CONFLICT',
          'This mapping changed on another till. Refresh it before saving again.');
      END IF;
      v_before := to_jsonb(v_existing);
      UPDATE bar_local.pos_gl_mappings
         SET account_code = v_code, active = v_active, version = version + 1,
             updated_by = v_ctx.staff_id, updated_operation_id = (p_envelope->>'operation_id')::uuid,
             updated_at = now()
       WHERE id = v_existing.id
       RETURNING to_jsonb(pos_gl_mappings.*) INTO v_mapping;
    ELSE
      IF NULLIF(v_payload->>'expected_version', '') IS NOT NULL THEN
        PERFORM bar_local.raise_business('POS_MAPPING_VERSION_CONFLICT',
          'No mapping exists for the expected version. Refresh before saving again.');
      END IF;
      INSERT INTO bar_local.pos_gl_mappings(business_id, outlet_id, mapping_type, source_key,
        account_code, active, created_by, create_operation_id)
        VALUES(v_ctx.business_id, v_ctx.outlet_id, v_type, v_key, v_code, v_active,
          v_ctx.staff_id, (p_envelope->>'operation_id')::uuid)
        RETURNING to_jsonb(pos_gl_mappings.*) INTO v_mapping;
      v_before := NULL;
    END IF;
    v_result := jsonb_build_object('id', v_mapping->>'id', 'mapping_type', v_type, 'source_key', v_key,
      'account_code', v_code, 'active', v_active, 'version', v_mapping->>'version');
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'accounting.pos_mapping.upsert', (p_envelope->>'operation_id')::uuid, v_before, v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'accounting.pos_mapping.upsert', 'payload', v_result)),
      bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN unique_violation THEN
    v_code_error := 'DUPLICATE_RECORD';
    v_message := 'A POS mapping with this source key already exists.';
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code_error, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code_error = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code_error, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_pos_mapping_upsert(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_pos_mapping_upsert(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_pos_mapping_upsert(text,uuid,jsonb,text,text) TO bar_local_runtime;

CREATE FUNCTION bar_local.cmd_accounting_pos_order_post(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_sale_id uuid := (v_payload->>'sale_id')::uuid;
  v_sale bar_local.sales%ROWTYPE;
  v_prior bar_local.pos_order_postings%ROWTYPE;
  v_tender record;
  v_line record;
  v_account text;
  v_period text;
  v_entry uuid;
  v_operation_id uuid := (p_envelope->>'operation_id')::uuid;
  v_debits numeric(14,2) := 0;
  v_credits numeric(14,2) := 0;
  v_net numeric(14,2) := 0;
  v_tax numeric(14,2) := 0;
  v_tips numeric(14,2) := 0;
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
    IF v_sale_id IS NULL THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A POS sale identifier is required.');
    END IF;
    SELECT * INTO v_sale FROM bar_local.sales
     WHERE id = v_sale_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('POS_ORDER_NOT_FOUND', 'The POS sale was not found in this outlet.');
    END IF;
    SELECT * INTO v_prior FROM bar_local.pos_order_postings WHERE sale_id = v_sale_id;
    IF FOUND THEN
      PERFORM bar_local.raise_business('POS_ORDER_ALREADY_POSTED',
        'This sale already has a posted journal. Its original receipt is authoritative; retry the original operation.');
    END IF;
    v_period := to_char(v_sale.business_date, 'YYYY-MM');
    PERFORM 1 FROM bar_local.accounting_periods WHERE period = v_period FOR UPDATE;
    PERFORM bar_local.assert_period_open(v_sale.business_date);
    IF v_sale.status <> 'completed' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Only a completed POS sale can be posted to the ledger.');
    END IF;

    FOR v_line IN SELECT * FROM bar_local.sale_lines WHERE sale_id = v_sale_id ORDER BY line_number
    LOOP
      v_net := v_net + (v_line.line_subtotal - COALESCE(v_line.line_discount, 0) - v_line.line_tax);
      v_tax := v_tax + v_line.line_tax;
    END LOOP;
    v_tips := COALESCE(v_sale.tip, 0);
    IF v_net < 0 OR v_tax < 0 OR v_tips < 0 OR (v_net + v_tax + v_tips) <= 0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The sale lines do not produce a positive balanced journal.');
    END IF;

    INSERT INTO bar_local.journal_entries(business_id, entry_date, period, memo, source_type, source_id, operation_id)
      VALUES(v_ctx.business_id, v_sale.business_date, v_period,
        'POS receipt ' || v_sale.receipt_series || '-' || v_sale.receipt_number,
        'pos.sale', v_sale_id, v_operation_id)
      RETURNING id INTO v_entry;

    FOR v_tender IN SELECT method, sum(amount) AS amount
       FROM bar_local.sale_tenders WHERE sale_id = v_sale_id GROUP BY method ORDER BY method
    LOOP
      IF v_tender.amount <= 0 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A POS tender has a non-positive total.');
      END IF;
      v_account := bar_local.pos_mapping_account(v_ctx.business_id, v_ctx.outlet_id,
        'tender', v_tender.method, v_tender.method);
      INSERT INTO bar_local.journal_lines(entry_id, account_code, debit, credit, description)
        VALUES(v_entry, v_account, v_tender.amount, 0, 'POS tender ' || v_tender.method);
      v_debits := v_debits + v_tender.amount;
    END LOOP;

    IF v_net > 0 THEN
      v_account := bar_local.pos_mapping_account(v_ctx.business_id, v_ctx.outlet_id,
        'category', COALESCE((SELECT sku_snapshot FROM bar_local.sale_lines WHERE sale_id = v_sale_id ORDER BY line_number LIMIT 1), ''), 'revenue');
      INSERT INTO bar_local.journal_lines(entry_id, account_code, debit, credit, description)
        VALUES(v_entry, v_account, 0, v_net, 'POS net sales');
      v_credits := v_credits + v_net;
    END IF;
    IF v_tax > 0 THEN
      v_account := bar_local.pos_mapping_account(v_ctx.business_id, v_ctx.outlet_id, 'tax', 'vat', 'tax');
      INSERT INTO bar_local.journal_lines(entry_id, account_code, debit, credit, description)
        VALUES(v_entry, v_account, 0, v_tax, 'POS tax');
      v_credits := v_credits + v_tax;
    END IF;
    IF v_tips > 0 THEN
      v_account := bar_local.pos_mapping_account(v_ctx.business_id, v_ctx.outlet_id, 'tips', 'tips', 'tips');
      INSERT INTO bar_local.journal_lines(entry_id, account_code, debit, credit, description)
        VALUES(v_entry, v_account, 0, v_tips, 'POS tips');
      v_credits := v_credits + v_tips;
    END IF;
    IF v_debits <> v_credits OR v_debits <> v_sale.total THEN
      PERFORM bar_local.raise_business('POS_JOURNAL_UNBALANCED',
        'The tender total does not match the mapped sale lines. The sale was not posted.');
    END IF;

    INSERT INTO bar_local.pos_order_postings(sale_id, business_id, outlet_id, journal_entry_id, operation_id, payload_hash)
      VALUES(v_sale_id, v_ctx.business_id, v_ctx.outlet_id, v_entry, v_operation_id, p_payload_hash);

    v_result := jsonb_build_object('sale_id', v_sale_id, 'journal_entry_id', v_entry,
      'receipt_number', v_sale.receipt_number, 'entry_date', v_sale.business_date,
      'debits', v_debits, 'credits', v_credits);
    v_evidence := v_result || jsonb_build_object('source_type', 'pos.sale');
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'accounting.pos_order.post', v_operation_id, NULL, v_evidence);
    v_result := bar_local.finish_committed(v_operation_id, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'accounting.pos_order.post', 'payload', v_evidence)),
      v_sale.business_date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal(v_operation_id, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_pos_order_post(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_pos_order_post(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_pos_order_post(text,uuid,jsonb,text,text) TO bar_local_runtime;

-- accounting.pos_mappings: complete, scoped, versioned mapping snapshot.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_pos_mappings;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_pos_mappings(text,uuid,uuid,bigint,text,jsonb)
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
  IF p_query IS DISTINCT FROM 'accounting.pos_mappings' THEN
    RETURN bar_local.query_dispatch_before_pos_mappings(
      p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
  END IF;
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'accounting.read');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', m.id, 'mapping_type', m.mapping_type, 'source_key', m.source_key,
      'account_code', m.account_code, 'account_name', a.name,
      'active', m.active, 'version', m.version) ORDER BY m.mapping_type, m.source_key), '[]'::jsonb)
    INTO v_data
    FROM bar_local.pos_gl_mappings m
    LEFT JOIN bar_local.accounting_accounts a ON a.code = m.account_code
   WHERE m.business_id = v_ctx.business_id AND m.outlet_id = v_ctx.outlet_id;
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
