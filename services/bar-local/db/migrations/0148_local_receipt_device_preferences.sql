-- Let the authenticated POS view use only non-secret, bounded device settings
-- needed by the existing Till and receipt-output route. Do not expose the
-- drawer PIN, payment-terminal metadata, or arbitrary future preference keys.

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_receipt_profile;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_receipt_profile(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,
  p_device_id uuid,
  p_authority_id uuid,
  p_authority_epoch bigint,
  p_query text,
  p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_outlet uuid;
  v_preferences jsonb := '{}'::jsonb;
  v_version integer := 0;
  v_updated_at timestamptz;
  v_watermark bigint;
  v_data jsonb;
  v_scope jsonb;
  v_as_of text;
BEGIN
  IF p_query IS DISTINCT FROM 'device.receipt_profile' THEN
    RETURN bar_local.query_dispatch_before_receipt_profile(
      p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters
    );
  END IF;

  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.view');
  v_outlet := bar_local.query_outlet(v_ctx, v_filters);
  IF v_ctx.device_id <> p_device_id THEN
    PERFORM bar_local.raise_business('DEVICE_SCOPE_MISMATCH', 'Receipt preferences belong to another POS computer.');
  END IF;

  SELECT p.preferences, p.version, p.updated_at
    INTO v_preferences, v_version, v_updated_at
    FROM bar_local.device_preferences p
   WHERE p.business_id = v_ctx.business_id
     AND p.outlet_id = v_outlet
     AND p.device_id = v_ctx.device_id;
  IF NOT FOUND THEN
    v_preferences := '{}'::jsonb;
    v_version := 0;
    v_updated_at := NULL;
  END IF;

  v_preferences := jsonb_strip_nulls(jsonb_build_object(
    'receipt_printer_name', v_preferences->'receipt_printer_name',
    'receipt_paper_width', v_preferences->'receipt_paper_width',
    'receipt_print_mode', v_preferences->'receipt_print_mode',
    'auto_print_receipts', v_preferences->'auto_print_receipts',
    'receipt_cut_enabled', v_preferences->'receipt_cut_enabled',
    'escpos_enabled', v_preferences->'escpos_enabled',
    'escpos_connection_type', v_preferences->'escpos_connection_type',
    'escpos_network_host', v_preferences->'escpos_network_host',
    'escpos_network_port', v_preferences->'escpos_network_port',
    'escpos_printer_path', v_preferences->'escpos_printer_path',
    'escpos_codepage', v_preferences->'escpos_codepage',
    'escpos_timeout_ms', v_preferences->'escpos_timeout_ms',
    'cash_drawer_enabled', v_preferences->'cash_drawer_enabled',
    'cash_drawer_manual', v_preferences->'cash_drawer_manual',
    'cash_drawer_open_on_cash', v_preferences->'cash_drawer_open_on_cash',
    'cash_drawer_open_timing', v_preferences->'cash_drawer_open_timing',
    'cash_drawer_pulse_on_ms', v_preferences->'cash_drawer_pulse_on_ms',
    'cash_drawer_pulse_off_ms', v_preferences->'cash_drawer_pulse_off_ms',
    'cash_drawer_command', v_preferences->'cash_drawer_command',
    'barcode_scanner_enabled', v_preferences->'barcode_scanner_enabled',
    'barcode_scanner_min_length', v_preferences->'barcode_scanner_min_length',
    'barcode_scanner_max_length', v_preferences->'barcode_scanner_max_length',
    'barcode_scanner_inter_key_ms', v_preferences->'barcode_scanner_inter_key_ms',
    'barcode_scanner_idle_complete_ms', v_preferences->'barcode_scanner_idle_complete_ms',
    'barcode_scanner_accept_enter', v_preferences->'barcode_scanner_accept_enter',
    'barcode_scanner_accept_tab', v_preferences->'barcode_scanner_accept_tab',
    'barcode_scanner_prefix', v_preferences->'barcode_scanner_prefix',
    'barcode_scanner_suffix', v_preferences->'barcode_scanner_suffix',
    'barcode_scanner_sound_enabled', v_preferences->'barcode_scanner_sound_enabled',
    'customer_display_enabled', v_preferences->'customer_display_enabled',
    'display_welcome_message', v_preferences->'display_welcome_message',
    'display_customer_display_id', v_preferences->'display_customer_display_id',
    'display_bar_display_id', v_preferences->'display_bar_display_id',
    'display_kitchen_display_id', v_preferences->'display_kitchen_display_id',
    'display_customer_auto_open', v_preferences->'display_customer_auto_open'
  ));

  SELECT COALESCE(commit_sequence, 0)
    INTO v_watermark
    FROM bar_local.authority_counter
   WHERE singleton;
  v_data := jsonb_build_object(
    'preferences', v_preferences,
    'version', v_version,
    'updated_at', CASE WHEN v_updated_at IS NULL THEN NULL
      ELSE to_char(v_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END
  );
  v_scope := jsonb_build_object(
    'business_id', v_ctx.business_id,
    'outlet_id', v_outlet,
    'actor_staff_id', v_ctx.staff_id,
    'role', v_ctx.role,
    'device_id', v_ctx.device_id
  );
  v_as_of := to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  RETURN jsonb_build_object(
    'data', v_data,
    'pagination', jsonb_build_object('next_cursor', NULL, 'has_more', false),
    'snapshot_watermark', COALESCE(v_watermark, 0),
    'scope', v_scope,
    'as_of', v_as_of,
    'complete', true,
    'unavailable', '[]'::jsonb
  );
END;
$$;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
