-- Trusted terminal intent reservation (§1.2-1.4 / F05/F07/F08/R12).
--
-- terminal.intent_record was post-approval evidence only: nothing stopped
-- two dispatches for one request, and the recorded row could not bind the
-- sale that consumed it beyond amount/scope/quote. This migration extends
-- the intent lifecycle to a trusted reservation state machine:
--
--   prepared -> sent -> consumed          (approval recorded while sent)
--   prepared|sent -> resolved_no_charge   (manager reconcile, no approval)
--
-- cmd_terminal_intent_record gains forward-compatible phases:
--   reserve   : create the prepared reservation BEFORE dispatch (no
--               approval yet); one active prepared/sent attempt per
--               checkout_id / planned_operation_id (advisory-lock
--               serialized); idempotent for the same request+tuple.
--   mark_sent : compare-and-set prepared -> sent; idempotent when sent.
--   record    : historic/default behaviour — store the provider approval
--               (state sent) for a prepared/sent/neww intent. Pre-0264
--               payloads (no phase, no reservation fields) keep working
--               and insert reservation_version 1 with legacy semantics.
-- Reservation v2 rows carry an authority_id/epoch snapshot, shift_id,
-- checkout_id, planned_operation_id, tab_version, tip_amount and
-- split_cash_amount. sale.commit / tab.settle consumption (0233/0257
-- enforcement preserved verbatim) additionally requires, for v2 rows:
-- state sent with an approval reference, the planned operation id, the
-- reserved tip and shift, and the authority snapshot — so a different
-- checkout, a changed tip, a wrong drawer/shift or a stale authority
-- cannot consume the approval, and the refusal never burns it.
-- Consumption flips state to consumed in the same transaction (existing
-- consumed_by_operation_id behaviour unchanged). terminal.reconcile_
-- no_charge now transitions a matching unapproved intent to
-- resolved_no_charge (an approved/consumed intent refuses), which permits
-- an explicit next attempt under a new request id.
--
-- Historic rows: state defaults to 'sent' (consumed rows backfilled to
-- 'consumed'), reservation_version 1 keeps the 0217-0257 checks only.

ALTER TABLE bar_local.terminal_intents
  ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'sent',
  ADD COLUMN IF NOT EXISTS state_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS reservation_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS authority_id uuid,
  ADD COLUMN IF NOT EXISTS authority_epoch bigint,
  ADD COLUMN IF NOT EXISTS shift_id uuid,
  ADD COLUMN IF NOT EXISTS checkout_id uuid,
  ADD COLUMN IF NOT EXISTS planned_operation_id uuid,
  ADD COLUMN IF NOT EXISTS tab_version integer,
  ADD COLUMN IF NOT EXISTS tip_amount numeric(14,2),
  ADD COLUMN IF NOT EXISTS split_cash_amount numeric(14,2);

ALTER TABLE bar_local.terminal_intents ALTER COLUMN approval_ref DROP NOT NULL;

UPDATE bar_local.terminal_intents
   SET state = 'consumed'
 WHERE consumed_by_operation_id IS NOT NULL AND state = 'sent';

DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'terminal_intents_state_check') THEN
    ALTER TABLE bar_local.terminal_intents
      ADD CONSTRAINT terminal_intents_state_check
      CHECK (state IN ('prepared', 'sent', 'consumed', 'resolved_no_charge'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'terminal_intents_tip_check') THEN
    ALTER TABLE bar_local.terminal_intents
      ADD CONSTRAINT terminal_intents_tip_check
      CHECK (tip_amount IS NULL OR tip_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'terminal_intents_split_check') THEN
    ALTER TABLE bar_local.terminal_intents
      ADD CONSTRAINT terminal_intents_split_check
      CHECK (split_cash_amount IS NULL OR split_cash_amount >= 0);
  END IF;
END;
$migration$;

CREATE INDEX IF NOT EXISTS terminal_intents_active_checkout_idx
  ON bar_local.terminal_intents (business_id, checkout_id)
  WHERE checkout_id IS NOT NULL AND state IN ('prepared', 'sent');
CREATE INDEX IF NOT EXISTS terminal_intents_active_planned_idx
  ON bar_local.terminal_intents (business_id, planned_operation_id)
  WHERE planned_operation_id IS NOT NULL AND state IN ('prepared', 'sent');

CREATE OR REPLACE FUNCTION bar_local.cmd_terminal_intent_record(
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
  v_phase text := COALESCE(NULLIF(v_payload->>'phase', ''), 'record');
  v_approval text := NULLIF(v_payload->>'approval_ref', '');
  v_checkout uuid := NULLIF(v_payload->>'checkout_id', '')::uuid;
  v_planned uuid := NULLIF(v_payload->>'planned_operation_id', '')::uuid;
  v_shift uuid := NULLIF(v_payload->>'shift_id', '')::uuid;
  v_auth_id uuid := (p_envelope->>'authority_id')::uuid;
  v_auth_epoch bigint := (p_envelope->>'authority_epoch')::bigint;
  v_tip numeric(14,2);
  v_split numeric(14,2);
  v_tab_version integer;
  v_reservation_version integer := 1;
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
    IF v_phase NOT IN ('reserve', 'mark_sent', 'record')
       OR COALESCE(v_payload->>'request_id','') !~ '^[0-9a-fA-F-]{36}$'
       OR length(COALESCE(v_payload->>'fingerprint','')) NOT BETWEEN 1 AND 512
       OR COALESCE(v_payload->>'tender_target','') <> 'card'
       OR (v_payload->>'binding_kind' IS NOT NULL AND v_payload->>'binding_kind' NOT IN ('sale', 'tab'))
       OR v_payload->>'binding_kind' IS NULL
       OR (v_payload->>'binding_kind' = 'tab' AND COALESCE(v_payload->>'tab_id', '') !~ '^[0-9a-fA-F-]{36}$')
       OR (v_payload->>'binding_kind' = 'sale' AND COALESCE(v_payload->>'quote_hash', '') !~ '^[0-9a-f]{64}$')
       OR (v_payload->>'quote_hash' IS NOT NULL AND v_payload->>'quote_hash' !~ '^[0-9a-f]{64}$')
       OR (v_phase = 'record' AND length(COALESCE(v_approval, '')) NOT BETWEEN 1 AND 128)
       OR (v_phase <> 'record' AND v_approval IS NOT NULL AND length(v_approval) NOT BETWEEN 1 AND 128)
       OR COALESCE(v_payload->>'currency','') !~ '^[A-Za-z0-9]{1,8}$'
       OR COALESCE((v_payload->>'amount')::numeric,0) <= 0
       OR (v_payload->>'checkout_id' IS NOT NULL AND v_payload->>'checkout_id' !~ '^[0-9a-fA-F-]{36}$')
       OR (v_payload->>'planned_operation_id' IS NOT NULL AND v_payload->>'planned_operation_id' !~ '^[0-9a-fA-F-]{36}$')
       OR (v_payload->>'shift_id' IS NOT NULL AND v_payload->>'shift_id' !~ '^[0-9a-fA-F-]{36}$')
       OR (v_payload->>'tab_version' IS NOT NULL AND v_payload->>'tab_version' !~ '^[0-9]+$')
       OR (v_payload->>'tip_amount' IS NOT NULL AND v_payload->>'tip_amount' !~ '^[0-9]+(\.[0-9]+)?$')
       OR (v_payload->>'split_cash_amount' IS NOT NULL AND v_payload->>'split_cash_amount' !~ '^[0-9]+(\.[0-9]+)?$') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','A card request reference, tender fingerprint, amount, currency and provider approval reference are required.');
    END IF;
    v_tip := NULLIF(v_payload->>'tip_amount', '')::numeric;
    v_split := NULLIF(v_payload->>'split_cash_amount', '')::numeric;
    v_tab_version := NULLIF(v_payload->>'tab_version', '')::integer;
    IF v_phase IN ('reserve', 'mark_sent') OR v_checkout IS NOT NULL OR v_planned IS NOT NULL
       OR v_shift IS NOT NULL OR v_tip IS NOT NULL OR v_split IS NOT NULL OR v_tab_version IS NOT NULL THEN
      v_reservation_version := 2;
    END IF;

    -- Serialize competing reservations for one checkout/planned operation
    -- on the same advisory lock key, then enforce one active attempt.
    IF v_checkout IS NOT NULL OR v_planned IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended(
        'terminal_intent_active:' || v_ctx.business_id::text || ':'
        || COALESCE(v_checkout::text, v_planned::text), 0));
    END IF;

    SELECT * INTO v_existing FROM bar_local.terminal_intents
     WHERE business_id=v_ctx.business_id AND request_id=(v_payload->>'request_id')::uuid
       FOR UPDATE;
    IF NOT FOUND THEN
      IF v_phase = 'mark_sent' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Reserve the card request before dispatch; no reservation exists for this request reference.');
      END IF;
      IF EXISTS (SELECT 1 FROM bar_local.terminal_intents other
                  WHERE other.business_id = v_ctx.business_id
                    AND other.request_id <> (v_payload->>'request_id')::uuid
                    AND other.state IN ('prepared', 'sent')
                    AND ((v_checkout IS NOT NULL AND other.checkout_id = v_checkout)
                      OR (v_planned IS NOT NULL AND other.planned_operation_id = v_planned))) THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Another card attempt is already active for this checkout. Do not charge again — complete or reconcile the active attempt first.');
      END IF;
      INSERT INTO bar_local.terminal_intents
        (business_id,outlet_id,device_id,staff_id,request_id,fingerprint,amount,currency,approval_ref,binding_kind,tab_id,quote_hash,
         state,state_version,reservation_version,authority_id,authority_epoch,shift_id,checkout_id,planned_operation_id,tab_version,tip_amount,split_cash_amount)
      VALUES
        (v_ctx.business_id,v_ctx.outlet_id,v_ctx.device_id,v_ctx.staff_id,
         (v_payload->>'request_id')::uuid,v_payload->>'fingerprint',
         (v_payload->>'amount')::numeric,upper(v_payload->>'currency'),
         CASE WHEN v_phase = 'reserve' THEN NULL ELSE v_approval END,
         v_payload->>'binding_kind',
         NULLIF(v_payload->>'tab_id', '')::uuid,v_payload->>'quote_hash',
         CASE WHEN v_phase = 'reserve' THEN 'prepared' ELSE 'sent' END, 1, v_reservation_version,
         v_auth_id, v_auth_epoch, v_shift, v_checkout, v_planned, v_tab_version, v_tip, v_split);
      v_inserted := true;
      SELECT * INTO v_existing FROM bar_local.terminal_intents
       WHERE business_id=v_ctx.business_id AND request_id=(v_payload->>'request_id')::uuid;
    ELSE
      IF v_existing.outlet_id <> v_ctx.outlet_id
         OR v_existing.device_id <> v_ctx.device_id
         OR v_existing.staff_id <> v_ctx.staff_id
         OR v_existing.fingerprint <> (v_payload->>'fingerprint')
         OR v_existing.amount <> (v_payload->>'amount')::numeric
         OR v_existing.currency <> upper(v_payload->>'currency')
         OR (v_existing.approval_ref IS NOT NULL AND v_phase = 'record' AND v_existing.approval_ref <> v_approval)
         OR (v_existing.binding_kind IS NOT NULL AND v_payload->>'binding_kind' IS NOT NULL
             AND v_existing.binding_kind <> (v_payload->>'binding_kind'))
         OR (v_existing.tab_id IS NOT NULL AND v_existing.tab_id::text IS DISTINCT FROM v_payload->>'tab_id')
         OR (v_existing.quote_hash IS NOT NULL AND v_existing.quote_hash IS DISTINCT FROM v_payload->>'quote_hash')
         OR (v_existing.checkout_id IS NOT NULL AND v_existing.checkout_id IS DISTINCT FROM v_checkout)
         OR (v_existing.planned_operation_id IS NOT NULL AND v_existing.planned_operation_id IS DISTINCT FROM v_planned)
         OR (v_existing.shift_id IS NOT NULL AND v_existing.shift_id IS DISTINCT FROM v_shift)
         OR (v_existing.tab_version IS NOT NULL AND v_existing.tab_version IS DISTINCT FROM v_tab_version)
         OR (v_existing.tip_amount IS NOT NULL AND v_existing.tip_amount IS DISTINCT FROM v_tip)
         OR (v_existing.split_cash_amount IS NOT NULL AND v_existing.split_cash_amount IS DISTINCT FROM v_split)
         OR (v_existing.authority_id IS NOT NULL
             AND (v_existing.authority_id IS DISTINCT FROM v_auth_id
               OR v_existing.authority_epoch IS DISTINCT FROM v_auth_epoch)) THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','This card request reference is already recorded for a different tender, operator or amount.');
      END IF;
      IF v_existing.state IN ('consumed', 'resolved_no_charge') THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','This card request has already been consumed or reconciled as no charge. Start a new card attempt with a new request reference; do not charge again for this request.');
      END IF;
      IF v_phase = 'mark_sent' AND v_existing.state = 'prepared' THEN
        UPDATE bar_local.terminal_intents
           SET state = 'sent', state_version = state_version + 1
         WHERE business_id = v_ctx.business_id AND request_id = v_existing.request_id;
        SELECT * INTO v_existing FROM bar_local.terminal_intents
         WHERE business_id=v_ctx.business_id AND request_id=(v_payload->>'request_id')::uuid;
      ELSIF v_phase = 'record' AND (v_existing.approval_ref IS NULL OR v_existing.state = 'prepared') THEN
        UPDATE bar_local.terminal_intents
           SET approval_ref = v_approval, state = 'sent', state_version = state_version + 1,
               reservation_version = GREATEST(reservation_version, v_reservation_version),
               authority_id = COALESCE(authority_id, v_auth_id),
               authority_epoch = COALESCE(authority_epoch, v_auth_epoch),
               shift_id = COALESCE(shift_id, v_shift),
               checkout_id = COALESCE(checkout_id, v_checkout),
               planned_operation_id = COALESCE(planned_operation_id, v_planned),
               tab_version = COALESCE(tab_version, v_tab_version),
               tip_amount = COALESCE(tip_amount, v_tip),
               split_cash_amount = COALESCE(split_cash_amount, v_split)
         WHERE business_id = v_ctx.business_id AND request_id = v_existing.request_id;
        SELECT * INTO v_existing FROM bar_local.terminal_intents
         WHERE business_id=v_ctx.business_id AND request_id=(v_payload->>'request_id')::uuid;
      END IF;
    END IF;
    v_result:=jsonb_build_object('recorded',true,'existing',NOT v_inserted,'phase',v_phase,
      'request_id',v_existing.request_id,'approval_ref',v_existing.approval_ref,
      'state',v_existing.state,'state_version',v_existing.state_version,
      'reservation_version',v_existing.reservation_version);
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

-- Manager no-charge reconciliation transitions the intent itself (0212
-- body plus the state transition). An intent carrying a provider approval
-- or already consumed refuses: that approval belongs to a real sale.
CREATE OR REPLACE FUNCTION bar_local.cmd_terminal_reconcile_no_charge(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_intent bar_local.terminal_intents%ROWTYPE;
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
    SELECT * INTO v_intent FROM bar_local.terminal_intents
     WHERE business_id = v_ctx.business_id AND request_id = (v_payload->>'request_id')::uuid
       FOR UPDATE;
    IF FOUND THEN
      IF v_intent.fingerprint <> (v_payload->>'fingerprint') THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','This reconciliation does not match the recorded card attempt for this request. The attempt stays unresolved.');
      END IF;
      IF v_intent.approval_ref IS NOT NULL OR v_intent.consumed_by_operation_id IS NOT NULL THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','This card attempt already has provider approval or was consumed by a sale. Complete that sale instead of reconciling it as no charge.');
      END IF;
      IF v_intent.state NOT IN ('prepared', 'sent', 'resolved_no_charge') THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','This card attempt is already consumed. The attempt stays unresolved.');
      END IF;
      UPDATE bar_local.terminal_intents
         SET state = 'resolved_no_charge', state_version = state_version + 1
       WHERE business_id = v_ctx.business_id AND request_id = v_intent.request_id
         AND state IN ('prepared', 'sent');
    END IF;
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

-- Consumption binding for reservation v2 rows (anchors asserted, same
-- pattern as 0233/0257; the 0233 tender-reference check immediately above
-- each UPDATE is preserved). Historic v1 rows are unaffected.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
  v_count integer;
BEGIN
  v_old := $old$      UPDATE bar_local.terminal_intents
         SET consumed_by_operation_id = (p_envelope->>'operation_id')::uuid, consumed_at = clock_timestamp()
       WHERE business_id = v_ctx.business_id AND request_id = v_intent.request_id;$old$;
  v_new := $new$      IF v_intent.reservation_version >= 2 AND NOT (
           v_intent.state = 'sent'
           AND v_intent.approval_ref IS NOT NULL
           AND (v_intent.planned_operation_id IS NULL OR v_intent.planned_operation_id = (p_envelope->>'operation_id')::uuid)
           AND (v_intent.tip_amount IS NULL OR v_intent.tip_amount = v_tip)
           AND (v_intent.shift_id IS NULL OR v_intent.shift_id = v_shift.id)
           AND (v_intent.authority_id IS NULL OR (v_intent.authority_id = (p_envelope->>'authority_id')::uuid AND v_intent.authority_epoch IS NOT DISTINCT FROM (p_envelope->>'authority_epoch')::bigint))
         ) THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This card tender does not match the reserved terminal attempt for this checkout, operator, shift and tip. Do not charge again — use the original approval under its planned operation or reconcile with a manager.');
      END IF;
      UPDATE bar_local.terminal_intents
         SET consumed_by_operation_id = (p_envelope->>'operation_id')::uuid, consumed_at = clock_timestamp(), state = 'consumed', state_version = state_version + 1
       WHERE business_id = v_ctx.business_id AND request_id = v_intent.request_id;$new$;

  -- Counter sale (cmd_sale_commit, post-0233/0257 body)
  v_definition := pg_get_functiondef(
    'bar_local.cmd_sale_commit(text,uuid,jsonb,text,text)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION '0264: sale consume anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) FROM PUBLIC';
  EXECUTE 'GRANT EXECUTE ON FUNCTION bar_local.cmd_sale_commit(text,uuid,jsonb,text,text) TO bar_local_runtime';

  -- Tab settlement (cmd_tab_settle, post-0233/0257 body)
  v_definition := pg_get_functiondef(
    'bar_local.cmd_tab_settle(text,uuid,jsonb,text,text)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION '0264: tab consume anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) FROM PUBLIC';
  EXECUTE 'GRANT EXECUTE ON FUNCTION bar_local.cmd_tab_settle(text,uuid,jsonb,text,text) TO bar_local_runtime';
END;
$migration$;
