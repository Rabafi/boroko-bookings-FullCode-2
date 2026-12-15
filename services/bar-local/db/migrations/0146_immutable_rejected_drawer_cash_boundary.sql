-- Keep the cash included in a rejected shared-drawer recount bounded by its
-- first submission. submitted_at remains the timestamp of the latest recount
-- for display/audit, so it must not be used as a moving legacy-cash boundary.

ALTER TABLE bar_local.drawer_periods
  ADD COLUMN rejected_recount_cash_cutoff_at timestamptz;

-- Historical closing counts were appended in the same transaction as the
-- original submission. Their earliest timestamp is therefore the original
-- cutoff even if submitted_at was later overwritten by a recount.
UPDATE bar_local.drawer_periods p
   SET rejected_recount_cash_cutoff_at = (
     SELECT min(c.created_at)
       FROM bar_local.drawer_counts c
      WHERE c.period_id = p.id
        AND c.count_type = 'closing'
   )
 WHERE p.status = 'rejected';

CREATE OR REPLACE FUNCTION bar_local.guard_rejected_drawer_cash_cutoff()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, bar_local
AS $$
BEGIN
  IF OLD.rejected_recount_cash_cutoff_at IS NOT NULL
     AND NEW.rejected_recount_cash_cutoff_at IS DISTINCT FROM OLD.rejected_recount_cash_cutoff_at THEN
    RAISE EXCEPTION USING ERRCODE = '42501',
      MESSAGE = 'The original shared-drawer recount cash boundary is immutable.';
  END IF;

  IF OLD.rejected_recount_cash_cutoff_at IS NULL
     AND NEW.rejected_recount_cash_cutoff_at IS NOT NULL
     AND NOT (OLD.status = 'open' AND NEW.status = 'submitted') THEN
    RAISE EXCEPTION USING ERRCODE = '42501',
      MESSAGE = 'The shared-drawer recount cash boundary can only be set on its first submission.';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION bar_local.guard_rejected_drawer_cash_cutoff() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_rejected_drawer_cash_cutoff() FROM PUBLIC, bar_local_runtime;

CREATE TRIGGER drawer_period_recount_cash_cutoff_immutable
BEFORE UPDATE OF rejected_recount_cash_cutoff_at ON bar_local.drawer_periods
FOR EACH ROW EXECUTE FUNCTION bar_local.guard_rejected_drawer_cash_cutoff();

CREATE OR REPLACE FUNCTION bar_local.drawer_expected_cash(p_period_id uuid)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_period bar_local.drawer_periods%ROWTYPE;
  v_expected numeric(14,2);
BEGIN
  SELECT * INTO v_period
    FROM bar_local.drawer_periods
   WHERE id = p_period_id;
  IF NOT FOUND THEN
    RETURN 0::numeric(14,2);
  END IF;

  IF v_period.status = 'rejected'
     AND (v_period.rejected_recount_cash_cutoff_at IS NULL
       OR v_period.rejected_recount_cash_cutoff_at < v_period.opened_at) THEN
    RAISE EXCEPTION USING ERRCODE = 'BL001',
      MESSAGE = 'The original shared-drawer count boundary is unavailable, so its legacy cash cannot be safely reconstructed. Keep this period unchanged and ask the owner to reconcile it.',
      DETAIL = 'DRAWER_LEGACY_BOUNDARY_UNKNOWN';
  END IF;

  SELECT p.opening_float
      + COALESCE((SELECT sum(st.amount)
                    FROM bar_local.sale_tenders st
                   WHERE st.drawer_period_id = p.id AND st.method = 'cash'), 0)
      + COALESCE((SELECT sum(cm.amount)
                    FROM bar_local.cash_movements cm
                   WHERE cm.drawer_period_id = p.id AND cm.type IN ('paid_in','float','handover')), 0)
      - COALESCE((SELECT sum(cm.amount)
                    FROM bar_local.cash_movements cm
                   WHERE cm.drawer_period_id = p.id AND cm.type IN ('paid_out','tip_payout')), 0)
      + COALESCE((SELECT sum(m.amount)
                    FROM bar_local.drawer_movements m
                   WHERE m.period_id = p.id AND m.movement_type IN ('float_topup','pouch_to_drawer')), 0)
      - COALESCE((SELECT sum(m.amount)
                    FROM bar_local.drawer_movements m
                   WHERE m.period_id = p.id AND m.movement_type IN ('drop_to_safe','paid_out','drawer_to_pouch')), 0)
      + CASE WHEN p.status = 'rejected' THEN
          COALESCE((SELECT sum(st.amount)
                      FROM bar_local.sale_tenders st
                      JOIN bar_local.sales s ON s.id = st.sale_id
                     WHERE st.drawer_period_id IS NULL
                       AND st.method = 'cash'
                       AND s.business_id = p.business_id AND s.outlet_id = p.outlet_id
                       AND s.created_at >= p.opened_at
                       AND s.created_at <= p.rejected_recount_cash_cutoff_at), 0)
          + COALESCE((SELECT sum(cm.amount)
                        FROM bar_local.cash_movements cm
                        JOIN bar_local.shifts sh ON sh.id = cm.shift_id
                       WHERE cm.drawer_period_id IS NULL
                         AND cm.type IN ('paid_in','float','handover')
                         AND cm.business_id = p.business_id AND cm.outlet_id = p.outlet_id
                         AND sh.business_id = p.business_id AND sh.outlet_id = p.outlet_id
                         AND cm.created_at >= p.opened_at
                         AND cm.created_at <= p.rejected_recount_cash_cutoff_at), 0)
          - COALESCE((SELECT sum(cm.amount)
                        FROM bar_local.cash_movements cm
                        JOIN bar_local.shifts sh ON sh.id = cm.shift_id
                       WHERE cm.drawer_period_id IS NULL
                         AND cm.type IN ('paid_out','tip_payout')
                         AND cm.business_id = p.business_id AND cm.outlet_id = p.outlet_id
                         AND sh.business_id = p.business_id AND sh.outlet_id = p.outlet_id
                         AND cm.created_at >= p.opened_at
                         AND cm.created_at <= p.rejected_recount_cash_cutoff_at), 0)
        ELSE 0 END
    INTO v_expected
    FROM bar_local.drawer_periods p
   WHERE p.id = p_period_id;

  RETURN COALESCE(v_expected, 0)::numeric(14,2);
END;
$$;

ALTER FUNCTION bar_local.drawer_expected_cash(uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.drawer_expected_cash(uuid) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.drawer_expected_cash(uuid) TO bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_drawer_period_submit(
  p_token_hash text,
  p_device_id uuid,
  p_envelope jsonb,
  p_payload_hash text,
  p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_period bar_local.drawer_periods%ROWTYPE;
  v_counted numeric(14,2);
  v_expected numeric(14,2);
  v_before jsonb;
  v_result jsonb;
  v_receipt jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(
    p_token_hash,
    p_device_id,
    (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,
    (p_envelope->>'business_id')::uuid,
    (p_envelope->>'outlet_id')::uuid
  );
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.cashup');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true,
        'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;

  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF COALESCE(v_payload->>'counted_cash', '') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
       OR length(COALESCE(v_payload->>'notes', '')) > 2000 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Count the drawer and enter a non-negative amount with up to two decimal places.');
    END IF;
    v_counted := (v_payload->>'counted_cash')::numeric;
    SELECT * INTO v_period
      FROM bar_local.drawer_periods
     WHERE id = (v_payload->>'period_id')::uuid
       AND business_id = v_ctx.business_id
       AND outlet_id = v_ctx.outlet_id
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('DRAWER_NOT_OPEN', 'This drawer period was not found in this outlet. Refresh the drawer.');
    END IF;
    IF v_period.status NOT IN ('open', 'rejected') THEN
      PERFORM bar_local.raise_business('DRAWER_ALREADY_SUBMITTED', 'This drawer count is already submitted. A manager reviews it in Cash and close.');
    END IF;
    IF v_period.status = 'rejected'
       AND (v_period.rejected_recount_cash_cutoff_at IS NULL
         OR v_period.rejected_recount_cash_cutoff_at < v_period.opened_at) THEN
      PERFORM bar_local.raise_business('DRAWER_LEGACY_BOUNDARY_UNKNOWN', 'The original rejected-count cash boundary cannot be verified. Keep this period unchanged and ask the owner to reconcile it.');
    END IF;

    v_expected := bar_local.drawer_expected_cash(v_period.id);
    v_before := jsonb_build_object(
      'status', v_period.status,
      'version', v_period.version,
      'counted_cash', v_period.counted_cash,
      'expected_cash', v_period.expected_cash,
      'review_notes', v_period.review_notes,
      'rejected_recount_cash_cutoff_at', v_period.rejected_recount_cash_cutoff_at
    );
    UPDATE bar_local.drawer_periods
       SET status = 'submitted',
           counted_cash = v_counted,
           expected_cash = v_expected,
           variance = v_counted - v_expected,
           submit_notes = NULLIF(v_payload->>'notes', ''),
           submitted_by = v_ctx.staff_id,
           submitted_at = now(),
           rejected_recount_cash_cutoff_at = COALESCE(rejected_recount_cash_cutoff_at, now()),
           submit_operation_id = (p_envelope->>'operation_id')::uuid,
           version = version + 1,
           updated_at = now()
     WHERE id = v_period.id
     RETURNING * INTO v_period;

    INSERT INTO bar_local.drawer_counts(
      business_id, outlet_id, period_id, count_type, counted_cash, notes,
      operator_staff_id, actor_staff_id, operation_id
    ) VALUES (
      v_ctx.business_id, v_ctx.outlet_id, v_period.id, 'closing', v_counted,
      NULLIF(v_payload->>'notes', ''), v_ctx.staff_id, v_ctx.staff_id,
      (p_envelope->>'operation_id')::uuid
    );

    v_result := jsonb_build_object(
      'period_id', v_period.id,
      'status', v_period.status,
      'counted_cash', v_counted::text,
      'rejected_recount_cash_cutoff_at', v_period.rejected_recount_cash_cutoff_at,
      'version', v_period.version
    );
    PERFORM bar_local.audit_row(
      v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'drawer.period.submitted', (p_envelope->>'operation_id')::uuid, v_before, v_result
    );
    v_receipt := bar_local.finish_committed(
      (p_envelope->>'operation_id')::uuid,
      v_seq.commit_sequence,
      v_result,
      v_result,
      jsonb_build_array(jsonb_build_object('event_type', 'drawer.period.submitted', 'payload', v_result)),
      v_period.business_date
    );
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'result', v_result, 'receipt', v_receipt);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  WHEN unique_violation THEN
    v_error := bar_local.record_refusal(
      (p_envelope->>'operation_id')::uuid,
      'DRAWER_ALREADY_SUBMITTED',
      'Another till submitted this drawer count. Refresh before reviewing.'
    );
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_drawer_period_submit(text, uuid, jsonb, text, text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_drawer_period_submit(text, uuid, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_drawer_period_submit(text, uuid, jsonb, text, text) TO bar_local_runtime;
