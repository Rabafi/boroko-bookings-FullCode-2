-- SQL NULL comparisons must not turn a missing approval binding into a match.
-- Keep the existing scope, expiry, single-use and maker/checker enforcement.
DO $migration$
BEGIN
  IF pg_catalog.to_regprocedure('bar_local.consume_approval(uuid,text,text,uuid,uuid,uuid)') IS NOT NULL THEN
    ALTER FUNCTION bar_local.consume_approval(uuid, text, text, uuid, uuid, uuid)
      RENAME TO consume_approval_before_hash_guard;
  ELSE
    EXECUTE $create$
      CREATE FUNCTION bar_local.consume_approval_before_hash_guard(
        p_approval_id uuid,
        p_operation_hash text,
        p_capability text,
        p_business_id uuid,
        p_outlet_id uuid,
        p_actor_staff_id uuid
      ) RETURNS uuid LANGUAGE plpgsql AS $body$
      DECLARE
        v_approval bar_local.approvals%ROWTYPE;
      BEGIN
        IF p_approval_id IS NULL THEN
          PERFORM bar_local.raise_business('APPROVAL_REQUIRED', 'This action requires a manager approval bound to the exact operation.');
        END IF;
        SELECT * INTO v_approval FROM bar_local.approvals WHERE id = p_approval_id FOR UPDATE;
        IF NOT FOUND THEN
          PERFORM bar_local.raise_business('APPROVAL_INVALID', 'The manager approval could not be found.');
        END IF;
        IF v_approval.business_id <> p_business_id OR v_approval.outlet_id <> p_outlet_id THEN
          PERFORM bar_local.raise_business('APPROVAL_SCOPE_MISMATCH', 'The manager approval belongs to another business or outlet.');
        END IF;
        IF v_approval.consumed_at IS NOT NULL THEN
          PERFORM bar_local.raise_business('APPROVAL_CONSUMED', 'This manager approval has already been used.');
        END IF;
        IF v_approval.expires_at <= now() THEN
          PERFORM bar_local.raise_business('APPROVAL_EXPIRED', 'This manager approval has expired.');
        END IF;
        IF v_approval.capability <> p_capability THEN
          PERFORM bar_local.raise_business('APPROVAL_SCOPE_MISMATCH', 'This manager approval is for a different capability.');
        END IF;
        IF v_approval.operation_hash <> p_operation_hash THEN
          PERFORM bar_local.raise_business('APPROVAL_SCOPE_MISMATCH', 'This manager approval is bound to different operation content.');
        END IF;
        IF v_approval.approved_by = p_actor_staff_id THEN
          PERFORM bar_local.raise_business('MAKER_CHECKER_VIOLATION', 'The same operator cannot make and approve this action.');
        END IF;
        UPDATE bar_local.approvals SET consumed_at = now() WHERE id = p_approval_id;
        RETURN p_approval_id;
      END;
      $body$;
    $create$;
  END IF;
END
$migration$;

REVOKE ALL ON FUNCTION bar_local.consume_approval_before_hash_guard(uuid, text, text, uuid, uuid, uuid)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.consume_approval(
  p_approval_id uuid, p_operation_hash text, p_capability text,
  p_business_id uuid, p_outlet_id uuid, p_actor_staff_id uuid
) RETURNS uuid LANGUAGE plpgsql SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF p_approval_id IS NOT NULL AND (p_operation_hash IS NULL OR p_operation_hash !~ '^[0-9a-f]{64}$') THEN
    PERFORM bar_local.raise_business('APPROVAL_SCOPE_MISMATCH',
      'Approval requires the exact original operation hash. Refresh the action and obtain a new approval; do not bypass its binding.');
  END IF;
  RETURN bar_local.consume_approval_before_hash_guard(p_approval_id, p_operation_hash,
    p_capability, p_business_id, p_outlet_id, p_actor_staff_id);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.consume_approval(uuid, text, text, uuid, uuid, uuid)
  FROM PUBLIC, bar_local_runtime;
