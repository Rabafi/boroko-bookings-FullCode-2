-- Signed offline add-on grants are an owner action. The Electron UI also
-- hides this control from other roles, but the local service must enforce the
-- owner boundary independently of renderer behavior.
CREATE OR REPLACE FUNCTION bar_local.service_set_entitlement(
  p_token_hash text,
  p_device_id uuid,
  p_version bigint,
  p_features text[],
  p_key_id text
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_ctx bar_local.session_context := bar_local.service_session(p_token_hash, p_device_id);
  v_current bigint;
BEGIN
  IF v_ctx.role <> 'owner' THEN
    PERFORM bar_local.raise_business('CAPABILITY_DENIED', 'Only the authenticated local Bar owner may install a signed add-on grant.');
  END IF;
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'settings.manage');
  SELECT entitlement_version INTO v_current FROM bar_local.authority WHERE singleton FOR UPDATE;
  IF p_version < v_current THEN
    PERFORM bar_local.raise_business('ENTITLEMENT_VERSION_STALE', 'A newer signed entitlement is already installed.');
  END IF;
  UPDATE bar_local.authority
     SET entitlement_version = p_version,
         entitlement_features = p_features,
         export_key_id = COALESCE(p_key_id, export_key_id)
   WHERE singleton;
  INSERT INTO bar_local.audit_log (business_id, outlet_id, actor_staff_id, device_id, action, after)
  VALUES (v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id, 'entitlement.updated',
          jsonb_build_object('version', p_version, 'features', p_features, 'key_id', p_key_id));
END;
$$;
