-- Second-pass qualification fixes (additive; 0202/0209 remain untouched):
-- 1. Base-only paid licences: trading eligibility no longer depends on the
--    add-on feature list being non-empty. A signed grant with any version
--    (or a dated/perpetual expiry recorded by one) is a licence even when it
--    carries zero add-on features.
-- 2. assert_feature evaluates licence EXPIRY before feature membership and
--    uses the same monotonic effective time as the trading lock, so a rolled
--    back system clock cannot extend trial feature access.
-- 3. Period-close evidence digest now covers canonical journal LINE evidence
--    (account/debit/credit per entry), not only entry identity/date/memo.
-- 4. Manual-journal draft creation/submission takes the same accounting
--    period row lock as period close, serializing draft writes against close.

-- ---------------------------------------------------------------------------
-- 1. Licence status: split trading eligibility from add-on rights
-- ---------------------------------------------------------------------------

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

  -- A signed grant with version >= 1 is a licence even with zero add-on
  -- features (base-only paid). Dated grants also record license_expires_at.
  v_has_license := v_authority.entitlement_version > 0
    OR cardinality(v_authority.entitlement_features) > 0
    OR v_authority.license_expires_at IS NOT NULL;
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

-- ---------------------------------------------------------------------------
-- 2. Feature gate: expiry first, monotonic effective time
-- ---------------------------------------------------------------------------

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
  -- Same monotonic clock as the trading lock: a rolled-back wall clock
  -- cannot resurrect an expired trial or licence.
  v_effective := GREATEST(v_effective, COALESCE(v_last_seen, v_effective));
  -- An expired dated licence denies even if its feature list still contains
  -- the feature (membership is checked only for a live licence).
  IF v_license_expires IS NOT NULL AND v_effective >= v_license_expires THEN
    PERFORM bar_local.raise_business('ENTITLEMENT_DENIED', 'This local authority does not hold the signed entitlement for ' || p_feature);
  END IF;
  IF COALESCE(v_features, ARRAY[]::text[]) @> ARRAY[p_feature] THEN RETURN; END IF;
  IF v_trial_expires IS NOT NULL AND v_effective < v_trial_expires THEN RETURN; END IF;
  PERFORM bar_local.raise_business('ENTITLEMENT_DENIED', 'This local authority does not hold the signed entitlement for ' || p_feature);
END;
$body$;

-- ---------------------------------------------------------------------------
-- 3. Period-close assessment: canonical line-level evidence digest
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION bar_local.period_close_assessment(
  p_business_id uuid, p_outlet_id uuid, p_period text
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_journals integer;
  v_unbalanced integer;
  v_open_drafts integer;
  v_checks jsonb;
  v_blockers text[] := ARRAY[]::text[];
  v_ready boolean;
  v_entry_evidence_hash text;
  v_hash text;
BEGIN
  -- Business-wide close (see 0209): p_outlet_id deliberately not a filter.
  SELECT count(*) INTO v_journals
    FROM bar_local.journal_entries
   WHERE business_id = p_business_id AND period = p_period;
  SELECT count(*) INTO v_unbalanced FROM (
    SELECT e.id
      FROM bar_local.journal_entries e
     WHERE e.business_id = p_business_id AND e.period = p_period
     GROUP BY e.id
    HAVING COALESCE((SELECT sum(debit) FROM bar_local.journal_lines l WHERE l.entry_id = e.id), 0)
        <> COALESCE((SELECT sum(credit) FROM bar_local.journal_lines l WHERE l.entry_id = e.id), 0)
  ) u;
  SELECT count(*) INTO v_open_drafts
    FROM bar_local.manual_journal_drafts
   WHERE business_id = p_business_id AND status <> 'posted'
     AND to_char((payload->>'entry_date')::date, 'YYYY-MM') = p_period;
  -- Canonical line evidence: every included entry with every line's
  -- account/debit/credit, so any amount or account change changes the digest.
  SELECT encode(sha256(convert_to(COALESCE(string_agg(evidence, ',' ORDER BY entry_date, entry_id), ''), 'UTF8')), 'hex')
    INTO v_entry_evidence_hash
    FROM (
      SELECT e.entry_date AS entry_date, e.id AS entry_id,
             e.id::text || ':' || e.entry_date::text || ':' || e.memo || ':[' ||
             COALESCE((SELECT string_agg(l.account_code || ':' || l.debit::text || ':' || l.credit::text, ';'
                                ORDER BY l.account_code, l.debit, l.credit)
                       FROM bar_local.journal_lines l WHERE l.entry_id = e.id), '') || ']'
               AS evidence
        FROM bar_local.journal_entries e
       WHERE e.business_id = p_business_id AND e.period = p_period
    ) x;
  IF v_unbalanced > 0 THEN v_blockers := array_append(v_blockers, 'unbalanced_journal_entries'); END IF;
  IF v_open_drafts > 0 THEN v_blockers := array_append(v_blockers, 'open_manual_journals'); END IF;
  v_ready := cardinality(v_blockers) = 0;
  v_checks := jsonb_build_array(
    jsonb_build_object('key', 'journals_balanced', 'ok', v_unbalanced = 0, 'count', v_unbalanced),
    jsonb_build_object('key', 'no_open_manual_journals', 'ok', v_open_drafts = 0, 'count', v_open_drafts),
    jsonb_build_object('key', 'journal_evidence_snapshot', 'ok', true, 'count', v_journals, 'evidence_hash', v_entry_evidence_hash));
  v_hash := encode(sha256(convert_to(
    p_period || '|' || v_ready::text || '|' || v_entry_evidence_hash
    || '|' || v_checks::text || '|' || COALESCE(array_to_string(v_blockers, ','), ''), 'UTF8')), 'hex');
  RETURN jsonb_build_object(
    'period', p_period, 'ready', v_ready, 'checklist_hash', v_hash,
    'checks', v_checks, 'blockers', to_jsonb(v_blockers),
    'journal_entries', v_journals, 'unbalanced_entries', v_unbalanced,
    'open_manual_journals', v_open_drafts,
    'journal_evidence_hash', v_entry_evidence_hash,
    'scope', 'business_wide');
END;
$$;
ALTER FUNCTION bar_local.period_close_assessment(uuid, uuid, text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.period_close_assessment(uuid, uuid, text) FROM PUBLIC, bar_local_runtime;

-- ---------------------------------------------------------------------------
-- 4. Manual-journal writes take the period row lock (same as close)
-- ---------------------------------------------------------------------------

ALTER FUNCTION bar_local.cmd_manual_journal_action(text, uuid, jsonb, text, text)
  RENAME TO cmd_manual_journal_action_before_period_lock;
REVOKE ALL ON FUNCTION bar_local.cmd_manual_journal_action_before_period_lock(text, uuid, jsonb, text, text)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.cmd_manual_journal_action(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_period text;
  v_entry_date text := p_envelope->'payload'->>'entry_date';
BEGIN
  IF (p_envelope->>'command') = 'accounting.manual.submit' THEN
    IF v_entry_date ~ '^\d{4}-\d{2}-\d{2}$' THEN
      v_period := to_char(v_entry_date::date, 'YYYY-MM');
    END IF;
  ELSE
    SELECT to_char((payload->>'entry_date')::date, 'YYYY-MM') INTO v_period
      FROM bar_local.manual_journal_drafts
     WHERE id = NULLIF(p_envelope->'payload'->>'draft_id', '')::uuid;
  END IF;
  IF v_period IS NOT NULL AND v_period ~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    -- Serialize with period close (which locks this row FOR UPDATE after
    -- seeding it): seed first so the lock exists even for a first posting.
    INSERT INTO bar_local.accounting_periods (period, status, version)
    VALUES (v_period, 'open', 1)
    ON CONFLICT (period) DO NOTHING;
    PERFORM 1 FROM bar_local.accounting_periods WHERE period = v_period FOR UPDATE;
  END IF;
  RETURN bar_local.cmd_manual_journal_action_before_period_lock(
    p_token_hash, p_device_id, p_envelope, p_payload_hash, p_approval_hash);
END;
$$;
ALTER FUNCTION bar_local.cmd_manual_journal_action(text, uuid, jsonb, text, text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_manual_journal_action(text, uuid, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_manual_journal_action(text, uuid, jsonb, text, text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_manual_journal_action')
ON CONFLICT (function_name) DO NOTHING;
