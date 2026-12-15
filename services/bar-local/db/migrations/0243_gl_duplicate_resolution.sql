-- F01 (batch 04): a verified resolution path for pre-0225 duplicate sale
-- journals. The 0225 assessment blocker (duplicate_sale_gl_postings)
-- fires forever once duplicates exist, even after an approved offsetting
-- correction, because it simply counts journals per sale. Resolution
-- requires: the exact current duplicate journal set, an approved manual
-- journal that exactly sign-swaps ONE of those duplicates, and the
-- independent accounting.approve approval consumed in-transaction. The
-- assessment excludes a sale only when a resolution's stored journal set
-- still equals the sale's current duplicate set — any new anomaly
-- (different set) invalidates the resolution and blocks again.
-- Originals are never edited or deleted.

CREATE TABLE IF NOT EXISTS bar_local.gl_duplicate_resolutions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  sale_id uuid NOT NULL,
  journal_entry_ids uuid[] NOT NULL,
  compensating_journal_entry_id uuid NOT NULL UNIQUE REFERENCES bar_local.journal_entries(id),
  create_operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  resolved_by uuid NOT NULL REFERENCES bar_local.staff(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, sale_id)
);
ALTER TABLE bar_local.gl_duplicate_resolutions OWNER TO bar_local_migrator;
REVOKE ALL ON TABLE bar_local.gl_duplicate_resolutions FROM PUBLIC, bar_local_runtime;
CREATE INDEX gl_duplicate_resolutions_sale_idx
  ON bar_local.gl_duplicate_resolutions(business_id, sale_id);

INSERT INTO bar_local.runtime_function_allowlist(function_name)
  VALUES ('cmd_accounting_gl_duplicate_resolve') ON CONFLICT DO NOTHING;

CREATE FUNCTION bar_local.cmd_accounting_gl_duplicate_resolve(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_sale_id uuid := NULLIF(v_payload->>'sale_id', '')::uuid;
  v_comp_id uuid := NULLIF(v_payload->>'compensating_journal_entry_id', '')::uuid;
  v_operation_id uuid := (p_envelope->>'operation_id')::uuid;
  v_sale bar_local.sales%ROWTYPE;
  v_comp bar_local.journal_entries%ROWTYPE;
  v_dup_ids uuid[];
  v_dup_count integer := 0;
  v_existing bar_local.gl_duplicate_resolutions%ROWTYPE;
  v_resolution_id uuid;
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
    IF v_sale_id IS NULL OR v_comp_id IS NULL THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED',
        'Choose the sale with duplicate GL postings and the approved compensating journal.');
    END IF;
    SELECT * INTO v_sale FROM bar_local.sales
     WHERE id = v_sale_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('SALE_NOT_FOUND', 'The sale was not found in this outlet.');
    END IF;
    PERFORM 1 FROM bar_local.journal_entries
     WHERE business_id = v_ctx.business_id AND source_id = v_sale_id
       AND source_type IN ('sale', 'pos.sale')
     FOR UPDATE;
    SELECT array_agg(id ORDER BY id), count(*)
      INTO v_dup_ids, v_dup_count
      FROM bar_local.journal_entries
     WHERE business_id = v_ctx.business_id AND source_id = v_sale_id
       AND source_type IN ('sale', 'pos.sale');
    IF COALESCE(v_dup_count, 0) < 2 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED',
        'This sale has no duplicate GL postings to resolve.');
    END IF;
    SELECT * INTO v_comp FROM bar_local.journal_entries
     WHERE id = v_comp_id AND business_id = v_ctx.business_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The compensating journal was not found in this business.');
    END IF;
    IF v_comp.source_type IS DISTINCT FROM 'manual.approved' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED',
        'The compensating entry must be an approved manual journal.');
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM unnest(v_dup_ids) AS dup(journal_entry_id)
       WHERE NOT EXISTS (
         SELECT 1 FROM (
           (SELECT account_code, credit AS debit, debit AS credit FROM bar_local.journal_lines WHERE entry_id = dup.journal_entry_id
            EXCEPT ALL
            SELECT account_code, debit, credit FROM bar_local.journal_lines WHERE entry_id = v_comp_id)
           UNION ALL
           (SELECT account_code, debit, credit FROM bar_local.journal_lines WHERE entry_id = v_comp_id
            EXCEPT ALL
            SELECT account_code, credit, debit FROM bar_local.journal_lines WHERE entry_id = dup.journal_entry_id)
         ) AS diff
       )
    ) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED',
        'The compensating journal does not exactly offset one of the duplicate postings.');
    END IF;

    SELECT * INTO v_existing FROM bar_local.gl_duplicate_resolutions
     WHERE business_id = v_ctx.business_id AND sale_id = v_sale_id
     FOR UPDATE;
    IF FOUND THEN
      IF v_existing.journal_entry_ids IS DISTINCT FROM v_dup_ids
         OR v_existing.compensating_journal_entry_id IS DISTINCT FROM v_comp_id THEN
        PERFORM bar_local.raise_business('GL_DUPLICATE_RESOLUTION_CONFLICT',
          'This sale already has a different GL duplicate resolution. Reconcile the evidence before resolving again.');
      END IF;
      v_result := jsonb_build_object(
        'id', v_existing.id, 'sale_id', v_sale_id,
        'journal_entry_ids', to_jsonb(v_existing.journal_entry_ids),
        'compensating_journal_entry_id', v_existing.compensating_journal_entry_id,
        'replayed', true);
      v_result := bar_local.finish_committed(v_operation_id, v_seq.commit_sequence,
        v_result, v_result,
        jsonb_build_array(jsonb_build_object('event_type', 'accounting.gl_duplicate.resolved', 'payload', v_result)),
        v_comp.entry_date);
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', v_result, 'result', v_result);
    END IF;

    PERFORM bar_local.assert_period_open(v_comp.entry_date);
    PERFORM bar_local.consume_approval((v_payload->>'approval_id')::uuid, p_approval_hash,
      'accounting.approve', v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id);

    INSERT INTO bar_local.gl_duplicate_resolutions
      (business_id, outlet_id, sale_id, journal_entry_ids, compensating_journal_entry_id,
       create_operation_id, resolved_by)
    VALUES (v_ctx.business_id, v_ctx.outlet_id, v_sale_id, v_dup_ids, v_comp_id,
            v_operation_id, v_ctx.staff_id)
    RETURNING id INTO v_resolution_id;

    v_result := jsonb_build_object(
      'id', v_resolution_id, 'sale_id', v_sale_id,
      'journal_entry_ids', to_jsonb(v_dup_ids),
      'compensating_journal_entry_id', v_comp_id);
    v_evidence := v_result || jsonb_build_object('duplicate_count', v_dup_count);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'accounting.gl_duplicate.resolved', v_operation_id,
      jsonb_build_object('duplicate_sale_gl_postings', v_dup_count), v_evidence);
    v_result := bar_local.finish_committed(v_operation_id, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'accounting.gl_duplicate.resolved', 'payload', v_evidence)),
      v_comp.entry_date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal(v_operation_id, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_gl_duplicate_resolve(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_gl_duplicate_resolve(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_gl_duplicate_resolve(text,uuid,jsonb,text,text) TO bar_local_runtime;

-- Assessment: a duplicate sale counts only while unresolved. A stored
-- resolution clears it only while its journal set still equals the
-- sale's current duplicate set exactly.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  v_definition := pg_get_functiondef(
    'bar_local.period_close_assessment(uuid,uuid,text)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');

  v_old := $old$  ) dup;$old$;
  v_new := $new$   ) dup
   WHERE NOT EXISTS (
     SELECT 1 FROM bar_local.gl_duplicate_resolutions r
      WHERE r.business_id = p_business_id AND r.sale_id = dup.source_id
        AND r.journal_entry_ids = ARRAY(
          SELECT e2.id FROM bar_local.journal_entries e2
           WHERE e2.business_id = p_business_id AND e2.source_type IN ('sale', 'pos.sale')
             AND e2.source_id = dup.source_id
           ORDER BY e2.id));$new$;
  IF (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0) <> 1 THEN
    RAISE EXCEPTION 'F01 resolution: duplicate blocker anchor changed';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
END;
$migration$;
