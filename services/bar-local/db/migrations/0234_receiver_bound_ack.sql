-- F16 (2026-12-13 audit): delivery and receipt ownership could diverge when
-- the receiver changed. The 0221 claim stamps the batch with the destination
-- being sent to, but cloud_sync_acknowledge never verified WHICH receiver
-- acknowledged: a delayed ack from the old receiver after a reclaim/restamp
-- would credit the new receiver's watermark. The ack now requires the
-- expected receiver (the destination this attempt actually sent to) to equal
-- the batch's stamped receiver_url in the same row-locked transaction, and
-- records the acknowledging receiver on the receipt row. The 5-parameter
-- overload is dropped; the worker passes the destination it used.
ALTER TABLE bar_local.cloud_sync_receipts
  ADD COLUMN IF NOT EXISTS receiver_url text;

CREATE OR REPLACE FUNCTION bar_local.cloud_sync_acknowledge(
  p_batch_id uuid,
  p_manifest_hash text,
  p_receiver_state text,
  p_receiver_reference text,
  p_received_at timestamptz,
  p_expected_receiver_url text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_batch bar_local.export_batches%ROWTYPE;
  v_existing bar_local.cloud_sync_receipts%ROWTYPE;
  v_received timestamptz := COALESCE(p_received_at, now());
BEGIN
  IF p_receiver_state NOT IN ('received', 'validated', 'ingested') THEN
    PERFORM bar_local.raise_business('EXPORT_ACK_INVALID', 'The receiver acknowledgement state is not recognised.');
  END IF;
  IF p_manifest_hash IS NULL OR p_manifest_hash !~ '^[0-9a-f]{64}$' THEN
    PERFORM bar_local.raise_business('EXPORT_ACK_INVALID', 'The receiver acknowledgement did not include a valid manifest hash.');
  END IF;
  SELECT * INTO v_batch FROM bar_local.export_batches WHERE batch_id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('EXPORT_BATCH_NOT_FOUND', 'The export batch no longer exists.');
  END IF;
  IF v_batch.manifest_hash <> p_manifest_hash THEN
    PERFORM bar_local.raise_business('EXPORT_ACK_HASH_MISMATCH', 'The receiver acknowledged a different manifest payload. Keep the original batch and review the conflict.');
  END IF;
  IF p_expected_receiver_url IS NULL OR v_batch.receiver_url IS DISTINCT FROM p_expected_receiver_url THEN
    PERFORM bar_local.raise_business('EXPORT_ACK_RECEIVER_MISMATCH', 'The acknowledgement does not match the receiver this batch is stamped for. The batch was not credited; it remains pending for its stamped receiver.');
  END IF;

  SELECT * INTO v_existing FROM bar_local.cloud_sync_receipts
   WHERE batch_id = p_batch_id AND receiver_state = p_receiver_state
   FOR UPDATE;
  IF FOUND THEN
    IF v_existing.manifest_hash <> p_manifest_hash
       OR COALESCE(v_existing.receiver_reference, '') <> COALESCE(p_receiver_reference, '')
       OR v_existing.receiver_url IS DISTINCT FROM p_expected_receiver_url THEN
      PERFORM bar_local.raise_business('EXPORT_ACK_CONFLICT', 'This batch was already acknowledged with different receiver evidence.');
    END IF;
  ELSE
    INSERT INTO bar_local.cloud_sync_receipts
      (batch_id, manifest_hash, receiver_state, receiver_reference, received_at, receiver_url)
    VALUES (p_batch_id, p_manifest_hash, p_receiver_state, p_receiver_reference, v_received, p_expected_receiver_url);
  END IF;

  IF p_receiver_state = 'ingested' THEN
    UPDATE bar_local.export_batches
       SET status = 'acknowledged',
           acknowledged_at = v_received,
           acknowledged_by = 'cloud_receiver',
           receiver_reference = p_receiver_reference,
           receiver_received_at = v_received,
           transport_status = 'ingested',
           last_error = NULL,
           updated_at = now()
     WHERE batch_id = p_batch_id;
  ELSE
    UPDATE bar_local.export_batches
       SET transport_status = p_receiver_state,
           receiver_reference = p_receiver_reference,
           receiver_received_at = v_received,
           updated_at = now()
     WHERE batch_id = p_batch_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'batch_id', p_batch_id,
    'receiver_state', p_receiver_state,
    'receiver_url', p_expected_receiver_url,
    'acknowledged', p_receiver_state = 'ingested',
    'acknowledged_watermark', (
      SELECT max(to_sequence) FROM bar_local.export_batches
       WHERE status = 'acknowledged' AND business_id = v_batch.business_id
    ),
    'pending_events', (
      SELECT count(*) FROM bar_local.outbox o
       WHERE o.business_id = v_batch.business_id AND o.export_batch_id IS NULL
    )
  );
END;
$$;
REVOKE ALL ON FUNCTION bar_local.cloud_sync_acknowledge(uuid, text, text, text, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cloud_sync_acknowledge(uuid, text, text, text, timestamptz, text) TO bar_local_runtime;
DROP FUNCTION IF EXISTS bar_local.cloud_sync_acknowledge(uuid, text, text, text, timestamptz);
