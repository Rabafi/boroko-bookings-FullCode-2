-- A running 30-day trial includes the Bar add-ons. After the trial, access
-- comes only from a signed entitlement grant (and the owner's display toggle).
CREATE OR REPLACE FUNCTION bar_local.assert_feature(p_feature text)
RETURNS void LANGUAGE plpgsql AS $body$
DECLARE
  v_features text[];
  v_trial_expires timestamptz;
BEGIN
  IF p_feature IS NULL OR p_feature = '' THEN RETURN; END IF;
  SELECT entitlement_features, trial_expires_at INTO v_features, v_trial_expires
    FROM bar_local.authority WHERE singleton;
  IF COALESCE(v_features, ARRAY[]::text[]) @> ARRAY[p_feature] THEN RETURN; END IF;
  -- Trial inclusion is time-bounded here; the trading lock uses the monotonic
  -- clock in service_license_status. After the trial this grants nothing.
  IF v_trial_expires IS NOT NULL AND clock_timestamp() < v_trial_expires THEN RETURN; END IF;
  PERFORM bar_local.raise_business('ENTITLEMENT_DENIED', 'This local authority does not hold the signed entitlement for ' || p_feature);
END;
$body$;
