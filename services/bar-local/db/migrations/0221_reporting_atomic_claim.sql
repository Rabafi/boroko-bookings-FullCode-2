-- Atomic reporting destination claim.
--
-- Receiver provenance across a destination switch requires the claim and
-- the send to agree: cloud_sync_mark_uploading(batch, expected_receiver)
-- now stamps the batch with the exact receiver the caller is about to send
-- to, in the same row-locked transaction, and refuses (receiver_changed)
-- when the prepared stamp or the live config no longer matches. A stale
-- 'uploading' claim from a dead attempt may be reclaimed/restamped (the
-- drain advisory lock guarantees a single live uploader). The config
-- rebind (0219) additionally excludes in-flight 'uploading' batches, so a
-- destination switch mid-upload can never restamp a batch that is on the
-- wire to the old receiver; its acknowledgement stays credited to the old
-- destination and the new receiver remains waiting until it acknowledges.

CREATE OR REPLACE FUNCTION bar_local.cloud_sync_mark_uploading(p_batch_id uuid, p_expected_receiver_url text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_batch bar_local.export_batches%ROWTYPE;
  v_config bar_local.cloud_sync_config%ROWTYPE;
BEGIN
  SELECT * INTO v_batch FROM bar_local.export_batches WHERE batch_id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('EXPORT_BATCH_NOT_FOUND', 'The export batch no longer exists.');
  END IF;
  IF v_batch.status = 'acknowledged' THEN
    RETURN jsonb_build_object('ok', true, 'status', 'acknowledged', 'replayed', true);
  END IF;
  SELECT * INTO v_config FROM bar_local.cloud_sync_config WHERE singleton;
  -- The expected destination is the URL the caller is about to send to. A
  -- mismatch against a prepared (not yet claimed) batch means the operator
  -- repointed reporting after preparation: refuse the claim so nothing is
  -- sent to the wrong receiver under this batch's stamp. A stale claim
  -- from a dead attempt (transport_status='uploading', no live uploader —
  -- the drain advisory lock is per-run) may be reclaimed and restamped.
  IF v_batch.receiver_url IS NOT NULL
     AND v_batch.receiver_url IS DISTINCT FROM p_expected_receiver_url
     AND v_batch.transport_status IS DISTINCT FROM 'uploading' THEN
    RETURN jsonb_build_object('ok', false, 'status', 'receiver_changed', 'receiver_url', v_batch.receiver_url);
  END IF;
  IF v_config.receiver_url IS DISTINCT FROM p_expected_receiver_url THEN
    RETURN jsonb_build_object('ok', false, 'status', 'receiver_changed', 'receiver_url', v_batch.receiver_url);
  END IF;
  UPDATE bar_local.export_batches
     SET transport_status = 'uploading',
         receiver_url = p_expected_receiver_url,
         attempts = attempts + 1,
         last_attempt_at = now(),
         last_error = NULL,
         updated_at = now()
   WHERE batch_id = p_batch_id;
  RETURN jsonb_build_object('ok', true, 'status', 'uploading', 'attempts', v_batch.attempts + 1, 'receiver_url', p_expected_receiver_url);
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cloud_sync_config_set(
  p_token_hash text,
  p_device_id uuid,
  p_config jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_existing bar_local.cloud_sync_config%ROWTYPE;
  v_enabled boolean;
  v_receiver text;
  v_schedule text;
  v_daily time;
  v_limit integer;
  v_key_id text;
  v_business uuid;
BEGIN
  v_ctx := bar_local.service_session(p_token_hash, p_device_id);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'settings.manage');
  IF p_config IS NULL OR jsonb_typeof(p_config) <> 'object' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The cloud synchronisation configuration must be a JSON object.');
  END IF;
  SELECT * INTO v_business FROM bar_local.business WHERE id = v_ctx.business_id;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('TENANT_SCOPE_MISMATCH', 'The authenticated business does not exist.');
  END IF;
  SELECT * INTO v_existing FROM bar_local.cloud_sync_config WHERE singleton FOR UPDATE;
  -- Reject wrong JSON types before casting so a malformed body cannot surface as
  -- a raw PostgreSQL cast error instead of an actionable validation message.
  IF p_config ? 'enabled' AND jsonb_typeof(p_config->'enabled') <> 'boolean' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'enabled must be true or false.');
  END IF;
  IF p_config ? 'batch_limit'
     AND (jsonb_typeof(p_config->'batch_limit') NOT IN ('number', 'string')
          OR (p_config->>'batch_limit') !~ '^[0-9]{1,4}$') THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'batch_limit must be a whole number between 1 and 1000.');
  END IF;
  -- Omitted keys keep their committed value. Only an explicit null or empty
  -- string clears a nullable field, so an operator cannot silently drop a
  -- receiver address or signing key by saving a partial form.
  v_enabled := COALESCE((p_config->>'enabled')::boolean, v_existing.enabled, false);
  v_receiver := CASE
    WHEN p_config ? 'receiver_url' THEN NULLIF(btrim(COALESCE(p_config->>'receiver_url', '')), '')
    ELSE v_existing.receiver_url
  END;
  v_schedule := COALESCE(NULLIF(p_config->>'schedule_mode', ''), v_existing.schedule_mode, 'fifteen_minutes');
  v_limit := COALESCE((p_config->>'batch_limit')::integer, v_existing.batch_limit, 200);
  v_key_id := CASE
    WHEN p_config ? 'signing_key_id' THEN NULLIF(btrim(COALESCE(p_config->>'signing_key_id', '')), '')
    ELSE v_existing.signing_key_id
  END;
  IF v_schedule NOT IN ('fifteen_minutes', 'daily') THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'schedule_mode must be fifteen_minutes or daily.');
  END IF;
  IF v_limit IS NULL OR v_limit < 1 OR v_limit > 1000 THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'batch_limit must be a whole number between 1 and 1000.');
  END IF;
  BEGIN
    IF p_config ? 'daily_at' THEN
      v_daily := COALESCE(NULLIF(p_config->>'daily_at', '')::time, '23:30'::time);
    ELSE
      v_daily := COALESCE(v_existing.daily_at, '23:30'::time);
    END IF;
  EXCEPTION WHEN others THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'daily_at must be a 24-hour time such as 23:30.');
  END;
  IF v_enabled AND v_receiver IS NULL THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A receiver URL is required before cloud synchronisation can be enabled.');
  END IF;
  IF v_enabled AND v_key_id IS NULL THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A signing key identifier is required before cloud synchronisation can be enabled.');
  END IF;
  IF v_enabled AND v_existing.business_id = v_ctx.business_id
     AND v_existing.linked_outlet_id IS NOT NULL
     AND v_existing.linked_outlet_id <> v_ctx.outlet_id THEN
    PERFORM bar_local.raise_business('OUTLET_SCOPE_MISMATCH', 'Cloud owner sync is bound to a different outlet. Reconnect through the outlet that owns this receiver approval.');
  END IF;

  UPDATE bar_local.cloud_sync_config
     SET enabled = v_enabled,
         business_id = v_ctx.business_id,
         linked_outlet_id = CASE
           WHEN v_existing.business_id IS DISTINCT FROM v_ctx.business_id OR v_existing.linked_outlet_id IS NULL THEN v_ctx.outlet_id
           ELSE v_existing.linked_outlet_id
         END,
         receiver_url = v_receiver,
         schedule_mode = v_schedule,
         daily_at = v_daily,
         batch_limit = v_limit,
         signing_key_id = v_key_id,
         updated_at = now(),
         updated_by = v_ctx.staff_id
   WHERE singleton;

  -- An explicit destination change rebinds only still-pending batches to
  -- the new receiver (same batch/outbox IDs; the signed manifest hash does
  -- not include the receiver). Acknowledged batches keep their stamp and
  -- evidence. Unsent batches are therefore never uploaded to a receiver
  -- other than the one stamped on them.
  IF v_receiver IS DISTINCT FROM v_existing.receiver_url THEN
    UPDATE bar_local.export_batches
       SET receiver_url = v_receiver
     WHERE business_id = v_ctx.business_id
       AND acknowledged_at IS NULL
       AND transport_status IS DISTINCT FROM 'uploading'
       AND status IN ('ready', 'integration_disabled');
  END IF;

  PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
    'cloud_sync.config.updated', NULL, NULL,
    jsonb_build_object('enabled', v_enabled, 'receiver_url', v_receiver,
      'schedule_mode', v_schedule, 'daily_at', to_char(v_daily, 'HH24:MI'),
       'batch_limit', v_limit, 'signing_key_id', v_key_id,
       'outlet_id', CASE WHEN v_existing.business_id IS DISTINCT FROM v_ctx.business_id OR v_existing.linked_outlet_id IS NULL THEN v_ctx.outlet_id ELSE v_existing.linked_outlet_id END));
  RETURN bar_local.cloud_sync_status();
END;
$$;

REVOKE ALL ON FUNCTION bar_local.cloud_sync_mark_uploading(uuid) FROM PUBLIC, bar_local_runtime;
REVOKE ALL ON FUNCTION bar_local.cloud_sync_mark_uploading(uuid,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cloud_sync_mark_uploading(uuid,text) TO bar_local_runtime;
REVOKE ALL ON FUNCTION bar_local.cloud_sync_config_set(text,uuid,jsonb) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cloud_sync_config_set(text,uuid,jsonb) TO bar_local_runtime;
