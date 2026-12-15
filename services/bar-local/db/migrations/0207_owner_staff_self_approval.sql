-- Owner policy: the owner may approve their own staff-access changes.
-- Rationale: a Bar with one owner and no second manager could never suspend,
-- reactivate or edit a staff account, because maker-checker demanded a second
-- operator. The owner is the highest local authority and already re-enters
-- their private PIN for the action, and every change stays audited.
-- This is deliberately narrow: only the 'staff.manage' capability, only when
-- the actor is an owner of this business. Financial approvals and manager
-- self-approval remain forbidden.

CREATE OR REPLACE FUNCTION bar_local.consume_approval_before_hash_guard(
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
  -- Maker-checker: unchanged for money and for managers. The single owner of
  -- this business may approve their own staff-access action.
  IF v_approval.approved_by = p_actor_staff_id
     AND NOT (p_capability = 'staff.manage'
              AND EXISTS (SELECT 1 FROM bar_local.staff s
                           WHERE s.id = p_actor_staff_id AND s.business_id = p_business_id
                             AND s.role = 'owner' AND s.status = 'active')) THEN
    PERFORM bar_local.raise_business('MAKER_CHECKER_VIOLATION', 'The same operator cannot make and approve this action.');
  END IF;
  UPDATE bar_local.approvals SET consumed_at = now() WHERE id = p_approval_id;
  RETURN p_approval_id;
END;
$body$;
