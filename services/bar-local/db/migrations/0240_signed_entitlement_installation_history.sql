-- F09/F15 (2026-12-13 audit, batch 01 completion): the signed-grant install
-- path must be one narrowly granted entry point that receives the exact
-- verifier digest (canonical SHA-256 over the signed document) instead of
-- recomputing a different digest in SQL, records immutable per-version
-- installation history, and keeps the entitlement signer identity separate
-- from export_key_id (0223 wrote the grant key into export_key_id).
--
-- The service remains the signature-verification boundary: only verified,
-- typed fields are passed here. A submitted digest alone is not
-- authentication, and the runtime role receives EXECUTE on this function
-- only — never direct writes to authority/audit/history tables.
--
-- Legacy compatibility: installs made through 0223 stored a digest over
-- (version|sorted features|expiry|key) and no issued time. At the same
-- version, an exact content replay (sorted features, expiry and signer all
-- equal) backfills the canonical digest and history once; any other
-- same-version content conflicts. Different content always requires a new
-- signed higher version.

ALTER TABLE bar_local.authority
  ADD COLUMN IF NOT EXISTS entitlement_canonical_digest text,
  ADD COLUMN IF NOT EXISTS entitlement_signer_key_id text,
  ADD COLUMN IF NOT EXISTS entitlement_issued_at timestamptz;

CREATE TABLE IF NOT EXISTS bar_local.entitlement_installations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  version bigint NOT NULL CHECK (version >= 1),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  signer_key_id text NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz,
  features text[] NOT NULL,
  actor_staff_id uuid,
  device_id uuid,
  installed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (business_id, version)
);
REVOKE ALL ON TABLE bar_local.entitlement_installations FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.service_install_signed_entitlement(
  p_token_hash text, p_device_id uuid, p_business_id uuid, p_version bigint,
  p_features text[], p_key_id text, p_issued_at timestamptz,
  p_expires_at timestamptz, p_digest text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context := bar_local.service_session(p_token_hash, p_device_id);
  v_current bigint;
  v_business_id uuid;
  v_current_features text[];
  v_current_expires_at timestamptz;
  v_export_key_id text;
  v_signer_key_id text;
  v_legacy_digest text;
  v_canonical_digest text;
  v_effective_signer text;
  v_legacy_new_digest text;
  v_sorted_new text[];
  v_sorted_current text[];
  v_history_digest text;
BEGIN
  IF v_ctx.role <> 'owner' THEN
    PERFORM bar_local.raise_business('CAPABILITY_DENIED', 'Only the authenticated local Bar owner may install a signed add-on grant.');
  END IF;
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'settings.manage');
  IF p_business_id IS NULL OR p_version IS NULL OR p_version < 1
     OR p_key_id IS NULL OR btrim(p_key_id) = ''
     OR p_issued_at IS NULL OR p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Signed entitlement installation requires a business, a positive version, the signer key, an issue time and the verified grant digest.');
  END IF;
  IF p_expires_at IS NOT NULL AND p_expires_at <= clock_timestamp() THEN
    PERFORM bar_local.raise_business('ENTITLEMENT_EXPIRED', 'This signed entitlement grant has expired. Request a current grant file.');
  END IF;

  SELECT entitlement_version, business_id, entitlement_features, license_expires_at,
         export_key_id, entitlement_signer_key_id, entitlement_digest, entitlement_canonical_digest
    INTO v_current, v_business_id, v_current_features, v_current_expires_at,
         v_export_key_id, v_signer_key_id, v_legacy_digest, v_canonical_digest
    FROM bar_local.authority WHERE singleton FOR UPDATE;

  IF v_ctx.business_id IS DISTINCT FROM v_business_id OR p_business_id IS DISTINCT FROM v_business_id THEN
    PERFORM bar_local.raise_business('TENANT_SCOPE_MISMATCH', 'This signed grant does not belong to the commissioned local business.');
  END IF;
  IF p_version < v_current THEN
    PERFORM bar_local.raise_business('ENTITLEMENT_VERSION_STALE', 'A newer signed entitlement is already installed.');
  END IF;

  v_sorted_new := COALESCE((SELECT array_agg(f ORDER BY f) FROM unnest(COALESCE(p_features, ARRAY[]::text[])) AS f), ARRAY[]::text[]);
  v_sorted_current := COALESCE((SELECT array_agg(f ORDER BY f) FROM unnest(COALESCE(v_current_features, ARRAY[]::text[])) AS f), ARRAY[]::text[]);
  v_legacy_new_digest := encode(sha256(convert_to(
    p_version::text || '|' ||
    COALESCE((SELECT string_agg(f, ',' ORDER BY f) FROM unnest(COALESCE(p_features, ARRAY[]::text[])) AS f), '') || '|' ||
    COALESCE(p_expires_at::text, '') || '|' || p_key_id
  , 'UTF8')), 'hex');

  IF p_version = v_current THEN
    IF v_canonical_digest IS NOT NULL THEN
      IF p_digest <> v_canonical_digest THEN
        PERFORM bar_local.raise_business('ENTITLEMENT_VERSION_CONFLICT',
          'A different signed grant is already installed at this version. Request a reissued grant with a new version.');
      END IF;
      RETURN;
    END IF;
    -- Legacy install (0223 or older) with no canonical digest: only an exact
    -- content replay may backfill provenance; anything else is a conflict.
    v_effective_signer := COALESCE(v_signer_key_id, v_export_key_id);
    IF v_sorted_current IS DISTINCT FROM v_sorted_new
       OR v_current_expires_at IS DISTINCT FROM p_expires_at
       OR v_effective_signer IS DISTINCT FROM p_key_id THEN
      PERFORM bar_local.raise_business('ENTITLEMENT_VERSION_CONFLICT',
        'A different signed grant is already installed at this version. Request a reissued grant with a new version.');
    END IF;
    SELECT digest INTO v_history_digest FROM bar_local.entitlement_installations
     WHERE business_id = v_business_id AND version = p_version;
    IF FOUND AND v_history_digest <> p_digest THEN
      PERFORM bar_local.raise_business('ENTITLEMENT_VERSION_CONFLICT',
        'A different signed grant is already installed at this version. Request a reissued grant with a new version.');
    END IF;
    INSERT INTO bar_local.entitlement_installations
      (business_id, version, digest, signer_key_id, issued_at, expires_at, features, actor_staff_id, device_id)
    VALUES (v_business_id, p_version, p_digest, p_key_id, p_issued_at, p_expires_at,
            COALESCE(p_features, ARRAY[]::text[]), v_ctx.staff_id, v_ctx.device_id)
    ON CONFLICT (business_id, version) DO NOTHING;
    UPDATE bar_local.authority
       SET entitlement_digest = v_legacy_new_digest,
           entitlement_canonical_digest = p_digest,
           entitlement_signer_key_id = p_key_id,
           entitlement_issued_at = p_issued_at
     WHERE singleton;
    RETURN;
  END IF;

  SELECT digest INTO v_history_digest FROM bar_local.entitlement_installations
   WHERE business_id = v_business_id AND version = p_version;
  IF FOUND AND v_history_digest <> p_digest THEN
    PERFORM bar_local.raise_business('ENTITLEMENT_VERSION_CONFLICT',
      'A different signed grant is already recorded at this version. Request a reissued grant with a new version.');
  END IF;

  INSERT INTO bar_local.entitlement_installations
    (business_id, version, digest, signer_key_id, issued_at, expires_at, features, actor_staff_id, device_id)
  VALUES (v_business_id, p_version, p_digest, p_key_id, p_issued_at, p_expires_at,
          COALESCE(p_features, ARRAY[]::text[]), v_ctx.staff_id, v_ctx.device_id)
  ON CONFLICT (business_id, version) DO NOTHING;

  UPDATE bar_local.authority
     SET entitlement_version = p_version,
         entitlement_features = p_features,
         license_expires_at = p_expires_at,
         entitlement_digest = v_legacy_new_digest,
         entitlement_canonical_digest = p_digest,
         entitlement_signer_key_id = p_key_id,
         entitlement_issued_at = p_issued_at
   WHERE singleton;

  INSERT INTO bar_local.audit_log (business_id, outlet_id, actor_staff_id, device_id, action, before, after)
  VALUES (v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id, 'entitlement.updated',
          jsonb_build_object('version', v_current, 'features', v_current_features,
                             'expires_at', v_current_expires_at, 'key_id', v_signer_key_id,
                             'digest', v_canonical_digest),
          jsonb_build_object('version', p_version, 'features', p_features,
                             'expires_at', p_expires_at, 'key_id', p_key_id,
                             'issued_at', p_issued_at, 'digest', p_digest));

  IF 'bar_accounting_workforce' = ANY (COALESCE(p_features, ARRAY[]::text[])) THEN
    PERFORM bar_local.seed_default_chart(v_ctx.staff_id);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.service_install_signed_entitlement(text, uuid, uuid, bigint, text[], text, timestamptz, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_install_signed_entitlement(text, uuid, uuid, bigint, text[], text, timestamptz, timestamptz, text) TO bar_local_runtime;

-- The six-argument writer is retired from the runtime surface: the signed
-- path above is the only installation route. The legacy overload remains
-- callable by the migrator owner for fixture seeding only.
REVOKE ALL ON FUNCTION bar_local.service_set_entitlement(text, uuid, bigint, text[], text, timestamptz) FROM PUBLIC, bar_local_runtime;
DELETE FROM bar_local.runtime_function_allowlist WHERE function_name = 'service_set_entitlement';
INSERT INTO bar_local.runtime_function_allowlist (function_name)
VALUES ('service_install_signed_entitlement')
ON CONFLICT (function_name) DO NOTHING;

-- The projection runs as the function owner: the runtime role has EXECUTE
-- only and no SELECT on authority/business, so the invoker-rights original
-- denied every runtime read (the signed-import path reads state first).
CREATE OR REPLACE FUNCTION bar_local.service_authority()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
  SELECT jsonb_build_object(
    'authority_id', a.authority_id, 'authority_epoch', a.authority_epoch,
    'business_id', a.business_id, 'commissioned', a.commissioned_at IS NOT NULL,
    'catalogue_version', a.catalogue_version, 'entitlement_version', a.entitlement_version,
    'entitlement_features', a.entitlement_features, 'export_key_id', a.export_key_id,
    'entitlement_signer_key_id', a.entitlement_signer_key_id,
    'entitlement_digest', a.entitlement_canonical_digest,
    'entitlement_issued_at', a.entitlement_issued_at,
    'business_name', b.name, 'currency', b.currency, 'timezone', b.timezone
  )
  FROM bar_local.authority a JOIN bar_local.business b ON b.id = a.business_id
  WHERE a.singleton;
$$;
REVOKE ALL ON FUNCTION bar_local.service_authority() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_authority() TO bar_local_runtime;
