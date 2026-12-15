-- F25 residual (2026-12-13 audit, batch-02 step 3): persist the licence
-- policy version and the posting-required flag with each financial event.
-- Previously commands.ts asserted licence eligibility inside the command
-- transaction (0235 replay-first + authority lock), but no record of the
-- policy under which an operation was admitted was stored, so a later
-- grant replacement/expiry left no evidence of the original decision and
-- a replay could not prove its captured policy.
--
-- Schema choices:
--   bar_local.operations.policy_version  bigint  -- authority.entitlement_version
--     (the signed-grant revision) captured at claim time; 0 is the
--     trial/no-paid-grant revision. One consistent snapshot: the same
--     authority row read supplies the posting predicate below.
--   bar_local.operations.posting_required boolean -- whether this operation
--     was required to post under the captured policy:
--       * financial commands (sale.commit/comp/return/void,
--         sale.correct_after_close, tab.settle, customer.credit.payment,
--         expense.create/void): source_posting_enabled() evaluated on the
--         captured snapshot (0213: live bar_accounting_workforce grant OR
--         live trial, on the monotonic effective time). TRUE means a GL
--         source posting was required for this event under that policy;
--         FALSE means the event was admitted on a base/trial policy under
--         which no source posting was required.
--       * the exact licence wind-down allowlist below (mirrored from
--         LICENSE_WIND_DOWN_COMMANDS in services/bar-local/src/commands.ts):
--         FALSE -- admitted only to reconcile/wind down, never as new
--         posting work under a live licence.
--       * every other claimed command: NULL -- policy_version is still
--         captured, but the command is not classified as a posting event.
--     Rows written before this migration keep NULL/NULL (no fabricated
--     backfill).
--
-- Wiring (rename-delegate, 0247-0256 pattern): claim_operation is renamed
-- to claim_operation_before_licence_policy_evidence and a new outermost
-- claim_operation delegates to it, then -- only for a first execution
-- (replayed = false; executing, or a refusal already recorded by the inner
-- 0241/0242 quote wrappers) -- stamps the just-claimed operations row in
-- the same transaction. Effects, stamp and any later record_refusal all
-- commit or roll back together, so a licence refusal rolled back by
-- commands.ts (LICENSE_REQUIRED after the command returns) persists no
-- evidence, while a business refusal recorded via record_refusal keeps
-- the captured evidence on its refused row. Replays (replayed = true)
-- never restamp: the originally persisted evidence is returned unchanged
-- even after the policy has moved on.
--
-- Head order after this migration:
--   claim_operation (0258, this wrapper)
--     -> claim_operation_before_licence_policy_evidence (0242 body)
--       -> claim_operation_before_manual_sale_discount (0142 body)
--         -> claim_operation_before_tax_setting_lock_order (0241 body)
--           -> claim_operation_before_sell_quote_alignment (0058 body)
--             -> claim_operation_before_decimal_transport (0013 body)
--
-- The 0256 expense feature-gate refusal shell is restated to carry the
-- same evidence, because its sub-block rollback recreates the operations
-- row outside the claim path. service_operation_status (0235 pattern)
-- surfaces both fields so replay recovery returns the captured evidence.

ALTER TABLE bar_local.operations
  ADD COLUMN IF NOT EXISTS policy_version bigint,
  ADD COLUMN IF NOT EXISTS posting_required boolean;

CREATE OR REPLACE FUNCTION bar_local._licence_policy_evidence(p_command text)
RETURNS TABLE(policy_version bigint, posting_required boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_authority record;
  v_effective timestamptz;
BEGIN
  SELECT a.entitlement_version, a.entitlement_features, a.trial_expires_at,
         a.license_expires_at, a.license_last_seen_at
    INTO v_authority
    FROM bar_local.authority a
   WHERE a.singleton;
  IF NOT FOUND THEN
    policy_version := NULL;
    posting_required := NULL;
    RETURN NEXT;
    RETURN;
  END IF;
  policy_version := v_authority.entitlement_version;
  IF p_command IN (
    'cashup.submit', 'cashup.handover', 'cashup.delegated_handover',
    'cashup.review', 'cashup.proof.attach', 'drawer.period.count',
    'drawer.period.submit', 'drawer.period.review', 'drawer.period.handover',
    'reports.close.approve', 'shift.close',
    'workforce.attendance.self.clock.out',
    'workforce.attendance.repair_clock_out'
  ) THEN
    posting_required := false;
  ELSIF p_command IN (
    'sale.commit', 'sale.comp', 'sale.return', 'sale.void',
    'sale.correct_after_close', 'tab.settle', 'customer.credit.payment',
    'expense.create', 'expense.void'
  ) THEN
    v_effective := GREATEST(clock_timestamp(),
      COALESCE(v_authority.license_last_seen_at, clock_timestamp()));
    posting_required := COALESCE((
      (COALESCE(v_authority.entitlement_features, ARRAY[]::text[])
          @> ARRAY['bar_accounting_workforce']
        AND (v_authority.license_expires_at IS NULL
             OR v_effective < v_authority.license_expires_at))
      OR (v_authority.trial_expires_at IS NOT NULL
          AND v_effective < v_authority.trial_expires_at)
    ), false);
  ELSE
    posting_required := NULL;
  END IF;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION bar_local._licence_policy_evidence(text) FROM PUBLIC, bar_local_runtime;

ALTER FUNCTION bar_local.claim_operation(bar_local.session_context,jsonb,text)
  RENAME TO claim_operation_before_licence_policy_evidence;
REVOKE ALL ON FUNCTION bar_local.claim_operation_before_licence_policy_evidence(bar_local.session_context,jsonb,text)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.claim_operation(
  p_session bar_local.session_context, p_envelope jsonb, p_payload_hash text
) RETURNS TABLE(replayed boolean, operation_status text, receipt jsonb, result jsonb, error jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_claim record;
  v_evidence record;
  v_operation_id uuid := (p_envelope->>'operation_id')::uuid;
BEGIN
  SELECT * INTO v_claim
    FROM bar_local.claim_operation_before_licence_policy_evidence(p_session, p_envelope, p_payload_hash);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF NOT v_claim.replayed AND v_claim.operation_status IN ('executing', 'refused') THEN
    SELECT * INTO v_evidence
      FROM bar_local._licence_policy_evidence(p_envelope->>'command');
    UPDATE bar_local.operations
       SET policy_version = v_evidence.policy_version,
           posting_required = v_evidence.posting_required
     WHERE operation_id = v_operation_id
       AND policy_version IS NULL;
  END IF;
  RETURN QUERY SELECT v_claim.replayed, v_claim.operation_status, v_claim.receipt, v_claim.result, v_claim.error;
END;
$$;
ALTER FUNCTION bar_local.claim_operation(bar_local.session_context,jsonb,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.claim_operation(bar_local.session_context,jsonb,text) FROM PUBLIC, bar_local_runtime;

-- 0256 refusal shell: the feature-gate sub-block rollback removes the
-- delegate's claim (and its stamp), so the recreated operations row must
-- carry the evidence captured now, under the policy that refused it.
CREATE OR REPLACE FUNCTION bar_local._assert_expenses_feature_refusal(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_error jsonb;
  v_evidence record;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id,
    (p_envelope->>'authority_id')::uuid, (p_envelope->>'authority_epoch')::bigint,
    (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  SELECT * INTO v_evidence
    FROM bar_local._licence_policy_evidence(p_envelope->>'command');
  INSERT INTO bar_local.operations
    (operation_id, authority_id, authority_epoch, business_id, outlet_id, device_id,
     actor_staff_id, command, payload_hash, payload, status, policy_version, posting_required)
  VALUES ((p_envelope->>'operation_id')::uuid,
    (p_envelope->>'authority_id')::uuid, (p_envelope->>'authority_epoch')::bigint,
    v_ctx.business_id, v_ctx.outlet_id, v_ctx.device_id, v_ctx.staff_id,
    p_envelope->>'command', p_payload_hash, p_payload, 'executing',
    v_evidence.policy_version, v_evidence.posting_required)
  ON CONFLICT (operation_id) DO NOTHING;
  v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, 'ENTITLEMENT_DENIED',
    'This local authority does not hold the signed entitlement for bar_accounting_workforce (expenses).');
  RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
END;
$$;
REVOKE ALL ON FUNCTION bar_local._assert_expenses_feature_refusal(text, uuid, jsonb, text, jsonb) FROM PUBLIC, bar_local_runtime;

DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  v_definition := pg_get_functiondef(
    'bar_local.service_operation_status_before_decimal_transport(text,uuid,uuid)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  v_old := $old$    'outcome', v_operation.outcome,
    'payload_hash', v_operation.payload_hash,$old$;
  v_new := $new$    'outcome', v_operation.outcome,
    'payload_hash', v_operation.payload_hash,
    'policy_version', v_operation.policy_version,
    'posting_required', v_operation.posting_required,$new$;
  IF (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0) <> 1 THEN
    RAISE EXCEPTION 'F25: operation status policy evidence anchor changed';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.service_operation_status_before_decimal_transport(text,uuid,uuid) FROM PUBLIC, bar_local_runtime';
END;
$migration$;
