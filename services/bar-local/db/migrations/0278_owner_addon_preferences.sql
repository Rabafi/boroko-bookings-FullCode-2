-- Owner choices are scoped to the business, independent of signed grants.
-- Missing rows retain the commissioned authority's existing enabled behavior.
CREATE TABLE bar_local.owner_addon_preferences (
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  addon_key text NOT NULL CHECK (addon_key IN ('bar_stock_purchasing_pro','bar_accounting_workforce')),
  enabled boolean NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  updated_by uuid NOT NULL REFERENCES bar_local.staff(id),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (business_id, addon_key)
);
ALTER TABLE bar_local.owner_addon_preferences OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.owner_addon_preferences FROM PUBLIC, bar_local_runtime;

-- Existing stock SQL uses the feature name. Signed grants carry the bundle key.
CREATE OR REPLACE FUNCTION bar_local.assert_feature(p_feature text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  a bar_local.authority%ROWTYPE;
  t timestamptz;
BEGIN
  IF p_feature IS NULL OR p_feature = '' THEN RETURN; END IF;
  SELECT * INTO a FROM bar_local.authority WHERE singleton;
  t := GREATEST(clock_timestamp(), COALESCE(a.license_last_seen_at, clock_timestamp()));
  IF (COALESCE(a.entitlement_features, ARRAY[]::text[]) @> ARRAY[p_feature]
      OR (p_feature = 'inventory_advanced' AND COALESCE(a.entitlement_features, ARRAY[]::text[]) @> ARRAY['bar_stock_purchasing_pro']))
     AND (a.license_expires_at IS NULL OR t < a.license_expires_at) THEN RETURN; END IF;
  IF a.trial_expires_at IS NOT NULL AND t < a.trial_expires_at THEN RETURN; END IF;
  PERFORM bar_local.raise_business('ENTITLEMENT_DENIED', 'This local authority does not hold the signed entitlement for ' || p_feature);
END;
$$;

CREATE FUNCTION bar_local.assert_owner_addon(p_key text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE v_business uuid; v_enabled boolean;
BEGIN
  IF p_key IS NULL OR p_key NOT IN ('bar_stock_purchasing_pro','bar_accounting_workforce') THEN
    PERFORM bar_local.raise_business('ENTITLEMENT_DENIED', 'This add-on is not available for owner switching.');
  END IF;
  PERFORM bar_local.assert_feature(p_key);
  SELECT business_id INTO v_business FROM bar_local.authority WHERE singleton;
  SELECT enabled INTO v_enabled FROM bar_local.owner_addon_preferences
   WHERE business_id = v_business AND addon_key = p_key;
  IF FOUND AND v_enabled IS DISTINCT FROM true THEN
    PERFORM bar_local.raise_business('ENTITLEMENT_DENIED', 'The owner switched this add-on off. Review Subscription & Access.');
  END IF;
  IF p_key = 'bar_accounting_workforce' THEN
    PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.assert_owner_addon(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.assert_owner_addon(text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES ('assert_owner_addon') ON CONFLICT DO NOTHING;

-- Only dedicated add-on workflows are gated. Sales, stock movements, receipts,
-- cash-up and recovery stay available; their historical posting is unchanged.
CREATE FUNCTION bar_local.assert_operation_addon(p_name text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF p_name LIKE 'accounting.%' OR p_name IN ('expense.create','expense.void','expenses.list','expense.get',
      'workforce.shift.schedule','workforce.shift.cancel','workforce.clock.in','workforce.attendance.self.clock.in',
      'workforce.roster','workforce.performance','workforce.attendance.list','workforce.attendance.current',
      'workforce.tip.allocate','workforce.tip.payout') THEN
    PERFORM bar_local.assert_owner_addon('bar_accounting_workforce');
  ELSIF p_name LIKE 'supplier.%' OR p_name LIKE 'supplier_item.%' OR p_name LIKE 'purchase_order.%'
      OR p_name IN ('suppliers.list','supplier_items.list','purchase_orders.list','stock.replenishment',
        'stock.aging','stock.lot_expiry','stock.lot_balances','stock.unit_conversions','stock.batch.record',
        'stock.waste','stock.lot.waste','stock.liquor_count','stock.unit_conversion.update','stock.case.receive',
        'stock.lot.release','stock.prep_batch.create','stock.prep_batch.post','lot.register','lot.expiry.correct',
        'catalogue.recipe.set','catalogue.combo.save','catalogue.combo.delete','catalogue.prep_item.save',
        'menu.prep_items','menu.prep_batches','reports.recipe_variance','reports.liquor_count_variance',
        'reports.prep_yield_variance','reports.preparation_loss','reports.preparation_loss_by_ingredient') THEN
    PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.assert_operation_addon(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.assert_operation_addon(text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES ('assert_operation_addon') ON CONFLICT DO NOTHING;

CREATE FUNCTION bar_local.cmd_owner_addon_set(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context; cl record; s record; p jsonb := p_envelope->'payload';
  k text; enabled_value boolean; expected integer; old_version integer; old_enabled boolean;
  result jsonb; err jsonb; code text; message text;
BEGIN
  c := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities, 'settings.manage');
  IF c.role <> 'owner' THEN PERFORM bar_local.raise_business('ENTITLEMENT_DENIED', 'Only the Bar owner can change add-on preferences.'); END IF;
  SELECT * INTO cl FROM bar_local.claim_operation(c, p_envelope, p_payload_hash);
  IF cl.replayed THEN
    IF cl.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',cl.receipt,'result',cl.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',cl.error);
  END IF;
  SELECT * INTO s FROM bar_local.allocate_sequence();
  BEGIN
    IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR EXISTS (
      SELECT 1 FROM jsonb_object_keys(p) x WHERE x NOT IN ('addon_key','enabled','expected_version')
    ) OR jsonb_typeof(p->'addon_key') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p->'enabled') IS DISTINCT FROM 'boolean'
      OR jsonb_typeof(p->'expected_version') IS DISTINCT FROM 'number'
      OR COALESCE(p->>'expected_version','') !~ '^(0|[1-9][0-9]{0,8})$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Load the current add-on preference before saving.');
    END IF;
    k := p->>'addon_key'; enabled_value := (p->>'enabled')::boolean; expected := (p->>'expected_version')::integer;
    IF k NOT IN ('bar_stock_purchasing_pro','bar_accounting_workforce') THEN
      PERFORM bar_local.raise_business('ENTITLEMENT_DENIED', 'This add-on is not available for owner switching.');
    END IF;
    -- A preference can never grant a feature. Disable is also limited to a valid grant.
    PERFORM bar_local.assert_feature(k);
    IF k = 'bar_accounting_workforce' AND enabled_value THEN
      PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
    END IF;
    PERFORM 1 FROM bar_local.authority WHERE singleton FOR UPDATE;
    SELECT enabled, version INTO old_enabled, old_version FROM bar_local.owner_addon_preferences
     WHERE business_id = c.business_id AND addon_key = k FOR UPDATE;
    IF NOT FOUND THEN old_enabled := true; old_version := 0; END IF;
    IF expected <> old_version OR old_version >= 999999999 THEN
      PERFORM bar_local.raise_business('VERSION_CONFLICT', 'Add-on preferences changed. Refresh and review before saving.');
    END IF;
    INSERT INTO bar_local.owner_addon_preferences(business_id,addon_key,enabled,version,updated_by)
    VALUES(c.business_id,k,enabled_value,old_version+1,c.staff_id)
    ON CONFLICT (business_id,addon_key) DO UPDATE SET enabled = EXCLUDED.enabled,
      version = EXCLUDED.version, updated_by = EXCLUDED.updated_by, updated_at = clock_timestamp();
    result := jsonb_build_object('business_id',c.business_id,'addon_key',k,'enabled',enabled_value,'version',old_version+1);
    PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,'owner.addon.updated',
      (p_envelope->>'operation_id')::uuid,jsonb_build_object('addon_key',k,'enabled',old_enabled,'version',old_version),result);
    result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid,s.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type','owner.addon.updated','payload',result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',result,'result',result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code = PG_EXCEPTION_DETAIL, message = MESSAGE_TEXT;
    err := bar_local.record_refusal((p_envelope->>'operation_id')::uuid,code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.cmd_owner_addon_set(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_owner_addon_set(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES ('cmd_owner_addon_set') ON CONFLICT DO NOTHING;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_owner_addons;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_owner_addons(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC, bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(p_token_hash text,p_device_id uuid,p_authority_id uuid,
  p_authority_epoch bigint,p_query text,p_filters jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE c bar_local.session_context; prefs jsonb; watermark bigint;
BEGIN
  IF p_query IS DISTINCT FROM 'owner.addon_preferences' THEN
    c := bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
    PERFORM bar_local.assert_operation_addon(p_query);
    RETURN bar_local.query_dispatch_before_owner_addons(p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  c := bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  SELECT jsonb_agg(jsonb_build_object('addon_key',k,'enabled',COALESCE(p.enabled,true),'version',COALESCE(p.version,0)) ORDER BY k)
    INTO prefs FROM unnest(ARRAY['bar_stock_purchasing_pro','bar_accounting_workforce']) k
    LEFT JOIN bar_local.owner_addon_preferences p ON p.business_id = c.business_id AND p.addon_key = k;
  SELECT commit_sequence INTO watermark FROM bar_local.authority_counter WHERE singleton;
  RETURN jsonb_build_object('data',jsonb_build_object('business_id',c.business_id,'preferences',prefs),
    'scope',jsonb_build_object('business_id',c.business_id,'outlet_id',c.outlet_id,'actor_staff_id',c.staff_id,'device_id',c.device_id,'role',c.role),
    'snapshot_watermark',COALESCE(watermark,0),'complete',true,'unavailable','[]'::jsonb,
    'pagination',jsonb_build_object('has_more',false,'next_cursor',NULL),
    'as_of',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
