-- Bind a device-local Ed25519 journal identity to the already paired device
-- credential. Existing device IDs and token hashes are intentionally retained.
BEGIN;

ALTER TABLE bar_local.devices
  ADD COLUMN IF NOT EXISTS journal_public_key text,
  ADD COLUMN IF NOT EXISTS journal_public_key_fingerprint text;

ALTER TABLE bar_local.devices
  DROP CONSTRAINT IF EXISTS devices_journal_public_key_fingerprint_check;
ALTER TABLE bar_local.devices
  ADD CONSTRAINT devices_journal_public_key_fingerprint_check
  CHECK (journal_public_key_fingerprint IS NULL OR journal_public_key_fingerprint ~ '^[0-9a-f]{64}$');
ALTER TABLE bar_local.devices
  DROP CONSTRAINT IF EXISTS devices_journal_key_pair_check;
ALTER TABLE bar_local.devices
  ADD CONSTRAINT devices_journal_key_pair_check
  CHECK ((journal_public_key IS NULL) = (journal_public_key_fingerprint IS NULL));

CREATE OR REPLACE FUNCTION bar_local.service_register_device_journal_key(
  p_device_id uuid,
  p_token_hash text,
  p_public_key text,
  p_fingerprint text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_device bar_local.devices%ROWTYPE;
BEGIN
  IF p_device_id IS NULL OR p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
     OR p_public_key IS NULL OR length(p_public_key) NOT BETWEEN 80 AND 4096
     OR p_fingerprint IS NULL OR p_fingerprint !~ '^[0-9a-f]{64}$' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A paired device and valid Ed25519 journal public key are required.');
  END IF;
  SELECT * INTO v_device FROM bar_local.devices
   WHERE id = p_device_id AND token_hash = p_token_hash FOR UPDATE;
  IF NOT FOUND OR v_device.status <> 'active' THEN
    PERFORM bar_local.raise_business('DEVICE_REVOKED', 'The paired device credential is unavailable or revoked.');
  END IF;
  IF v_device.journal_public_key IS NOT NULL THEN
    IF v_device.journal_public_key = p_public_key
       AND v_device.journal_public_key_fingerprint = p_fingerprint THEN
      RETURN jsonb_build_object('registered', true, 'replayed', true,
        'device_id', v_device.id, 'business_id', v_device.business_id,
        'outlet_id', v_device.outlet_id, 'public_key_fingerprint', p_fingerprint);
    END IF;
    PERFORM bar_local.raise_business('DEVICE_JOURNAL_KEY_CONFLICT', 'This device already has a different registered journal key. Key rotation requires the approved device-repair process.');
  END IF;
  UPDATE bar_local.devices
     SET journal_public_key = p_public_key,
         journal_public_key_fingerprint = p_fingerprint
   WHERE id = v_device.id;
  INSERT INTO bar_local.audit_log (business_id, outlet_id, device_id, action, after)
  VALUES (v_device.business_id, v_device.outlet_id, v_device.id,
    'device.journal_key_registered', jsonb_build_object('public_key_fingerprint', p_fingerprint));
  RETURN jsonb_build_object('registered', true, 'replayed', false,
    'device_id', v_device.id, 'business_id', v_device.business_id,
    'outlet_id', v_device.outlet_id, 'public_key_fingerprint', p_fingerprint);
END;
$$;

REVOKE ALL ON FUNCTION bar_local.service_register_device_journal_key(uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_register_device_journal_key(uuid,text,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist (function_name)
VALUES ('service_register_device_journal_key') ON CONFLICT (function_name) DO NOTHING;

COMMIT;
