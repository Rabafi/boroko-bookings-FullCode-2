-- Dedicated terminal-reconcile contract + licence-reason unification.
--
-- 1. terminal.reconcile_no_charge: an unresolved card attempt is cleared only
--    by an independently approved, audited server command bound to the exact
--    bridge request id + tender fingerprint. The approver is a different
--    operator holding pos.cashup (consume_approval enforces independence);
--    the submitting operator needs only pos.view. No financial effect: the
--    command records the reconciliation and returns committed_local.
-- 2. service_license_status reason: an expired paid grant coexisting with a
--    live trial must read trial_active (not license_active), so UI projection
--    and server feature gating make the same trial/paid decision.

CREATE FUNCTION bar_local.cmd_terminal_reconcile_no_charge(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_result jsonb;
  v_events jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.view');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF COALESCE(v_payload->>'request_id','') !~ '^[0-9a-fA-F-]{36}$'
       OR length(COALESCE(v_payload->>'fingerprint','')) NOT BETWEEN 1 AND 512 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','A terminal request reference and tender fingerprint are required to reconcile.');
    END IF;
    PERFORM bar_local.consume_approval((v_payload->>'approval_id')::uuid,p_approval_hash,'pos.cashup',
      v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id);
    v_result:=jsonb_build_object('reconciled',true,'request_id',v_payload->>'request_id',
      'fingerprint',v_payload->>'fingerprint','approval_id',v_payload->>'approval_id');
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'terminal.reconcile_no_charge',(p_envelope->>'operation_id')::uuid,NULL,v_result);
    v_events:=jsonb_build_array(jsonb_build_object('event_type','terminal.reconcile_no_charge','payload',v_result));
    v_result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,
      v_result,v_result,v_events,bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_result,'result',v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_terminal_reconcile_no_charge(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_terminal_reconcile_no_charge(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_terminal_reconcile_no_charge(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_terminal_reconcile_no_charge')
ON CONFLICT (function_name) DO NOTHING;

-- Licence reason unification (0210 body with paid-live reason selection).
CREATE OR REPLACE FUNCTION bar_local.service_license_status()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_authority bar_local.authority%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_effective timestamptz;
  v_has_license boolean;
  v_paid_live boolean;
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

  v_has_license := v_authority.entitlement_version > 0
    OR cardinality(v_authority.entitlement_features) > 0
    OR v_authority.license_expires_at IS NOT NULL;
  v_paid_live := v_has_license
    AND (v_authority.license_expires_at IS NULL OR v_effective < v_authority.license_expires_at);
  v_locked := v_effective >= v_authority.trial_expires_at AND NOT v_paid_live;
  v_reason := CASE
    WHEN NOT v_locked AND v_paid_live THEN 'license_active'
    WHEN NOT v_locked THEN 'trial_active'
    WHEN v_has_license THEN 'license_expired'
    ELSE 'trial_expired'
  END;
  v_ends := CASE
    WHEN v_paid_live AND v_authority.license_expires_at IS NOT NULL
      AND (v_authority.license_expires_at >= v_authority.trial_expires_at OR v_effective >= v_authority.trial_expires_at)
      THEN v_authority.license_expires_at
    WHEN v_effective < v_authority.trial_expires_at AND NOT v_paid_live THEN v_authority.trial_expires_at
    WHEN v_paid_live THEN v_authority.license_expires_at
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
