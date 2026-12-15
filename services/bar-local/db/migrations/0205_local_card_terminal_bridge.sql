-- Card terminal integration for a local Bar: the owner may choose manual
-- entry, a local device bridge, or a provider API, and the Till (pos.view)
-- must read the non-secret connection details it needs to send an amount.
-- The bridge itself stays outside this app: each bank/terminal supplier
-- provides the local middleware, and this Bar only speaks its HTTP JSON
-- contract. No terminal secret, card data or approval is stored here.

-- ---------------------------------------------------------------------------
-- device.preferences.update: allow the card terminal connection fields
-- ---------------------------------------------------------------------------

ALTER FUNCTION bar_local.cmd_device_preferences_update(text,uuid,jsonb,text,text)
  RENAME TO cmd_device_preferences_update_before_card_terminal;
REVOKE ALL ON FUNCTION bar_local.cmd_device_preferences_update_before_card_terminal(text,uuid,jsonb,text,text)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.cmd_device_preferences_update(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_input jsonb := p_envelope->'payload'->'preferences';
  v_before jsonb;
  v_next jsonb;
  v_version integer;
  v_expected_version integer;
  v_updated_at timestamptz;
  v_result jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
  v_key text;
  v_value jsonb;
  v_text text;
  v_number numeric;
  v_current_min integer;
  v_current_max integer;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'settings.manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true,
        'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF jsonb_typeof(v_payload) IS DISTINCT FROM 'object' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The device preference request is not valid.');
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_payload) AS k(key)
                WHERE k.key NOT IN ('preferences','expected_version')) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The device preference request contains an unsupported field.');
    END IF;
    IF jsonb_typeof(v_input) IS DISTINCT FROM 'object' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Device preferences must be an object.');
    END IF;
    IF v_input = '{}'::jsonb THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Choose at least one device preference to save.');
    END IF;
    IF jsonb_typeof(v_payload->'expected_version') IS DISTINCT FROM 'number'
       OR (v_payload->>'expected_version') !~ '^(0|[1-9][0-9]{0,9})$'
       OR (v_payload->>'expected_version')::numeric > 2147483646 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Load the current device preferences before saving.');
    END IF;
    v_expected_version := (v_payload->>'expected_version')::integer;

    -- SQL remains authoritative even when the shared command contract rejects
    -- the same invalid fields. The drawer pin, terminal secrets and test claims
    -- are deliberately absent from this allowlist. A bridge URL is a local
    -- address, not a credential, and is stored plainly like the printer host.
    FOR v_key, v_value IN SELECT key, value FROM jsonb_each(v_input)
    LOOP
      v_text := v_value #>> '{}';
      IF v_key NOT IN (
        'receipt_printer_name','receipt_paper_width','receipt_print_mode',
        'auto_print_receipts','receipt_cut_enabled',
        'cash_drawer_enabled','cash_drawer_manual','cash_drawer_open_on_cash',
        'cash_drawer_open_timing','cash_drawer_pin','cash_drawer_pulse_on_ms','cash_drawer_pulse_off_ms','cash_drawer_command',
        'escpos_enabled','escpos_connection_type','escpos_network_host','escpos_network_port',
        'escpos_printer_path','escpos_codepage','escpos_timeout_ms',
        'barcode_scanner_enabled','barcode_scanner_min_length','barcode_scanner_max_length',
        'barcode_scanner_inter_key_ms','barcode_scanner_idle_complete_ms','barcode_scanner_accept_enter',
        'barcode_scanner_accept_tab','barcode_scanner_prefix','barcode_scanner_suffix','barcode_scanner_sound_enabled',
        'customer_display_enabled','display_welcome_message','display_customer_display_id',
        'display_bar_display_id','display_kitchen_display_id','display_customer_auto_open',
        'payment_terminal_provider','payment_terminal_name','payment_terminal_mode',
        'payment_terminal_bridge_url','payment_terminal_timeout_ms'
      ) THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A device preference field is not supported.');
      END IF;

      IF v_key IN (
        'auto_print_receipts','receipt_cut_enabled','cash_drawer_enabled','cash_drawer_manual',
        'cash_drawer_open_on_cash','escpos_enabled','barcode_scanner_enabled','barcode_scanner_accept_enter',
        'barcode_scanner_accept_tab','barcode_scanner_sound_enabled','customer_display_enabled','display_customer_auto_open'
      ) THEN
        IF jsonb_typeof(v_value) IS DISTINCT FROM 'boolean' THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A device on/off preference must be true or false.');
        END IF;
      ELSIF v_key IN ('receipt_paper_width','receipt_print_mode','cash_drawer_open_timing','cash_drawer_pin',
        'cash_drawer_command','escpos_connection_type','escpos_codepage','payment_terminal_mode') THEN
        IF jsonb_typeof(v_value) IS DISTINCT FROM 'string' THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A device choice is not valid.');
        END IF;
        IF (v_key = 'receipt_paper_width' AND v_text NOT IN ('58mm','80mm','A4'))
           OR (v_key = 'receipt_print_mode' AND v_text NOT IN ('windows','escpos'))
           OR (v_key = 'cash_drawer_open_timing' AND v_text NOT IN ('after_payment','before_receipt'))
           OR (v_key = 'cash_drawer_command' AND v_text <> 'ESC/POS kick')
           OR (v_key = 'cash_drawer_pin' AND v_text NOT IN ('0','1'))
           OR (v_key = 'payment_terminal_mode' AND v_text NOT IN ('manual','local_bridge','provider_api'))
           OR (v_key = 'escpos_connection_type' AND v_text NOT IN ('network','share','serial','path'))
           OR (v_key = 'escpos_codepage' AND v_text NOT IN ('cp437','cp850','cp858','cp860','cp863','cp865')) THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A device choice is not supported.');
        END IF;
      ELSIF v_key IN ('receipt_printer_name','escpos_network_host','escpos_printer_path',
        'barcode_scanner_prefix','barcode_scanner_suffix','display_welcome_message',
        'display_customer_display_id','display_bar_display_id','display_kitchen_display_id',
        'payment_terminal_provider','payment_terminal_name','payment_terminal_bridge_url') THEN
        IF jsonb_typeof(v_value) IS DISTINCT FROM 'string' OR v_text ~ '[[:cntrl:]]' THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A device text preference is not valid.');
        END IF;
        IF (v_key = 'receipt_printer_name' AND length(v_text) > 160)
           OR (v_key = 'escpos_network_host' AND length(v_text) > 253)
           OR (v_key = 'escpos_printer_path' AND (length(v_text) > 512 OR position('@' IN v_text) > 0))
           OR (v_key IN ('barcode_scanner_prefix','barcode_scanner_suffix') AND length(v_text) > 16)
           OR (v_key = 'display_welcome_message' AND length(v_text) > 140)
           OR (v_key IN ('display_customer_display_id','display_bar_display_id','display_kitchen_display_id') AND length(v_text) > 128)
           OR (v_key IN ('payment_terminal_provider','payment_terminal_name') AND length(v_text) > 100)
           OR (v_key = 'payment_terminal_bridge_url' AND length(v_text) > 512) THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A device text preference is too long.');
        END IF;
        IF v_key = 'escpos_network_host' AND v_text <> '' AND v_text !~ '^[A-Za-z0-9][A-Za-z0-9.-]*$' THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Enter a printer host name or IP address without credentials.');
        END IF;
        IF v_key = 'payment_terminal_bridge_url' AND v_text <> '' AND v_text !~* '^https?://[^[:space:]]+$' THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Enter an http(s) bridge address without spaces or credentials.');
        END IF;
      ELSE
        IF jsonb_typeof(v_value) IS DISTINCT FROM 'number'
           OR (v_value::text) !~ '^(0|[1-9][0-9]{0,8})$' THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A numeric device preference is not a whole number.');
        END IF;
        v_number := (v_value #>> '{}')::numeric;
        IF (v_key = 'cash_drawer_pulse_on_ms' AND v_number NOT BETWEEN 10 AND 2550)
           OR (v_key = 'cash_drawer_pulse_off_ms' AND v_number NOT BETWEEN 10 AND 2550)
           OR (v_key = 'escpos_network_port' AND v_number NOT BETWEEN 1 AND 65535)
           OR (v_key = 'escpos_timeout_ms' AND v_number NOT BETWEEN 1500 AND 60000)
           OR (v_key = 'payment_terminal_timeout_ms' AND v_number NOT BETWEEN 1500 AND 60000)
           OR (v_key = 'barcode_scanner_min_length' AND v_number NOT BETWEEN 1 AND 128)
           OR (v_key = 'barcode_scanner_max_length' AND v_number NOT BETWEEN 1 AND 128)
           OR (v_key = 'barcode_scanner_inter_key_ms' AND v_number NOT BETWEEN 10 AND 1000)
           OR (v_key = 'barcode_scanner_idle_complete_ms' AND v_number NOT BETWEEN 50 AND 2000) THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A numeric device preference is outside its supported range.');
        END IF;
      END IF;
    END LOOP;

    -- The seed row is inserted before locking, so concurrent first-time writes
    -- serialize on the same scoped key and cannot both accept version zero.
    INSERT INTO bar_local.device_preferences (business_id, outlet_id, device_id, preferences, version)
    VALUES (v_ctx.business_id, v_ctx.outlet_id, v_ctx.device_id, '{}'::jsonb, 0)
    ON CONFLICT (business_id, outlet_id, device_id) DO NOTHING;
    SELECT preferences, version INTO v_before, v_version
      FROM bar_local.device_preferences
     WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id AND device_id = v_ctx.device_id
     FOR UPDATE;
    IF v_expected_version <> v_version THEN
      PERFORM bar_local.raise_business('VERSION_CONFLICT', 'Device preferences changed on this POS. Refresh and review them before saving again.');
    END IF;
    IF v_version >= 2147483647 THEN
      PERFORM bar_local.raise_business('VERSION_CONFLICT', 'The device preference version is exhausted. Contact the local administrator.');
    END IF;
    v_next := v_before || v_input;
    v_current_min := COALESCE((v_next->>'barcode_scanner_min_length')::integer, 4);
    v_current_max := COALESCE((v_next->>'barcode_scanner_max_length')::integer, 128);
    IF v_current_min > v_current_max THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The scanner minimum cannot exceed its maximum.');
    END IF;
    UPDATE bar_local.device_preferences
       SET preferences = v_next, version = v_version + 1, updated_by = v_ctx.staff_id, updated_at = clock_timestamp()
     WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id AND device_id = v_ctx.device_id
     RETURNING version, updated_at INTO v_version, v_updated_at;
    v_result := jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_ctx.outlet_id,
      'device_id', v_ctx.device_id, 'preferences', v_next, 'version', v_version,
      'updated_at', to_char(v_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'device.preferences.updated', (p_envelope->>'operation_id')::uuid,
      jsonb_build_object('preferences', v_before, 'version', v_version - 1), v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result,
      jsonb_build_array(jsonb_build_object('event_type','device.preferences.updated','payload',v_result)),
      bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
    v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_device_preferences_update(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_device_preferences_update(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_device_preferences_update(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_device_preferences_update')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- device.till_profile: the authenticated Till may read this POS computer's
-- own non-secret preferences (pos.view). Same row and scope as
-- device.preferences, which stays restricted to settings.manage callers.
-- ---------------------------------------------------------------------------

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_till_profile;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_till_profile(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_outlet uuid;
  v_watermark bigint;
  v_data jsonb;
  v_scope jsonb;
  v_as_of text;
BEGIN
  IF p_query IS DISTINCT FROM 'device.till_profile' THEN
    RETURN bar_local.query_dispatch_before_till_profile(
      p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
  END IF;
  c := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities, 'pos.view');
  v_outlet := bar_local.query_outlet(c, v_filters);
  SELECT jsonb_build_object('preferences', p.preferences, 'version', p.version,
      'updated_at', CASE WHEN p.updated_at IS NULL THEN NULL
        ELSE to_char(p.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END)
    INTO v_data
    FROM bar_local.device_preferences p
   WHERE p.business_id = c.business_id AND p.outlet_id = v_outlet AND p.device_id = c.device_id;
  IF NOT FOUND THEN
    v_data := jsonb_build_object('preferences','{}'::jsonb,'version',0,'updated_at',NULL);
  END IF;
  SELECT COALESCE(commit_sequence, 0) INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_scope := jsonb_build_object('business_id', c.business_id, 'outlet_id', v_outlet,
    'actor_staff_id', c.staff_id, 'role', c.role, 'device_id', c.device_id);
  v_as_of := to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  RETURN jsonb_build_object('data', v_data,
    'pagination', jsonb_build_object('next_cursor', NULL, 'has_more', false),
    'snapshot_watermark', COALESCE(v_watermark, 0), 'scope', v_scope, 'as_of', v_as_of,
    'complete', true, 'unavailable', '[]'::jsonb);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
