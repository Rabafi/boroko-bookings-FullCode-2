-- Append-only encrypted till journal watermarks for Bar recovery package
-- collection. This table stores ciphertext and signed metadata only.
BEGIN;

CREATE TABLE bar_local.device_recovery_checkpoints (
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  authority_id uuid NOT NULL,
  authority_epoch bigint NOT NULL CHECK (authority_epoch > 0),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  device_id uuid NOT NULL REFERENCES bar_local.devices(id),
  package_id uuid NOT NULL,
  first_sequence bigint NOT NULL CHECK (first_sequence >= 0),
  last_sequence bigint NOT NULL CHECK (last_sequence >= 0),
  row_count integer NOT NULL CHECK (row_count BETWEEN 0 AND 20000),
  journal_sha256 text NOT NULL CHECK (journal_sha256 ~ '^[a-f0-9]{64}$'),
  ciphertext_sha256 text NOT NULL CHECK (ciphertext_sha256 ~ '^[a-f0-9]{64}$'),
  key_fingerprint text NOT NULL CHECK (key_fingerprint ~ '^[a-f0-9]{64}$'),
  exported_at timestamptz NOT NULL,
  acknowledged_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  envelope jsonb NOT NULL,
  PRIMARY KEY (authority_id, authority_epoch, device_id, package_id),
  UNIQUE (authority_id, authority_epoch, device_id, last_sequence),
  CHECK (first_sequence = CASE WHEN row_count = 0 THEN 0 ELSE 1 END),
  CHECK (last_sequence = row_count),
  CHECK (jsonb_typeof(envelope) = 'object'),
  CHECK (envelope->>'format' = 'bar-local-recovery-checkpoint-v1'),
  CHECK (envelope->>'ciphertext_sha256' = ciphertext_sha256),
  CHECK (envelope->>'key_fingerprint' = key_fingerprint)
);

ALTER TABLE bar_local.device_recovery_checkpoints OWNER TO bar_local_migrator;
REVOKE ALL ON TABLE bar_local.device_recovery_checkpoints FROM PUBLIC, bar_local_runtime;
CREATE INDEX device_recovery_checkpoints_latest_idx
  ON bar_local.device_recovery_checkpoints (business_id, device_id, authority_epoch, last_sequence DESC, acknowledged_at DESC);

CREATE OR REPLACE FUNCTION bar_local.prevent_device_recovery_checkpoint_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, bar_local AS $$
BEGIN
  RAISE EXCEPTION 'Encrypted till recovery checkpoint evidence is append-only.' USING ERRCODE = '55000';
END;
$$;
ALTER FUNCTION bar_local.prevent_device_recovery_checkpoint_mutation() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.prevent_device_recovery_checkpoint_mutation() FROM PUBLIC, bar_local_runtime;
CREATE TRIGGER device_recovery_checkpoints_immutable
  BEFORE UPDATE OR DELETE ON bar_local.device_recovery_checkpoints
  FOR EACH ROW EXECUTE FUNCTION bar_local.prevent_device_recovery_checkpoint_mutation();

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
  v_latest_sequence bigint;
  v_acknowledged_at timestamptz;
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

  SELECT max(last_sequence) INTO v_latest_sequence FROM bar_local.device_recovery_checkpoints
   WHERE authority_id = p_authority_id AND authority_epoch = p_authority_epoch AND device_id = p_device_id;
  IF v_latest_sequence IS NOT NULL AND p_last_sequence <= v_latest_sequence THEN
    IF p_last_sequence = v_latest_sequence THEN
      PERFORM bar_local.raise_business('RECOVERY_CHECKPOINT_WATERMARK_CONFLICT', 'A different package already owns this till journal watermark.');
    END IF;
    PERFORM bar_local.raise_business('RECOVERY_CHECKPOINT_STALE', 'This till checkpoint is older than the latest acknowledged journal watermark.');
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
      'journal_sha256', p_journal_sha256, 'ciphertext_sha256', p_ciphertext_sha256));

  RETURN jsonb_build_object('ok', true, 'outcome', 'stored', 'checkpoint', jsonb_build_object(
    'package_id', p_package_id, 'business_id', p_business_id, 'authority_id', p_authority_id,
    'authority_epoch', p_authority_epoch, 'outlet_id', p_outlet_id, 'device_id', p_device_id,
    'sequence', jsonb_build_object('first', p_first_sequence, 'last', p_last_sequence,
      'row_count', p_row_count, 'log_sha256', p_journal_sha256),
    'ciphertext_sha256', p_ciphertext_sha256, 'acknowledged_at', v_acknowledged_at));
END;
$$;
ALTER FUNCTION bar_local.service_store_device_recovery_checkpoint(text,uuid,uuid,bigint,uuid,uuid,uuid,bigint,bigint,integer,text,text,timestamptz,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_store_device_recovery_checkpoint(text,uuid,uuid,bigint,uuid,uuid,uuid,bigint,bigint,integer,text,text,timestamptz,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_store_device_recovery_checkpoint(text,uuid,uuid,bigint,uuid,uuid,uuid,bigint,bigint,integer,text,text,timestamptz,text,jsonb) TO bar_local_runtime;

-- Owner-only server-side collector contract. Each registered device appears
-- exactly once; checkpoint is null if that device has never acknowledged an
-- encrypted snapshot. A zero-length devices array is the only verified-empty
-- inventory. Callers must not treat missing checkpoints as an empty journal.
CREATE OR REPLACE FUNCTION bar_local.service_list_device_recovery_checkpoints(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_authority bar_local.authority%ROWTYPE;
  v_session bar_local.sessions%ROWTYPE;
  v_context bar_local.session_context;
  v_business_id uuid;
  v_outlet_id uuid;
  v_result jsonb;
BEGIN
  SELECT * INTO v_authority FROM bar_local.authority WHERE singleton;
  IF NOT FOUND OR v_authority.authority_id <> p_authority_id OR v_authority.authority_epoch <> p_authority_epoch THEN
    PERFORM bar_local.raise_business('WRONG_AUTHORITY_EPOCH', 'The requested checkpoint inventory is not for the current Bar authority epoch.');
  END IF;
  SELECT * INTO v_session FROM bar_local.sessions
   WHERE token_hash = p_token_hash AND device_id = p_device_id FOR SHARE;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('AUTH_INVALID', 'The checkpoint inventory session is unavailable.');
  END IF;
  v_business_id := v_session.business_id;
  v_outlet_id := v_session.outlet_id;
  v_context := bar_local.current_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch, v_business_id, v_outlet_id);
  IF v_context.role <> 'owner' THEN
    PERFORM bar_local.raise_business('CAPABILITY_DENIED', 'Only the local Bar owner may inspect the recovery checkpoint inventory.');
  END IF;
  PERFORM bar_local.assert_capability(v_context.capabilities, 'backup.manage');
  IF v_business_id <> v_authority.business_id THEN
    PERFORM bar_local.raise_business('TENANT_SCOPE_MISMATCH', 'The authenticated owner belongs to a different Bar.');
  END IF;

  SELECT jsonb_build_object(
    'scope', jsonb_build_object('business_id', v_authority.business_id,
      'authority_id', v_authority.authority_id, 'authority_epoch', v_authority.authority_epoch),
    'generated_at', clock_timestamp(),
    'expected_device_count', count(d.id),
    'devices', COALESCE(jsonb_agg(jsonb_build_object(
      'device_id', d.id, 'outlet_id', d.outlet_id, 'status', d.status,
      'journal_key_fingerprint', d.journal_public_key_fingerprint,
      'checkpoint', CASE WHEN c.package_id IS NULL THEN NULL ELSE jsonb_build_object(
        'package_id', c.package_id,
        'sequence', jsonb_build_object('first', c.first_sequence, 'last', c.last_sequence,
          'row_count', c.row_count, 'log_sha256', c.journal_sha256),
        'exported_at', c.exported_at, 'ciphertext_sha256', c.ciphertext_sha256,
        'acknowledged_at', c.acknowledged_at, 'envelope', c.envelope
      ) END
    ) ORDER BY d.id), '[]'::jsonb)
  ) INTO v_result
  FROM bar_local.devices d
  LEFT JOIN LATERAL (
    SELECT checkpoint.* FROM bar_local.device_recovery_checkpoints checkpoint
    WHERE checkpoint.authority_id = v_authority.authority_id
      AND checkpoint.authority_epoch = v_authority.authority_epoch
      AND checkpoint.business_id = v_authority.business_id
      AND checkpoint.device_id = d.id
    ORDER BY checkpoint.last_sequence DESC, checkpoint.acknowledged_at DESC
    LIMIT 1
  ) c ON true
  WHERE d.business_id = v_authority.business_id;
  RETURN v_result;
END;
$$;
ALTER FUNCTION bar_local.service_list_device_recovery_checkpoints(text,uuid,uuid,bigint) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_list_device_recovery_checkpoints(text,uuid,uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_list_device_recovery_checkpoints(text,uuid,uuid,bigint) TO bar_local_runtime;

INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES
  ('service_store_device_recovery_checkpoint'),
  ('service_list_device_recovery_checkpoints')
ON CONFLICT (function_name) DO NOTHING;

COMMIT;
