-- 30-day trial and licence expiry for the local Bar.
-- Trading is blocked only after the trial (or an installed licence) expires,
-- while reads, export, backup and licence activation remain available so a
-- locked Bar can always recover its data or reconnect for a licence.
ALTER TABLE bar_local.authority
  ADD COLUMN IF NOT EXISTS trial_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS trial_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS license_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS license_last_seen_at timestamptz;

-- Existing Bars start their one trial from commissioning (or creation), once.
UPDATE bar_local.authority
   SET trial_started_at = COALESCE(trial_started_at, commissioned_at, created_at, now()),
       trial_expires_at = COALESCE(trial_expires_at, COALESCE(commissioned_at, created_at, now()) + interval '30 days')
 WHERE singleton AND trial_started_at IS NULL;

-- The trial clock is monotonic: a rolled-back system clock cannot extend it
-- because the greatest observed time is remembered.
CREATE OR REPLACE FUNCTION bar_local.service_license_status()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_authority bar_local.authority%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_effective timestamptz;
  v_has_license boolean;
  v_locked boolean;
  v_reason text;
  v_ends timestamptz;
  v_days integer;
BEGIN
  SELECT * INTO v_authority FROM bar_local.authority WHERE singleton FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The Bar authority is unavailable.');
  END IF;
  IF v_authority.trial_started_at IS NULL THEN
    UPDATE bar_local.authority
       SET trial_started_at = COALESCE(v_authority.commissioned_at, v_authority.created_at, v_now),
           trial_expires_at = COALESCE(v_authority.commissioned_at, v_authority.created_at, v_now) + interval '30 days'
     WHERE singleton
     RETURNING * INTO v_authority;
  END IF;
  v_effective := GREATEST(v_now, COALESCE(v_authority.license_last_seen_at, v_now));
  UPDATE bar_local.authority SET license_last_seen_at = v_effective WHERE singleton;

  v_has_license := cardinality(v_authority.entitlement_features) > 0;
  v_locked := v_effective >= v_authority.trial_expires_at
    AND NOT (v_has_license AND (v_authority.license_expires_at IS NULL OR v_effective < v_authority.license_expires_at));
  v_reason := CASE
    WHEN NOT v_locked AND v_has_license THEN 'license_active'
    WHEN NOT v_locked THEN 'trial_active'
    WHEN v_has_license THEN 'license_expired'
    ELSE 'trial_expired'
  END;
  v_ends := CASE
    WHEN v_has_license AND v_authority.license_expires_at IS NOT NULL
      AND (v_authority.license_expires_at >= v_authority.trial_expires_at OR v_effective >= v_authority.trial_expires_at)
      THEN v_authority.license_expires_at
    WHEN v_effective < v_authority.trial_expires_at THEN v_authority.trial_expires_at
    ELSE v_authority.license_expires_at
  END;
  v_days := CASE WHEN v_ends IS NULL THEN NULL
    ELSE GREATEST(0, CEIL(EXTRACT(EPOCH FROM (v_ends - v_effective)) / 86400.0)::integer) END;
  RETURN jsonb_build_object(
    'locked', v_locked,
    'reason', v_reason,
    'trial_started_at', v_authority.trial_started_at,
    'trial_expires_at', v_authority.trial_expires_at,
    'license_expires_at', v_authority.license_expires_at,
    'license_perpetual', v_has_license AND v_authority.license_expires_at IS NULL,
    'days_remaining', v_days,
    'features', to_jsonb(v_authority.entitlement_features),
    'server_time', v_now
  );
END;
$$;
REVOKE ALL ON FUNCTION bar_local.service_license_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_license_status() TO bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.service_assert_trading_license()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE v_status jsonb := bar_local.service_license_status();
BEGIN
  IF (v_status->>'locked')::boolean THEN
    PERFORM bar_local.raise_business('LICENSE_REQUIRED',
      'The 30-day trial or licence has expired. Your data is safe: export it or connect this Bar to your account to receive a licence.');
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.service_assert_trading_license() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_assert_trading_license() TO bar_local_runtime;

-- Same owner-only contract as 0177, plus the signed grant's expiry so an
-- expired licence cannot keep working after activation.
CREATE OR REPLACE FUNCTION bar_local.service_set_entitlement(
  p_token_hash text, p_device_id uuid, p_version bigint, p_features text[],
  p_key_id text, p_expires_at timestamptz
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_ctx bar_local.session_context := bar_local.service_session(p_token_hash, p_device_id);
  v_current bigint;
BEGIN
  IF v_ctx.role <> 'owner' THEN
    PERFORM bar_local.raise_business('CAPABILITY_DENIED', 'Only the authenticated local Bar owner may install a signed add-on grant.');
  END IF;
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'settings.manage');
  SELECT entitlement_version INTO v_current FROM bar_local.authority WHERE singleton FOR UPDATE;
  IF p_version < v_current THEN
    PERFORM bar_local.raise_business('ENTITLEMENT_VERSION_STALE', 'A newer signed entitlement is already installed.');
  END IF;
  UPDATE bar_local.authority
     SET entitlement_version = p_version,
         entitlement_features = p_features,
         license_expires_at = p_expires_at,
         export_key_id = COALESCE(p_key_id, export_key_id)
   WHERE singleton;
  INSERT INTO bar_local.audit_log (business_id, outlet_id, actor_staff_id, device_id, action, after)
  VALUES (v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id, 'entitlement.updated',
          jsonb_build_object('version', p_version, 'features', p_features, 'key_id', p_key_id, 'expires_at', p_expires_at));
END;
$$;
GRANT EXECUTE ON FUNCTION bar_local.service_set_entitlement(text, uuid, bigint, text[], text, timestamptz) TO bar_local_runtime;

INSERT INTO bar_local.runtime_function_allowlist (function_name)
VALUES ('service_license_status'), ('service_assert_trading_license')
ON CONFLICT (function_name) DO NOTHING;
