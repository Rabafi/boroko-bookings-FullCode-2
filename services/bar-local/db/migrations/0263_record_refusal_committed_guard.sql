-- Recorded-refusal poisoning (found via db-concurrency, 2026-12-14):
-- record_refusal (0120) updatedbar_local.operations unconditionally by
-- operation_id. In a concurrent duplicate race, the losing call's claim
-- wrapper could record SALE_QUOTE_STALE after the winner had already
-- committed the shared operation, flipping status committed -> refused.
-- A later replay then returned the refusal forever instead of the committed
-- receipt (exactly-once receipt loss). Guard the transition: only an
-- 'executing' row may be marked refused; committed rows are immutable
-- evidence. The error payload is still returned to the caller either way,
-- and the audit row is written only when the transition actually applies.
CREATE OR REPLACE FUNCTION bar_local.record_refusal(
  p_operation_id uuid,
  p_code text,
  p_message text
) RETURNS jsonb LANGUAGE plpgsql AS $body$
DECLARE
  v_actor uuid;
  v_business uuid;
  v_outlet uuid;
  v_device uuid;
  v_error jsonb;
  v_updated integer;
BEGIN
  SELECT actor_staff_id, business_id, outlet_id, device_id
    INTO v_actor, v_business, v_outlet, v_device
    FROM bar_local.operations WHERE operation_id = p_operation_id FOR UPDATE;
  v_error := jsonb_build_object(
    'code', p_code, 'message', p_message, 'retry_same_operation', false,
    'requires_manager', p_code IN ('APPROVAL_REQUIRED','APPROVAL_INVALID','APPROVAL_EXPIRED','APPROVAL_CONSUMED','MAKER_CHECKER_VIOLATION','CAPABILITY_DENIED')
  );
  UPDATE bar_local.operations
     SET status = 'refused', outcome = 'refused', error = v_error, refused_at = now()
   WHERE operation_id = p_operation_id AND status = 'executing';
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated > 0 THEN
    INSERT INTO bar_local.audit_log (business_id, outlet_id, actor_staff_id, device_id, action, operation_id, after)
    VALUES (v_business, v_outlet, v_actor, v_device, 'operation.refused', p_operation_id, v_error);
  END IF;
  RETURN v_error;
END;
$body$;
REVOKE ALL ON FUNCTION bar_local.record_refusal(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.record_refusal(uuid,text,text) TO bar_local_runtime;
