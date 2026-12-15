-- R09: a shared-drawer closing count (drawer.period.submit, 0146 body) and
-- its approval (drawer.period.review approve, 0100 body) previously froze
-- expected cash without checking the work that could still change it: Till
-- shifts still open in the outlet, tabs still unsettled, and card intents
-- recorded in this period that were neither consumed by a sale nor
-- reconciled as no-charge. This wrapper (the 0247-0254 rename pattern)
-- delegates to the existing bodies inside a sub-block and, only for a fresh
-- commit, locks those rows in sale order (intents, tabs, shifts) and refuses
-- with the first blocker. The sub-block rollback removes the delegated
-- commit and the refusal is recorded durably, exactly as in 0254. Replays
-- of already-committed operations are never re-judged, and a review
-- rejection (return for correction) is never blocked: the guard only stops
-- a count from closing over unresolved evidence. For a review approval the
-- cutoff is the period's submitted_at, so work that began after the count
-- was submitted (a later trading day) never strands the earlier review.

CREATE FUNCTION bar_local.assert_drawer_close_clear(
  p_business_id uuid, p_outlet_id uuid, p_opened_at timestamptz, p_cutoff_at timestamptz
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_count integer;
BEGIN
  PERFORM 1 FROM bar_local.terminal_intents ti
   WHERE ti.business_id = p_business_id AND ti.outlet_id = p_outlet_id
     AND ti.consumed_by_operation_id IS NULL
     AND ti.created_at >= p_opened_at AND ti.created_at < p_cutoff_at
     AND NOT EXISTS (
       SELECT 1 FROM bar_local.audit_log a
        WHERE a.business_id = ti.business_id AND a.outlet_id = ti.outlet_id
          AND a.action = 'terminal.reconcile_no_charge'
          AND a.after->>'request_id' = ti.request_id::text
     )
   FOR UPDATE;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count > 0 THEN
    PERFORM bar_local.raise_business('DRAWER_CLOSE_UNRESOLVED_INTENTS',
      format('%s unresolved card payment(s) in this outlet were recorded during this drawer period and have not been completed or reconciled as no-charge. Check the card machine, then complete or reconcile the original attempt at the terminal before this drawer count can close. Do not charge again.', v_count));
  END IF;

  PERFORM 1 FROM bar_local.tabs t
   WHERE t.business_id = p_business_id AND t.outlet_id = p_outlet_id
     AND t.status = 'open' AND t.opened_at < p_cutoff_at
   FOR UPDATE;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count > 0 THEN
    PERFORM bar_local.raise_business('DRAWER_CLOSE_OPEN_TABS',
      format('%s open tab(s) are still unsettled in this outlet. Settle or transfer them in Open tabs before this drawer count can close.', v_count));
  END IF;

  PERFORM 1 FROM bar_local.shifts s
   WHERE s.business_id = p_business_id AND s.outlet_id = p_outlet_id
     AND s.status = 'open' AND s.opened_at < p_cutoff_at
   FOR UPDATE;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count > 0 THEN
    PERFORM bar_local.raise_business('DRAWER_CLOSE_OPEN_SHIFTS',
      format('%s Till shift(s) are still open in this outlet. Hand over and clock out each operator (shared shift close / My Shift) before this drawer count can close.', v_count));
  END IF;
END;
$$;
ALTER FUNCTION bar_local.assert_drawer_close_clear(uuid, uuid, timestamptz, timestamptz) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.assert_drawer_close_clear(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC, bar_local_runtime;

ALTER FUNCTION bar_local.cmd_drawer_period_submit(text, uuid, jsonb, text, text)
  RENAME TO cmd_drawer_period_submit_before_close_blockers;
REVOKE ALL ON FUNCTION bar_local.cmd_drawer_period_submit_before_close_blockers(text, uuid, jsonb, text, text)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_drawer_period_submit(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_payload jsonb := p_envelope->'payload';
  v_result jsonb;
  v_ctx bar_local.session_context;
  v_error jsonb;
  v_code text;
  v_message text;
  v_opened_at timestamptz;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id,
    (p_envelope->>'authority_id')::uuid, (p_envelope->>'authority_epoch')::bigint,
    (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);

  BEGIN
    v_result := bar_local.cmd_drawer_period_submit_before_close_blockers(
      p_token_hash, p_device_id, p_envelope, p_payload_hash, p_approval_hash);
    IF COALESCE(v_result->>'ok', 'false') = 'true'
       AND COALESCE(v_result->>'replayed', 'false') <> 'true' THEN
      SELECT opened_at INTO v_opened_at FROM bar_local.drawer_periods
       WHERE id = (v_result->'result'->>'period_id')::uuid
         AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id;
      PERFORM bar_local.assert_drawer_close_clear(
        v_ctx.business_id, v_ctx.outlet_id, v_opened_at, clock_timestamp());
    END IF;
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    IF v_code NOT IN ('DRAWER_CLOSE_UNRESOLVED_INTENTS', 'DRAWER_CLOSE_OPEN_TABS', 'DRAWER_CLOSE_OPEN_SHIFTS') THEN RAISE; END IF;
    INSERT INTO bar_local.operations
      (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id,
       actor_staff_id, command, payload_hash, payload, status)
    VALUES ((p_envelope->>'operation_id')::uuid,
      (p_envelope->>'authority_id')::uuid, (p_envelope->>'authority_epoch')::bigint,
      v_ctx.business_id, v_ctx.outlet_id, v_ctx.device_id, v_ctx.staff_id,
      p_envelope->>'command', p_payload_hash, v_payload, 'executing')
    ON CONFLICT (operation_id) DO NOTHING;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
  RETURN v_result;
END;
$$;
GRANT EXECUTE ON FUNCTION bar_local.cmd_drawer_period_submit(text, uuid, jsonb, text, text) TO bar_local_runtime;

ALTER FUNCTION bar_local.cmd_drawer_period_review(text, uuid, jsonb, text, text)
  RENAME TO cmd_drawer_period_review_before_close_blockers;
REVOKE ALL ON FUNCTION bar_local.cmd_drawer_period_review_before_close_blockers(text, uuid, jsonb, text, text)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_drawer_period_review(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_payload jsonb := p_envelope->'payload';
  v_result jsonb;
  v_ctx bar_local.session_context;
  v_error jsonb;
  v_code text;
  v_message text;
  v_opened_at timestamptz;
  v_submitted_at timestamptz;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id,
    (p_envelope->>'authority_id')::uuid, (p_envelope->>'authority_epoch')::bigint,
    (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);

  BEGIN
    v_result := bar_local.cmd_drawer_period_review_before_close_blockers(
      p_token_hash, p_device_id, p_envelope, p_payload_hash, p_approval_hash);
    IF COALESCE(v_result->>'ok', 'false') = 'true'
       AND COALESCE(v_result->>'replayed', 'false') <> 'true'
       AND v_payload->>'decision' = 'approve' THEN
      SELECT opened_at, submitted_at INTO v_opened_at, v_submitted_at
        FROM bar_local.drawer_periods
       WHERE id = (v_result->>'period_id')::uuid
         AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id;
      PERFORM bar_local.assert_drawer_close_clear(
        v_ctx.business_id, v_ctx.outlet_id, v_opened_at, v_submitted_at);
    END IF;
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    IF v_code NOT IN ('DRAWER_CLOSE_UNRESOLVED_INTENTS', 'DRAWER_CLOSE_OPEN_TABS', 'DRAWER_CLOSE_OPEN_SHIFTS') THEN RAISE; END IF;
    INSERT INTO bar_local.operations
      (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id,
       actor_staff_id, command, payload_hash, payload, status)
    VALUES ((p_envelope->>'operation_id')::uuid,
      (p_envelope->>'authority_id')::uuid, (p_envelope->>'authority_epoch')::bigint,
      v_ctx.business_id, v_ctx.outlet_id, v_ctx.device_id, v_ctx.staff_id,
      p_envelope->>'command', p_payload_hash, v_payload, 'executing')
    ON CONFLICT (operation_id) DO NOTHING;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
  RETURN v_result;
END;
$$;
GRANT EXECUTE ON FUNCTION bar_local.cmd_drawer_period_review(text, uuid, jsonb, text, text) TO bar_local_runtime;
