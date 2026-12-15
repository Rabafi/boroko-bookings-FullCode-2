-- Period-close parity for the local Bar, plus runtime-allowlist repair.
--
-- The accounting.period_close.* commands and the accounting.period_close.checklist
-- query were registered in the shared contracts and mapped in the service to
-- bar_local.cmd_period_close_parity, but no such SQL function (and no checklist
-- query) ever existed, and two handler functions were missing from
-- runtime_function_allowlist. This migration implements the parity contract
-- against the single accounting_periods row (the local Bar database holds one
-- business authority), repairs the allowlist, and retires the superseded
-- close-only cmd_period_close stub from the runtime allowlist.
--
-- Prepared checklist state is stored on the period row (version + checklist
-- jsonb). Close recomputes the assessment and requires the exact prepared
-- version and hash plus independent accounting approval. Reopen requires the
-- exact closed version, approval, and an audited reason.

ALTER TABLE bar_local.accounting_periods
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS checklist jsonb,
  ADD COLUMN IF NOT EXISTS prepared_by uuid REFERENCES bar_local.staff(id),
  ADD COLUMN IF NOT EXISTS prepared_at timestamptz;
ALTER TABLE bar_local.accounting_periods OWNER TO bar_local_migrator;

CREATE FUNCTION bar_local.period_close_assessment(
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
  -- Business-wide close: accounting_periods is keyed by period alone (one
  -- authority per database), so the assessment covers EVERY outlet's journals
  -- and open manual drafts in the business. p_outlet_id is accepted for
  -- signature compatibility and deliberately not used as a filter.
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
  -- Immutable journal evidence: a digest over the ordered identity/date/memo
  -- of every included entry, so equal counts with different journals hash
  -- differently and the stored checklist is a verifiable snapshot.
  SELECT encode(sha256(convert_to(COALESCE(string_agg(
      e.id::text || ':' || e.entry_date::text || ':' || e.memo, ',' ORDER BY e.entry_date, e.id), ''), 'UTF8')), 'hex')
    INTO v_entry_evidence_hash
    FROM bar_local.journal_entries e
   WHERE e.business_id = p_business_id AND e.period = p_period;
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

-- Business-scoped PIN verifier read for the service-side duplicate-PIN check
-- (commands.ts). The runtime role has no direct SELECT on bar_local.staff, so
-- verifiers are exposed only through this session-bound SECURITY DEFINER
-- function, mirroring service_approval_candidates. The business always comes
-- from the validated session, never from caller input. Salted verifiers only;
-- the plaintext PIN never reaches SQL.
CREATE FUNCTION bar_local.service_staff_pin_verifiers(
  p_token_hash text, p_device_id uuid
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_data jsonb;
BEGIN
  v_ctx := bar_local.service_session(p_token_hash, p_device_id);
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'staff_id', s.id, 'pin_hash', s.pin_hash, 'pin_salt', s.pin_salt,
      'pin_iterations', s.pin_iterations) ORDER BY s.id), '[]'::jsonb)
    INTO v_data
    FROM (SELECT id, pin_hash, pin_salt, pin_iterations
            FROM bar_local.staff
           WHERE business_id = v_ctx.business_id AND pin_hash IS NOT NULL
           ORDER BY id
           LIMIT 130) s;
  RETURN v_data;
END;
$$;
ALTER FUNCTION bar_local.service_staff_pin_verifiers(text, uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_staff_pin_verifiers(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_staff_pin_verifiers(text, uuid) TO bar_local_runtime;

-- CREATE OR REPLACE: 0129 (edited 2026-12-15) now also creates this function
-- with an outlet-scoped design. This migration's business-wide implementation
-- is the originally deployed semantics and must win on fresh bootstrap;
-- reconcile the outlet-scoped redesign deliberately before enabling it.
CREATE OR REPLACE FUNCTION bar_local.cmd_period_close_parity(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  claim record;
  seq record;
  p jsonb := p_envelope->'payload';
  action text := p_envelope->>'command';
  op uuid := (p_envelope->>'operation_id')::uuid;
  v_period text;
  v_row bar_local.accounting_periods%ROWTYPE;
  v_assessment jsonb;
  v_before jsonb;
  result jsonb;
  v_code text;
  v_message text;
  err jsonb;
BEGIN
  c := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities, 'accounting.manage');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  SELECT * INTO claim FROM bar_local.claim_operation(c, p_envelope, p_payload_hash);
  IF claim.replayed THEN
    IF claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', claim.receipt, 'result', claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', claim.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  BEGIN
    v_period := p->>'period';
    IF v_period IS NULL OR v_period !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'An accounting month (YYYY-MM) is required.');
    END IF;
    -- The seed row is inserted before locking so concurrent first actions on
    -- a period serialize on the same row.
    INSERT INTO bar_local.accounting_periods (period, status, version)
    VALUES (v_period, 'open', 1)
    ON CONFLICT (period) DO NOTHING;
    SELECT * INTO v_row FROM bar_local.accounting_periods WHERE period = v_period FOR UPDATE;

    IF action = 'accounting.period_close.prepare' THEN
      IF v_row.status = 'closed' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This accounting period is already closed.');
      END IF;
      v_before := jsonb_build_object('period', v_period, 'status', v_row.status, 'version', v_row.version);
      v_assessment := bar_local.period_close_assessment(c.business_id, c.outlet_id, v_period);
      UPDATE bar_local.accounting_periods
         SET checklist = v_assessment, version = version + 1,
             prepared_by = c.staff_id, prepared_at = clock_timestamp()
       WHERE period = v_period
       RETURNING * INTO v_row;
      result := jsonb_build_object('period', v_period, 'status', v_row.status, 'version', v_row.version,
        'checklist', v_assessment, 'checklist_hash', v_assessment->>'checklist_hash',
        'ready', (v_assessment->>'ready')::boolean);
      PERFORM bar_local.audit_row(c.business_id, c.outlet_id, c.staff_id, c.device_id,
        'accounting.period_close.prepared', op, v_before, result);
    ELSIF action = 'accounting.period_close.close' THEN
      PERFORM bar_local.consume_approval((p->>'approval_id')::uuid, p_approval_hash, 'accounting.approve',
        c.business_id, c.outlet_id, c.staff_id);
      IF v_row.status <> 'open' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This accounting period is not open.');
      END IF;
      IF v_row.checklist IS NULL THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Prepare the period-close checklist before closing the period.');
      END IF;
      IF v_row.version <> (p->>'expected_version')::integer THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The period changed after preparation. Refresh the checklist before closing.');
      END IF;
      v_assessment := bar_local.period_close_assessment(c.business_id, c.outlet_id, v_period);
      IF (v_assessment->>'ready')::boolean IS DISTINCT FROM true
         OR v_assessment->>'checklist_hash' IS DISTINCT FROM (p->>'checklist_hash')
         OR v_assessment->>'checklist_hash' IS DISTINCT FROM (v_row.checklist->>'checklist_hash') THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The period-close checklist is blocked or has changed since preparation. Refresh and prepare it again.');
      END IF;
      v_before := jsonb_build_object('period', v_period, 'status', v_row.status, 'version', v_row.version);
      UPDATE bar_local.accounting_periods
         SET status = 'closed', closed_at = clock_timestamp(), closed_by = c.staff_id,
             operation_id = op, version = version + 1
       WHERE period = v_period
       RETURNING * INTO v_row;
      result := jsonb_build_object('period', v_period, 'status', 'closed', 'version', v_row.version,
        'checklist_hash', v_assessment->>'checklist_hash');
      PERFORM bar_local.audit_row(c.business_id, c.outlet_id, c.staff_id, c.device_id,
        'accounting.period_close.closed', op, v_before, result);
    ELSIF action = 'accounting.period_close.reopen' THEN
      PERFORM bar_local.consume_approval((p->>'approval_id')::uuid, p_approval_hash, 'accounting.approve',
        c.business_id, c.outlet_id, c.staff_id);
      IF v_row.status <> 'closed' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This accounting period is not closed.');
      END IF;
      IF v_row.version <> (p->>'expected_version')::integer THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The period changed. Refresh its status before reopening.');
      END IF;
      v_before := jsonb_build_object('period', v_period, 'status', v_row.status, 'version', v_row.version,
        'closed_at', v_row.closed_at, 'closed_by', v_row.closed_by);
      UPDATE bar_local.accounting_periods
         SET status = 'open', closed_at = NULL, closed_by = NULL, operation_id = op,
             checklist = NULL, prepared_by = NULL, prepared_at = NULL, version = version + 1
       WHERE period = v_period
       RETURNING * INTO v_row;
      result := jsonb_build_object('period', v_period, 'status', 'open', 'version', v_row.version,
        'reason', p->>'reason');
      PERFORM bar_local.audit_row(c.business_id, c.outlet_id, c.staff_id, c.device_id,
        'accounting.period_close.reopened', op, v_before, result);
    ELSE
      PERFORM bar_local.raise_business('COMMAND_NOT_REGISTERED', 'Unknown period-close action.');
    END IF;
    result := bar_local.finish_committed(op, seq.commit_sequence, result, result,
      jsonb_build_array(jsonb_build_object('event_type', action, 'payload', result)),
      bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', result, 'result', result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    err := bar_local.record_refusal(op, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', err);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_period_close_parity(text, uuid, jsonb, text, text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_period_close_parity(text, uuid, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_period_close_parity(text, uuid, jsonb, text, text) TO bar_local_runtime;

-- Runtime allowlist repair: register the two handler functions that were
-- created without allowlist rows, and retire the superseded close-only stub.
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_manual_journal_action'), ('cmd_period_close_parity')
ON CONFLICT (function_name) DO NOTHING;
DELETE FROM bar_local.runtime_function_allowlist WHERE function_name = 'cmd_period_close';
REVOKE ALL ON FUNCTION bar_local.cmd_period_close(text, uuid, jsonb, text, text) FROM PUBLIC, bar_local_runtime;

-- ---------------------------------------------------------------------------
-- accounting.period_close.checklist: live assessment + prepared state
-- ---------------------------------------------------------------------------

ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb)
  RENAME TO query_dispatch_before_period_close;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_period_close(text, uuid, uuid, bigint, text, jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  v_period text := p_filters->>'period';
  v_row bar_local.accounting_periods%ROWTYPE;
  v_assessment jsonb;
  v_status text;
  v_version integer;
  v_events jsonb;
  v_data jsonb;
  v_watermark bigint;
BEGIN
  IF p_query IS DISTINCT FROM 'accounting.period_close.checklist' THEN
    RETURN bar_local.query_dispatch_before_period_close(p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
  END IF;
  c := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities, 'accounting.manage');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  IF v_period IS NULL OR v_period !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'An accounting month (YYYY-MM) is required.');
  END IF;
  SELECT * INTO v_row FROM bar_local.accounting_periods WHERE period = v_period;
  v_assessment := bar_local.period_close_assessment(c.business_id, c.outlet_id, v_period);
  v_version := COALESCE(v_row.version, 1);
  v_status := CASE
    WHEN FOUND AND v_row.status = 'closed' THEN 'closed'
    WHEN FOUND AND v_row.checklist IS NOT NULL THEN 'prepared'
    WHEN (v_assessment->>'ready')::boolean IS DISTINCT FROM true THEN 'blocked'
    ELSE 'open'
  END;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'action', a.action, 'created_at', a.created_at,
      'actor_staff_id', a.actor_staff_id, 'operation_id', a.operation_id)
    ORDER BY a.created_at), '[]'::jsonb)
    INTO v_events
    FROM (SELECT * FROM bar_local.audit_log
           WHERE business_id = c.business_id AND action LIKE 'accounting.period_close.%'
           ORDER BY created_at
           LIMIT 50) a;
  v_data := jsonb_build_object(
    'period', v_period,
    'status', v_status,
    'version', v_version,
    'current_assessment', v_assessment,
    'checklist', CASE WHEN FOUND THEN v_row.checklist ELSE NULL END,
    'events', v_events);
  SELECT COALESCE(commit_sequence, 0) INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  RETURN jsonb_build_object(
    'data', v_data,
    'pagination', jsonb_build_object('next_cursor', NULL, 'has_more', false),
    'snapshot_watermark', COALESCE(v_watermark, 0),
    'scope', jsonb_build_object('business_id', c.business_id, 'outlet_id', c.outlet_id,
      'actor_staff_id', c.staff_id, 'role', c.role, 'device_id', c.device_id),
    'as_of', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'complete', true, 'unavailable', '[]'::jsonb);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) TO bar_local_runtime;
