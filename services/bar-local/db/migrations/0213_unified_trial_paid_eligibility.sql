-- Unified effective eligibility for trial vs paid grants.
--
-- assert_feature and source_posting_enabled previously disagreed with the
-- trading lock and the shell projection: an expired paid grant denied
-- feature access even while the trial was still live, and automatic source
-- posting checked only stored feature membership. Both now use ONE decision:
-- live paid membership OR live trial, evaluated on the monotonic effective
-- time (greatest wall clock, last-seen). Posted history is never rewritten.

CREATE OR REPLACE FUNCTION bar_local.assert_feature(p_feature text)
RETURNS void LANGUAGE plpgsql AS $body$
DECLARE
  v_features text[];
  v_trial_expires timestamptz;
  v_license_expires timestamptz;
  v_last_seen timestamptz;
  v_effective timestamptz := clock_timestamp();
BEGIN
  IF p_feature IS NULL OR p_feature = '' THEN RETURN; END IF;
  SELECT entitlement_features, trial_expires_at, license_expires_at, license_last_seen_at
    INTO v_features, v_trial_expires, v_license_expires, v_last_seen
    FROM bar_local.authority WHERE singleton;
  v_effective := GREATEST(v_effective, COALESCE(v_last_seen, v_effective));
  -- Live paid membership (expiry may be perpetual) ...
  IF COALESCE(v_features, ARRAY[]::text[]) @> ARRAY[p_feature]
     AND (v_license_expires IS NULL OR v_effective < v_license_expires) THEN
    RETURN;
  END IF;
  -- ... or a live trial (which includes every add-on until trial expiry).
  IF v_trial_expires IS NOT NULL AND v_effective < v_trial_expires THEN RETURN; END IF;
  PERFORM bar_local.raise_business('ENTITLEMENT_DENIED', 'This local authority does not hold the signed entitlement for ' || p_feature);
END;
$body$;

CREATE OR REPLACE FUNCTION bar_local.source_posting_enabled()
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE((
    SELECT (
      (a.entitlement_features @> ARRAY['bar_accounting_workforce']::text[]
       AND (a.license_expires_at IS NULL
            OR GREATEST(clock_timestamp(), COALESCE(a.license_last_seen_at, clock_timestamp())) < a.license_expires_at))
      OR (a.trial_expires_at IS NOT NULL
          AND GREATEST(clock_timestamp(), COALESCE(a.license_last_seen_at, clock_timestamp())) < a.trial_expires_at)
    )
      FROM bar_local.authority a
     WHERE a.singleton
  ), false);
$$;
