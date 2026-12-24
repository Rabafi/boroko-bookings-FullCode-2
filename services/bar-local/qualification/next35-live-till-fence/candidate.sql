-- UNINSTALLED. Depends on the separate NEXT35 forecast integration candidate.
-- These private functions must run on the same connection and transaction as
-- the eventual draft save. No runtime grants are provided.
CREATE FUNCTION bar_local.lock_forecast_fence_scope(t text,dev uuid,aid uuid,ep bigint,review uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; r bar_local.stock_forecast_reviews%ROWTYPE;
  mark bigint; devices jsonb; n integer;
BEGIN
  c:=bar_local.query_session(t,dev,aid,ep);
  PERFORM bar_local.assert_capability(c.capabilities,'inventory.manage');
  PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
  -- Prevent new pairings, revocations and key changes until commit.
  LOCK TABLE bar_local.devices IN SHARE MODE;
  SELECT commit_sequence INTO STRICT mark FROM bar_local.authority_counter WHERE singleton FOR UPDATE;
  c:=bar_local.current_session(t,dev,aid,ep,c.business_id,c.outlet_id);
  SELECT * INTO r FROM bar_local.stock_forecast_reviews WHERE id=review AND business_id=c.business_id
    AND outlet_id=c.outlet_id AND authority_id=aid AND authority_epoch=ep
    AND actor_staff_id=c.staff_id AND device_id=dev;
  IF NOT FOUND OR r.expires_at<=clock_timestamp() OR r.source_watermark<>mark THEN
    PERFORM bar_local.raise_business('RECOMMENDATION_STALE','Review the forecast again.'); END IF;
  -- Include revoked tills until their retirement and outstanding work have
  -- independently been reconciled. Missing keys block the entire fence.
  SELECT count(*),coalesce(jsonb_agg(jsonb_build_object('device_id',id,'status',status,
    'public_key',journal_public_key,'fingerprint',journal_public_key_fingerprint) ORDER BY id),'[]')
    INTO n,devices FROM bar_local.devices WHERE business_id=c.business_id AND outlet_id=c.outlet_id;
  IF n NOT BETWEEN 1 AND 64 OR EXISTS(SELECT 1 FROM bar_local.devices WHERE business_id=c.business_id
    AND outlet_id=c.outlet_id AND (status<>'active' OR journal_public_key IS NULL OR journal_public_key_fingerprint IS NULL)) THEN
    PERFORM bar_local.raise_business('TILL_CATCHUP_REQUIRED','Every registered active till needs a verified signing identity.'); END IF;
  RETURN jsonb_build_object('review_id',r.id,'authority_id',aid,'authority_epoch',ep,
    'business_id',c.business_id,'outlet_id',c.outlet_id,'requesting_device_id',dev,
    'source_watermark',mark,'devices',devices,'transaction_id',txid_current()::text);
END;
$$;

-- Called only after signature verification by the trusted service. Every
-- journal entry must resolve to the exact terminal operation on this till.
-- Conversely, every stored operation on the till must appear in the manifest.
CREATE FUNCTION bar_local.check_forecast_fence_manifest(b uuid,o uuid,dev uuid,manifest jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF jsonb_typeof(manifest) IS DISTINCT FROM 'array' OR jsonb_array_length(manifest)>2000 THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(manifest) x
    WHERE coalesce(x->>'operation_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      OR coalesce(x->>'payload_hash','') !~ '^[0-9a-f]{64}$'
      OR coalesce(x->>'status','') NOT IN ('committed','refused')) THEN RETURN false; END IF;
  IF (SELECT count(DISTINCT x->>'operation_id') FROM jsonb_array_elements(manifest) x)<>jsonb_array_length(manifest) THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(manifest) x LEFT JOIN bar_local.operations op
    ON op.operation_id=(x->>'operation_id')::uuid AND op.business_id=b AND op.outlet_id=o AND op.device_id=dev
      AND op.payload_hash=x->>'payload_hash' AND op.status=x->>'status'
    WHERE op.operation_id IS NULL) THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM bar_local.operations op WHERE op.business_id=b AND op.outlet_id=o AND op.device_id=dev
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(manifest) x WHERE (x->>'operation_id')::uuid=op.operation_id))
    THEN RETURN false; END IF;
  RETURN true;
END;
$$;
ALTER FUNCTION bar_local.lock_forecast_fence_scope(text,uuid,uuid,bigint,uuid) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.check_forecast_fence_manifest(uuid,uuid,uuid,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.lock_forecast_fence_scope(text,uuid,uuid,bigint,uuid),
  bar_local.check_forecast_fence_manifest(uuid,uuid,uuid,jsonb) FROM PUBLIC,bar_local_runtime;
