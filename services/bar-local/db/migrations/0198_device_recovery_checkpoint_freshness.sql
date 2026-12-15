-- Permit a till to append a newly signed freshness attestation when its
-- journal watermark is unchanged. Each package remains immutable and signed.
BEGIN;

DO $$
DECLARE
  v_constraint text;
BEGIN
  SELECT c.conname INTO v_constraint
    FROM pg_constraint c
   WHERE c.conrelid = 'bar_local.device_recovery_checkpoints'::regclass
     AND c.contype = 'u'
     AND pg_get_constraintdef(c.oid) = 'UNIQUE (authority_id, authority_epoch, device_id, last_sequence)';
  IF v_constraint IS NOT NULL THEN
    EXECUTE format('ALTER TABLE bar_local.device_recovery_checkpoints DROP CONSTRAINT %I', v_constraint);
  END IF;
END;
$$;

CREATE INDEX device_recovery_checkpoints_freshest_watermark_idx
  ON bar_local.device_recovery_checkpoints (authority_id, authority_epoch, device_id, last_sequence DESC, acknowledged_at DESC);

CREATE OR REPLACE FUNCTION bar_local.service_store_device_recovery_checkpoint(
  p_token_hash text,
  p_device_id uuid,
  p_authority_id uuid,
  p_authority_epoch bigint,
  p_business_id uuid,
  p_outlet_id uuid,
  p_package_id uuid,
  p_first_sequence bigint,
  p_last_sequence bigint,
  p_row_count integer,
  p_journal_sha256 text,
  p_ciphertext_sha256 text,
  p_exported_at timestamptz,
  p_key_fingerprint text,
  p_envelope jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_authority bar_local.authority%ROWTYPE;
  v_session bar_local.sessions%ROWTYPE;
  v_context bar_local.session_context;
  v_device bar_local.devices%ROWTYPE;
  v_existing bar_local.device_recovery_checkpoints%ROWTYPE;
  v_acknowledged_at timestamptz;
  v_watermark_refresh boolean := false;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' OR p_device_id IS NULL
     OR p_authority_id IS NULL OR p_authority_epoch IS NULL OR p_business_id IS NULL OR p_outlet_id IS NULL
     OR p_package_id IS NULL OR p_first_sequence IS NULL OR p_last_sequence IS NULL OR p_row_count IS NULL
     OR p_row_count < 0 OR p_row_count > 20000 OR p_first_sequence <> (CASE WHEN p_row_count = 0 THEN 0 ELSE 1 END)
     OR p_last_sequence <> p_row_count OR p_journal_sha256 IS NULL OR p_journal_sha256 !~ '^[a-f0-9]{64}$'
     OR p_ciphertext_sha256 IS NULL OR p_ciphertext_sha256 !~ '^[a-f0-9]{64}$'
     OR p_key_fingerprint IS NULL OR p_key_fingerprint !~ '^[a-f0-9]{64}$' OR p_exported_at IS NULL
     OR p_envelope IS NULL OR jsonb_typeof(p_envelope) <> 'object'
     OR jsonb_object_length(CASE WHEN jsonb_typeof(p_envelope) = 'object' THEN p_envelope ELSE '{}'::jsonb END) <> 11
     OR NOT (p_envelope ?& ARRAY['format','version','scope','package_id','sequence','exported_at','key_fingerprint','encryption','ciphertext_b64','ciphertext_sha256','signature_b64'])
     OR p_envelope->>'format' IS DISTINCT FROM 'bar-local-recovery-checkpoint-v1'
     OR p_envelope->>'version' IS DISTINCT FROM '1'
     OR p_envelope->>'package_id' IS DISTINCT FROM p_package_id::text OR p_envelope->>'exported_at' IS NULL
     OR p_envelope->>'key_fingerprint' IS DISTINCT FROM p_key_fingerprint
     OR p_envelope->>'ciphertext_sha256' IS DISTINCT FROM p_ciphertext_sha256
     OR length(COALESCE(p_envelope->>'ciphertext_b64','')) < 4 OR length(p_envelope->>'ciphertext_b64') > 27962028
     OR p_envelope->>'signature_b64' IS NULL OR length(p_envelope->>'signature_b64') <> 88
     OR p_envelope->'scope'->>'business_id' IS DISTINCT FROM p_business_id::text
     OR p_envelope->'scope'->>'authority_id' IS DISTINCT FROM p_authority_id::text
     OR p_envelope->'scope'->>'authority_epoch' IS DISTINCT FROM p_authority_epoch::text
     OR p_envelope->'scope'->>'outlet_id' IS DISTINCT FROM p_outlet_id::text
     OR p_envelope->'scope'->>'device_id' IS DISTINCT FROM p_device_id::text
     OR p_envelope->'sequence'->>'first' IS DISTINCT FROM p_first_sequence::text
     OR p_envelope->'sequence'->>'last' IS DISTINCT FROM p_last_sequence::text
     OR p_envelope->'sequence'->>'row_count' IS DISTINCT FROM p_row_count::text
     OR p_envelope->'sequence'->>'log_sha256' IS DISTINCT FROM p_journal_sha256
     OR p_envelope->'encryption'->>'algorithm' IS DISTINCT FROM 'X25519-HKDF-SHA256-AES-256-GCM' THEN
    PERFORM bar_local.raise_business('RECOVERY_CHECKPOINT_INVALID', 'The encrypted till checkpoint metadata is incomplete or inconsistent.');
  END IF;

  SELECT * INTO v_authority FROM bar_local.authority WHERE singleton FOR SHARE;
  IF NOT FOUND OR v_authority.authority_id <> p_authority_id OR v_authority.authority_epoch <> p_authority_epoch
     OR v_authority.business_id <> p_business_id THEN
    PERFORM bar_local.raise_business('WRONG_AUTHORITY_EPOCH', 'The checkpoint does not target this current Bar authority and epoch.');
  END IF;
  SELECT * INTO v_session FROM bar_local.sessions
   WHERE token_hash = p_token_hash AND device_id = p_device_id FOR SHARE;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('AUTH_INVALID', 'The checkpoint session or paired till is unavailable.');
  END IF;
  v_context := bar_local.current_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_business_id, p_outlet_id);
  SELECT * INTO v_device FROM bar_local.devices WHERE id = p_device_id FOR UPDATE;
  IF NOT FOUND OR v_device.status <> 'active' OR v_device.business_id <> p_business_id OR v_device.outlet_id <> p_outlet_id
     OR v_device.journal_public_key IS NULL OR v_device.journal_public_key_fingerprint <> p_key_fingerprint THEN
    PERFORM bar_local.raise_business('RECOVERY_CHECKPOINT_KEY_MISMATCH', 'The checkpoint signer is not the active registered key for this paired till.');
  END IF;

  SELECT * INTO v_existing FROM bar_local.device_recovery_checkpoints
   WHERE authority_id = p_authority_id AND authority_epoch = p_authority_epoch
     AND device_id = p_device_id AND package_id = p_package_id;
  IF FOUND THEN
    IF v_existing.business_id = p_business_id AND v_existing.outlet_id = p_outlet_id
       AND v_existing.first_sequence = p_first_sequence AND v_existing.last_sequence = p_last_sequence
       AND v_existing.row_count = p_row_count AND v_existing.journal_sha256 = p_journal_sha256
       AND v_existing.ciphertext_sha256 = p_ciphertext_sha256 AND v_existing.key_fingerprint = p_key_fingerprint
       AND v_existing.exported_at = p_exported_at AND v_existing.envelope = p_envelope THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'replayed', 'checkpoint', jsonb_build_object(
        'package_id', v_existing.package_id, 'business_id', v_existing.business_id,
        'authority_id', v_existing.authority_id, 'authority_epoch', v_existing.authority_epoch,
        'outlet_id', v_existing.outlet_id, 'device_id', v_existing.device_id,
        'sequence', jsonb_build_object('first', v_existing.first_sequence, 'last', v_existing.last_sequence,
          'row_count', v_existing.row_count, 'log_sha256', v_existing.journal_sha256),
        'ciphertext_sha256', v_existing.ciphertext_sha256, 'acknowledged_at', v_existing.acknowledged_at));
    END IF;
    PERFORM bar_local.raise_business('RECOVERY_CHECKPOINT_PACKAGE_CONFLICT', 'This checkpoint package ID was already used with different content. Preserve the original evidence.');
  END IF;

  SELECT * INTO v_existing FROM bar_local.device_recovery_checkpoints
   WHERE authority_id = p_authority_id AND authority_epoch = p_authority_epoch AND device_id = p_device_id
   ORDER BY last_sequence DESC, acknowledged_at DESC LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    IF p_last_sequence < v_existing.last_sequence THEN
      PERFORM bar_local.raise_business('RECOVERY_CHECKPOINT_STALE', 'This till checkpoint is older than the latest acknowledged journal watermark.');
    ELSIF p_last_sequence = v_existing.last_sequence THEN
      IF v_existing.business_id <> p_business_id OR v_existing.outlet_id <> p_outlet_id
         OR v_existing.row_count <> p_row_count OR v_existing.journal_sha256 <> p_journal_sha256
         OR v_existing.key_fingerprint <> p_key_fingerprint THEN
        PERFORM bar_local.raise_business('RECOVERY_CHECKPOINT_WATERMARK_CONFLICT', 'The same till watermark has different signed journal content or device scope. Preserve both packages.');
      END IF;
      IF p_exported_at <= v_existing.exported_at THEN
        PERFORM bar_local.raise_business('RECOVERY_CHECKPOINT_STALE', 'A same-watermark freshness checkpoint must be newly signed after the latest accepted export.');
      END IF;
      v_watermark_refresh := true;
    END IF;
  END IF;

  INSERT INTO bar_local.device_recovery_checkpoints (
    business_id, authority_id, authority_epoch, outlet_id, device_id, package_id,
    first_sequence, last_sequence, row_count, journal_sha256, ciphertext_sha256,
    key_fingerprint, exported_at, envelope
  ) VALUES (
    p_business_id, p_authority_id, p_authority_epoch, p_outlet_id, p_device_id, p_package_id,
    p_first_sequence, p_last_sequence, p_row_count, p_journal_sha256, p_ciphertext_sha256,
    p_key_fingerprint, p_exported_at, p_envelope
  ) RETURNING acknowledged_at INTO v_acknowledged_at;

  INSERT INTO bar_local.audit_log (business_id, outlet_id, actor_staff_id, device_id, action, after)
  VALUES (p_business_id, p_outlet_id, v_context.staff_id, p_device_id, 'recovery.device_checkpoint_acknowledged',
    jsonb_build_object('package_id', p_package_id, 'authority_epoch', p_authority_epoch,
      'last_sequence', p_last_sequence, 'row_count', p_row_count,
      'journal_sha256', p_journal_sha256, 'ciphertext_sha256', p_ciphertext_sha256,
      'watermark_refresh', v_watermark_refresh));

  RETURN jsonb_build_object('ok', true, 'outcome', 'stored', 'checkpoint', jsonb_build_object(
    'package_id', p_package_id, 'business_id', p_business_id, 'authority_id', p_authority_id,
    'authority_epoch', p_authority_epoch, 'outlet_id', p_outlet_id, 'device_id', p_device_id,
    'sequence', jsonb_build_object('first', p_first_sequence, 'last', p_last_sequence,
      'row_count', p_row_count, 'log_sha256', p_journal_sha256),
    'ciphertext_sha256', p_ciphertext_sha256, 'acknowledged_at', v_acknowledged_at));
END;
$$;
ALTER FUNCTION bar_local.service_store_device_recovery_checkpoint(text,uuid,uuid,bigint,uuid,uuid,uuid,bigint,bigint,integer,text,text,timestamptz,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_store_device_recovery_checkpoint(text,uuid,uuid,bigint,uuid,uuid,uuid,bigint,bigint,integer,text,text,timestamptz,text,jsonb) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.service_store_device_recovery_checkpoint(text,uuid,uuid,bigint,uuid,uuid,uuid,bigint,bigint,integer,text,text,timestamptz,text,jsonb) TO bar_local_runtime;

COMMIT;
