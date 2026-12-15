-- Owner sign-in email change. The email in owner_credentials is the local
-- login identity; it is separate from the business contact email in settings.
-- Only the signed-in owner can change it, only after the current password is
-- verified, and the change is audited. Passwords and sessions are untouched.
CREATE OR REPLACE FUNCTION bar_local.service_owner_email_change(
  p_session_token_hash text, p_device_id uuid, p_new_email text,
  p_expected_password_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context := bar_local.service_session(p_session_token_hash, p_device_id);
  v_staff bar_local.staff%ROWTYPE;
  v_owner bar_local.owner_credentials%ROWTYPE;
  v_before text;
BEGIN
  SELECT * INTO v_staff FROM bar_local.staff
   WHERE id = v_ctx.staff_id AND business_id = v_ctx.business_id FOR UPDATE;
  IF NOT FOUND OR v_staff.role <> 'owner' OR NOT (v_staff.capabilities @> ARRAY['staff.manage']) THEN
    PERFORM bar_local.raise_business('CAPABILITY_DENIED', 'Only the signed-in Bar owner can change the owner sign-in email.');
  END IF;
  SELECT * INTO v_owner FROM bar_local.owner_credentials
   WHERE staff_id = v_ctx.staff_id AND business_id = v_ctx.business_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('AUTH_INVALID', 'The owner credential is unavailable.');
  END IF;
  IF v_owner.password_hash IS DISTINCT FROM p_expected_password_hash THEN
    PERFORM bar_local.raise_business('AUTH_INVALID', 'The owner password changed while saving. Sign in again and retry.');
  END IF;
  IF p_new_email IS NULL OR p_new_email <> lower(btrim(p_new_email))
     OR length(p_new_email) > 254
     OR p_new_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Enter a valid owner sign-in email address.');
  END IF;
  IF EXISTS (SELECT 1 FROM bar_local.owner_credentials
              WHERE business_id = v_owner.business_id AND email = p_new_email
                AND staff_id <> v_owner.staff_id) THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'That email already belongs to another owner account for this Bar.');
  END IF;
  v_before := v_owner.email;
  IF v_before = p_new_email THEN
    RETURN jsonb_build_object('outcome', 'unchanged', 'email', p_new_email);
  END IF;
  UPDATE bar_local.owner_credentials
     SET email = p_new_email, updated_at = now()
   WHERE staff_id = v_owner.staff_id AND business_id = v_owner.business_id;
  INSERT INTO bar_local.audit_log (business_id, outlet_id, actor_staff_id, device_id, action, before, after)
  VALUES (v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id, 'owner.email_changed',
          jsonb_build_object('email', v_before), jsonb_build_object('email', p_new_email));
  RETURN jsonb_build_object('outcome', 'email_changed', 'email', p_new_email);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.service_owner_email_change(text,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_owner_email_change(text,uuid,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('service_owner_email_change') ON CONFLICT (function_name) DO NOTHING;
