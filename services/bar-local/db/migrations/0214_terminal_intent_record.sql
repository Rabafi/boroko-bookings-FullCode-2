-- Backend-recorded card tender evidence (terminal.intent_record).
--
-- Automatic card payment previously trusted the browser's localStorage
-- record as its only approval gate. The Sell path now records the exact
-- provider approval in this authority before sale submission: request id,
-- tender fingerprint (business/outlet/device/operator/tab/cart/amount/
-- currency bound by the client), exact amount + currency, and the provider
-- approval reference. The record is idempotent per (business, request id);
-- reusing a request id for a different tender/operator/amount is refused.
-- The record has no financial effect and does not itself authorize a sale
-- charge in SQL; provider-native recheck and physical terminal drills
-- remain qualification items.

CREATE TABLE bar_local.terminal_intents (
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  device_id uuid NOT NULL,
  staff_id uuid NOT NULL REFERENCES bar_local.staff(id),
  request_id uuid NOT NULL,
  fingerprint text NOT NULL CHECK (char_length(fingerprint) BETWEEN 1 AND 512),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Za-z0-9]{1,8}$'),
  approval_ref text NOT NULL CHECK (char_length(approval_ref) BETWEEN 1 AND 128),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (business_id, request_id)
);
ALTER TABLE bar_local.terminal_intents OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.terminal_intents FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.cmd_terminal_intent_record(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_existing bar_local.terminal_intents%ROWTYPE;
  v_inserted boolean := false;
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
       OR length(COALESCE(v_payload->>'fingerprint','')) NOT BETWEEN 1 AND 512
       OR COALESCE(v_payload->>'tender_target','') <> 'card'
       OR length(COALESCE(v_payload->>'approval_ref','')) NOT BETWEEN 1 AND 128
       OR COALESCE(v_payload->>'currency','') !~ '^[A-Za-z0-9]{1,8}$'
       OR COALESCE((v_payload->>'amount')::numeric,0) <= 0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','A card request reference, tender fingerprint, amount, currency and provider approval reference are required.');
    END IF;
    SELECT * INTO v_existing FROM bar_local.terminal_intents
     WHERE business_id=v_ctx.business_id AND request_id=(v_payload->>'request_id')::uuid;
    IF NOT FOUND THEN
      INSERT INTO bar_local.terminal_intents
        (business_id,outlet_id,device_id,staff_id,request_id,fingerprint,amount,currency,approval_ref)
      VALUES
        (v_ctx.business_id,v_ctx.outlet_id,v_ctx.device_id,v_ctx.staff_id,
         (v_payload->>'request_id')::uuid,v_payload->>'fingerprint',
         (v_payload->>'amount')::numeric,upper(v_payload->>'currency'),v_payload->>'approval_ref');
      v_inserted := true;
      SELECT * INTO v_existing FROM bar_local.terminal_intents
       WHERE business_id=v_ctx.business_id AND request_id=(v_payload->>'request_id')::uuid;
    END IF;
    IF v_existing.outlet_id <> v_ctx.outlet_id
       OR v_existing.device_id <> v_ctx.device_id
       OR v_existing.staff_id <> v_ctx.staff_id
       OR v_existing.fingerprint <> (v_payload->>'fingerprint')
       OR v_existing.amount <> (v_payload->>'amount')::numeric
       OR v_existing.currency <> upper(v_payload->>'currency')
       OR v_existing.approval_ref <> (v_payload->>'approval_ref') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','This card request reference is already recorded for a different tender, operator or amount.');
    END IF;
    v_result:=jsonb_build_object('recorded',true,'existing',NOT v_inserted,
      'request_id',v_existing.request_id,'approval_ref',v_existing.approval_ref);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'terminal.intent_record',(p_envelope->>'operation_id')::uuid,NULL,v_result);
    v_events:=jsonb_build_array(jsonb_build_object('event_type','terminal.intent_record','payload',v_result));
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
ALTER FUNCTION bar_local.cmd_terminal_intent_record(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_terminal_intent_record(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_terminal_intent_record(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_terminal_intent_record')
ON CONFLICT (function_name) DO NOTHING;
