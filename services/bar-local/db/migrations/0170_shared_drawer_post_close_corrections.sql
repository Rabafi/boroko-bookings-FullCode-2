-- Post-close refunds and voids are recorded on the correcting business date.
-- In shared-drawer mode their negative cash tender belongs to the current
-- physical drawer, not the bartender's separate Till shift. Hold that exact
-- period lock across correction posting and validate its cash balance inside
-- the same transaction. Personal-cash outlets retain their shift calculation.

CREATE OR REPLACE FUNCTION bar_local.cmd_sale_correct_after_close(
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
  v_original jsonb;
  v_shift_id uuid;
  v_cash_model text;
  v_period bar_local.drawer_periods%ROWTYPE;
  v_before numeric;
  v_after numeric;
  v_receipt jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(
    p_token_hash, p_device_id,
    (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,
    (p_envelope->>'business_id')::uuid,
    (p_envelope->>'outlet_id')::uuid
  );
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true,
        'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;

  -- Preserve the established receipt and operation-sequence ordering. Cash
  -- model and drawer locks are acquired only after this global sequence lock.
  SELECT * INTO v_seq FROM bar_local.allocate_sequence(true);
  BEGIN
    PERFORM bar_local.consume_approval(
      (v_payload->>'approval_id')::uuid, p_approval_hash, 'pos.void',
      v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id
    );
    SELECT to_jsonb(s) INTO v_original
      FROM bar_local.sales s
     WHERE s.id = (v_payload->>'sale_id')::uuid
       AND s.business_id = v_ctx.business_id
       AND s.outlet_id = v_ctx.outlet_id;
    IF v_original IS NULL THEN
      PERFORM bar_local.raise_business('SALE_NOT_FOUND', 'The original sale could not be found in this outlet.');
    END IF;

    SELECT id INTO v_shift_id
      FROM bar_local.shifts
     WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id
       AND staff_id = v_ctx.staff_id AND status = 'open'
     ORDER BY opened_at DESC, id
     LIMIT 1;
    IF v_shift_id IS NULL THEN
      PERFORM bar_local.raise_business('SHIFT_REQUIRED', 'Open your own shift drawer before recording a post-close correction.');
    END IF;

    SELECT o.cash_model INTO v_cash_model
      FROM bar_local.outlets o
     WHERE o.id = v_ctx.outlet_id AND o.business_id = v_ctx.business_id
     FOR SHARE;
    IF v_cash_model IS NULL OR v_cash_model NOT IN ('shared_drawer', 'personal_bank') THEN
      PERFORM bar_local.raise_business('CASH_MODEL_UNVERIFIED', 'The outlet cash handling model could not be verified. No correction was recorded.');
    END IF;

    IF v_cash_model = 'shared_drawer' THEN
      SELECT * INTO v_period
        FROM bar_local.drawer_periods p
       WHERE p.business_id = v_ctx.business_id
         AND p.outlet_id = v_ctx.outlet_id
         AND p.status = 'open'
         AND p.business_date = bar_local.current_business_date()
       FOR UPDATE;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('DRAWER_NOT_OPEN', 'Open today’s shared drawer before recording this post-close correction.');
      END IF;
      v_before := bar_local.drawer_expected_cash(v_period.id);
    ELSE
      v_before := bar_local.expected_shift_cash(v_shift_id);
    END IF;

    v_receipt := bar_local.reverse_sale_after_close(
      v_ctx,
      (p_envelope->>'operation_id')::uuid,
      v_seq.receipt_sequence,
      (v_payload->>'sale_id')::uuid,
      v_payload->'lines',
      v_payload->>'reason',
      COALESCE(v_payload->>'disposition', 'restock'),
      v_payload->>'kind',
      (v_payload->>'approval_id')::uuid
    );

    IF v_cash_model = 'shared_drawer' THEN
      -- 0137's immutable tender trigger binds the negative cash tender to
      -- this currently locked period before this balance is recalculated.
      v_after := bar_local.drawer_expected_cash(v_period.id);
    ELSE
      v_after := bar_local.expected_shift_cash(v_shift_id);
    END IF;
    IF v_after < 0 AND v_after < v_before THEN
      PERFORM bar_local.raise_business('DRAWER_AMOUNT_INVALID',
        'This refund exceeds the verified cash in the current drawer. Reconcile or replenish it before submitting a new authorised correction.');
    END IF;

    PERFORM bar_local.audit_row(
      v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'sale.corrected_after_close', (p_envelope->>'operation_id')::uuid,
      jsonb_build_object('sale', v_original, 'payload', v_payload), v_receipt
    );
    v_receipt := bar_local.finish_committed(
      (p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_receipt, v_receipt,
      jsonb_build_array(jsonb_build_object('event_type', 'sale.corrected_after_close', 'payload', v_receipt)),
      bar_local.current_business_date()
    );
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_receipt, 'result', v_receipt);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_sale_correct_after_close(text, uuid, jsonb, text, text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_sale_correct_after_close(text, uuid, jsonb, text, text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_sale_correct_after_close(text, uuid, jsonb, text, text) TO bar_local_runtime;

