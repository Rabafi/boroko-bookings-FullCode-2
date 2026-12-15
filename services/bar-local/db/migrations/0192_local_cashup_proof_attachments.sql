-- Small, outlet-scoped proof files for the original Local Bar cash-up review.
-- File bytes live in PostgreSQL so a local base backup carries the evidence.
-- The append-only table is reachable only through the authenticated functions.

CREATE TABLE bar_local.cashup_proof_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  cashup_id uuid NOT NULL REFERENCES bar_local.cashups(id),
  uploaded_by uuid NOT NULL REFERENCES bar_local.staff(id),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  file_name text NOT NULL CHECK (length(btrim(file_name)) BETWEEN 1 AND 120),
  mime_type text NOT NULL CHECK (mime_type IN ('application/pdf','image/jpeg','image/png')),
  byte_count integer NOT NULL CHECK (byte_count BETWEEN 1 AND 614400),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  content bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (cashup_id, sha256),
  CHECK (octet_length(content) = byte_count)
);
ALTER TABLE bar_local.cashup_proof_attachments OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.cashup_proof_attachments FROM PUBLIC, bar_local_runtime;
CREATE INDEX cashup_proof_attachments_scope_idx
  ON bar_local.cashup_proof_attachments (business_id, outlet_id, cashup_id, id);

CREATE FUNCTION bar_local.cmd_cashup_proof_attach(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text,
  p_approval_hash text DEFAULT NULL, p_file_content bytea DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_cashup bar_local.cashups%ROWTYPE;
  v_cashup_after jsonb;
  v_file_name text := v_payload->>'file_name';
  v_mime text := v_payload->>'mime_type';
  v_byte_count integer := NULLIF(v_payload->>'byte_count','')::integer;
  v_sha256 text := v_payload->>'sha256';
  v_id uuid;
  v_created_at timestamptz;
  v_business_date date;
  v_result jsonb;
  v_error jsonb;
  v_code text;
  v_message text;
  v_existing_count integer;
  v_existing_bytes bigint;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.cashup');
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
    IF p_file_content IS NULL OR v_file_name IS NULL OR v_mime IS NULL OR v_sha256 IS NULL
       OR v_byte_count IS NULL OR v_byte_count < 1 OR v_byte_count > 614400
       OR octet_length(p_file_content) <> v_byte_count
       OR v_sha256 !~ '^[a-f0-9]{64}$'
       OR encode(sha256(p_file_content), 'hex') <> v_sha256
       OR v_file_name IS NULL OR length(btrim(v_file_name)) NOT BETWEEN 1 AND 120
       OR v_file_name ~ '[[:cntrl:]]' OR position('/' IN v_file_name) > 0 OR position(chr(92) IN v_file_name) > 0
       OR v_mime NOT IN ('application/pdf','image/jpeg','image/png') THEN
      PERFORM bar_local.raise_business('CASHUP_PROOF_INVALID', 'The proof file name, type, size or SHA-256 does not match the selected file. No attachment was saved.');
    END IF;
    IF (v_mime = 'application/pdf' AND encode(substring(p_file_content FROM 1 FOR 5), 'hex') <> '255044462d')
       OR (v_mime = 'image/jpeg' AND encode(substring(p_file_content FROM 1 FOR 3), 'hex') <> 'ffd8ff')
       OR (v_mime = 'image/png' AND encode(substring(p_file_content FROM 1 FOR 8), 'hex') <> '89504e470d0a1a0a') THEN
      PERFORM bar_local.raise_business('CASHUP_PROOF_TYPE_MISMATCH', 'The selected file contents do not match its PDF, JPG or PNG type. No attachment was saved.');
    END IF;
    SELECT * INTO v_cashup FROM bar_local.cashups
     WHERE id = (v_payload->>'cashup_id')::uuid
       AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('CASHUP_NOT_FOUND', 'This cash-up is not available in the signed-in Bar outlet. Refresh the review queue.');
    END IF;
    IF v_cashup.status <> 'submitted' THEN
      PERFORM bar_local.raise_business('CASHUP_PROOF_CLOSED', 'Proof can only be attached while this cash-up is awaiting a manager decision.');
    END IF;
    SELECT count(*)::integer, COALESCE(sum(byte_count),0)::bigint INTO v_existing_count, v_existing_bytes
      FROM bar_local.cashup_proof_attachments
     WHERE cashup_id = v_cashup.id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id;
    IF v_existing_count >= 50 OR v_existing_bytes + v_byte_count > 5242880 THEN
      PERFORM bar_local.raise_business('CASHUP_PROOF_LIMIT', 'This cash-up has reached its proof storage limit. Keep the existing evidence and ask the owner before changing it.');
    END IF;
    INSERT INTO bar_local.cashup_proof_attachments
      (business_id, outlet_id, cashup_id, uploaded_by, operation_id, file_name, mime_type, byte_count, sha256, content)
    VALUES (v_ctx.business_id, v_ctx.outlet_id, v_cashup.id, v_ctx.staff_id,
      (p_envelope->>'operation_id')::uuid, v_file_name, v_mime, v_byte_count, v_sha256, p_file_content)
    RETURNING id, created_at INTO v_id, v_created_at;
    UPDATE bar_local.cashups
       SET proof_refs = proof_refs || jsonb_build_array(jsonb_build_object('attachment_id', v_id,
         'file_name', v_file_name, 'mime_type', v_mime, 'byte_count', v_byte_count, 'sha256', v_sha256))
     WHERE id = v_cashup.id
     RETURNING to_jsonb(cashups.*) INTO v_cashup_after;
    v_result := jsonb_build_object('attachment_id', v_id, 'cashup_id', v_cashup.id,
      'file_name', v_file_name, 'mime_type', v_mime, 'byte_count', v_byte_count,
      'sha256', v_sha256, 'created_at', v_created_at);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'cashup.proof.attached', (p_envelope->>'operation_id')::uuid, to_jsonb(v_cashup),
      jsonb_build_object('cashup', v_cashup_after, 'attachment', v_result));
    SELECT business_date INTO v_business_date FROM bar_local.shifts WHERE id = v_cashup.shift_id;
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result, NULL, v_business_date);
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION
    WHEN unique_violation THEN
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, 'CASHUP_PROOF_DUPLICATE', 'This proof file is already attached to the cash-up. Refresh the proof list before choosing another file.');
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_cashup_proof_attach(text,uuid,jsonb,text,text,bytea) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_cashup_proof_attach(text,uuid,jsonb,text,text,bytea) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_cashup_proof_attach(text,uuid,jsonb,text,text,bytea) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_cashup_proof_attach') ON CONFLICT DO NOTHING;

-- Extend the existing dispatcher rather than adding a parallel authority path.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_cashup_proofs;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_cashup_proofs(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_outlet uuid;
  v_cashup uuid;
  v_attachment uuid;
  v_limit integer;
  v_watermark bigint;
  v_data jsonb := '[]'::jsonb;
  v_has_more boolean := false;
  v_next text;
  v_as_of text;
  v_scope jsonb;
BEGIN
  IF p_query NOT IN ('cashup.proof_attachments','cashup.proof_content') THEN
    RETURN bar_local.query_dispatch_before_cashup_proofs(
      p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
  END IF;
  c := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities, 'pos.cashup');
  v_outlet := bar_local.query_outlet(c, v_filters);
  v_cashup := NULLIF(v_filters->>'cashup_id','')::uuid;
  IF v_cashup IS NULL OR NOT EXISTS (SELECT 1 FROM bar_local.cashups x
      WHERE x.id = v_cashup AND x.business_id = c.business_id AND x.outlet_id = v_outlet) THEN
    PERFORM bar_local.raise_business('CASHUP_NOT_FOUND', 'This cash-up is not available in the signed-in Bar outlet. Refresh the review queue.');
  END IF;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of := to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope := jsonb_build_object('business_id', c.business_id, 'outlet_id', v_outlet,
    'actor_staff_id', c.staff_id, 'role', c.role, 'device_id', c.device_id);
  IF p_query = 'cashup.proof_attachments' THEN
    v_limit := bar_local.query_limit(v_filters, 50, 100);
    SELECT COALESCE(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.id), '[]'::jsonb) INTO v_data
      FROM (
        SELECT a.id, a.cashup_id, a.file_name, a.mime_type, a.byte_count, a.sha256, a.uploaded_by, a.created_at
          FROM bar_local.cashup_proof_attachments a
         WHERE a.cashup_id = v_cashup AND a.business_id = c.business_id AND a.outlet_id = v_outlet
           AND (v_filters->>'cursor' IS NULL OR a.id::text > v_filters->>'cursor')
         ORDER BY a.id LIMIT v_limit + 1
      ) x;
    IF jsonb_array_length(v_data) > v_limit THEN
      v_data := v_data - v_limit;
      v_has_more := true;
      v_next := v_data->(v_limit - 1)->>'id';
    END IF;
  ELSE
    v_attachment := NULLIF(v_filters->>'attachment_id','')::uuid;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'cashup_id', a.cashup_id,
      'file_name', a.file_name, 'mime_type', a.mime_type, 'byte_count', a.byte_count,
      'sha256', a.sha256, 'created_at', a.created_at,
      'file_bytes_b64', replace(encode(a.content, 'base64'), E'\n', ''))), '[]'::jsonb)
      INTO v_data
      FROM bar_local.cashup_proof_attachments a
     WHERE a.id = v_attachment AND a.cashup_id = v_cashup
       AND a.business_id = c.business_id AND a.outlet_id = v_outlet
       AND encode(sha256(a.content), 'hex') = a.sha256;
  END IF;
  RETURN jsonb_build_object('data', v_data,
    'pagination', jsonb_build_object('next_cursor', v_next, 'has_more', v_has_more),
    'snapshot_watermark', COALESCE(v_watermark, 0), 'scope', v_scope, 'as_of', v_as_of,
    'complete', NOT v_has_more, 'unavailable', '[]'::jsonb);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
