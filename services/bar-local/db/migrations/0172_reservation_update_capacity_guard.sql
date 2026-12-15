-- Reservation edits must use the same outlet capacity model and authority
-- sequence lock as creation. Both commands compare real timestamp intervals so
-- reservations spanning midnight conflict with adjacent business dates. This
-- migration changes existing commands only;
-- it does not edit reservation data or apply itself to any installed database.
CREATE OR REPLACE FUNCTION bar_local.cmd_reservation_create(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_date date := NULLIF(v_payload->>'reservation_date', '')::date;
  v_time time := NULLIF(v_payload->>'reservation_time', '')::time;
  v_duration integer := COALESCE(NULLIF(v_payload->>'duration_minutes', '')::integer, 90);
  v_party integer := NULLIF(v_payload->>'party_size', '')::integer;
  v_name text := NULLIF(btrim(COALESCE(v_payload->>'customer_name', '')), '');
  v_phone text := NULLIF(btrim(COALESCE(v_payload->>'customer_phone', '')), '');
  v_source text := COALESCE(NULLIF(v_payload->>'source', ''), 'phone');
  v_notes text := NULLIF(btrim(COALESCE(v_payload->>'notes', '')), '');
  v_table_ids uuid[] := COALESCE(ARRAY(SELECT (value #>> '{}')::uuid FROM jsonb_array_elements(COALESCE(v_payload->'table_ids','[]'::jsonb)) value), '{}'::uuid[]);
  v_total_seats integer := 0;
  v_booked integer := 0;
  v_row jsonb;
  v_error jsonb;
  v_code text;
  v_message text;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF v_date IS NULL OR v_date < bar_local.current_business_date() THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Choose a reservation date from today onwards.');
    END IF;
    IF v_name IS NULL OR v_party IS NULL OR v_party < 1 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A guest name and party size of at least one are required.');
    END IF;
    IF v_time IS NULL OR v_duration < 15 OR v_duration > 1440 OR v_source NOT IN ('phone','walk_in','whatsapp','online','manager') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The reservation time, duration or source is not valid.');
    END IF;
    IF cardinality(v_table_ids) > 0 THEN
      SELECT COALESCE(sum(t.seats), 0) INTO v_total_seats FROM bar_local.dining_tables t
       WHERE t.business_id = v_ctx.business_id AND t.outlet_id = v_ctx.outlet_id AND t.active
         AND t.id = ANY(v_table_ids);
    ELSE
      SELECT COALESCE(sum(t.seats), 0) INTO v_total_seats FROM bar_local.dining_tables t
       WHERE t.business_id = v_ctx.business_id AND t.outlet_id = v_ctx.outlet_id AND t.active;
    END IF;
    SELECT COALESCE(sum(r.party_size), 0) INTO v_booked FROM bar_local.reservations r
     WHERE r.business_id = v_ctx.business_id AND r.outlet_id = v_ctx.outlet_id
       AND r.reservation_date BETWEEN (v_date - 1) AND (v_date + 1)
       AND r.status IN ('booked','confirmed','seated')
       AND (r.reservation_date + r.reservation_time) < ((v_date + v_time) + (v_duration || ' minutes')::interval)
       AND (v_date + v_time) < ((r.reservation_date + r.reservation_time) + (COALESCE(r.duration_minutes, 90) || ' minutes')::interval);
    IF v_booked + v_party > v_total_seats THEN
      PERFORM bar_local.raise_business('reservation_capacity_full',
        'No capacity remains for that time. Add this caller to the reservation waitlist instead.');
    END IF;
    INSERT INTO bar_local.reservations (business_id, outlet_id, reservation_date, reservation_time, duration_minutes,
      customer_name, customer_phone, party_size, source, notes, status, table_ids, version,
      created_by, updated_by, operation_id)
    VALUES (v_ctx.business_id, v_ctx.outlet_id, v_date, v_time, v_duration, v_name, v_phone, v_party,
      v_source, v_notes, 'booked', v_table_ids, 1, v_ctx.staff_id, v_ctx.staff_id, (p_envelope->>'operation_id')::uuid)
    RETURNING to_jsonb(reservations.*) INTO v_row;
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'reservation.created', (p_envelope->>'operation_id')::uuid, NULL, v_row);
    v_row := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_row, v_row, NULL, bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_row, 'result', v_row);
  EXCEPTION
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_reservation_create(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_reservation_create(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_reservation_create(text,uuid,jsonb,text,text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_reservation_create(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_reservation_create(text,uuid,jsonb,text,text) TO bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_reservation_update(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_id uuid;
  v_row bar_local.reservations%ROWTYPE;
  v_before jsonb;
  v_after jsonb;
  v_date date;
  v_time time;
  v_duration integer;
  v_party integer;
  v_name text;
  v_phone text;
  v_notes text;
  v_total_seats integer := 0;
  v_booked integer := 0;
  v_error jsonb;
  v_code text;
  v_message text;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true, 'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;

  -- This is the existing authority-wide serialization lock. Keep it ahead of
  -- the reservation row lock so edits and creates share one capacity order.
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    v_id := NULLIF(v_payload->>'reservation_id', '')::uuid;
    SELECT * INTO v_row FROM bar_local.reservations
     WHERE id = v_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND OR v_row.status IN ('completed','cancelled','no_show') THEN
      PERFORM bar_local.raise_business('RESERVATION_NOT_EDITABLE', 'This reservation is not available for editing.');
    END IF;
    IF NULLIF(v_payload->>'expected_version', '')::integer IS DISTINCT FROM v_row.version THEN
      PERFORM bar_local.raise_business('RESERVATION_VERSION_CONFLICT', 'The reservation changed since it was loaded. Refresh before saving.');
    END IF;

    v_date := COALESCE(NULLIF(v_payload->>'reservation_date', '')::date, v_row.reservation_date);
    v_time := COALESCE(NULLIF(v_payload->>'reservation_time', '')::time, v_row.reservation_time);
    v_duration := COALESCE(NULLIF(v_payload->>'duration_minutes', '')::integer, v_row.duration_minutes);
    v_party := NULLIF(v_payload->>'party_size', '')::integer;
    v_name := NULLIF(btrim(COALESCE(v_payload->>'customer_name', '')), '');
    v_phone := NULLIF(btrim(COALESCE(v_payload->>'customer_phone', '')), '');
    v_notes := NULLIF(btrim(COALESCE(v_payload->>'notes', '')), '');

    IF v_date IS NULL OR v_date < bar_local.current_business_date() THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Choose a reservation date from today onwards.');
    END IF;
    IF v_time IS NULL OR v_duration IS NULL OR v_duration < 15 OR v_duration > 1440 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The reservation time or duration is not valid. Use a duration from 15 to 1440 minutes.');
    END IF;
    IF v_name IS NULL OR v_party IS NULL OR v_party < 1 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A guest name and party size of at least one are required.');
    END IF;

    -- Match cmd_reservation_create: assigned reservations use the active
    -- assigned tables; unassigned reservations use all active outlet tables.
    IF cardinality(COALESCE(v_row.table_ids, '{}'::uuid[])) > 0 THEN
      SELECT COALESCE(sum(t.seats), 0) INTO v_total_seats FROM bar_local.dining_tables t
       WHERE t.business_id = v_ctx.business_id AND t.outlet_id = v_ctx.outlet_id AND t.active
         AND t.id = ANY(v_row.table_ids);
    ELSE
      SELECT COALESCE(sum(t.seats), 0) INTO v_total_seats FROM bar_local.dining_tables t
       WHERE t.business_id = v_ctx.business_id AND t.outlet_id = v_ctx.outlet_id AND t.active;
    END IF;
    SELECT COALESCE(sum(r.party_size), 0) INTO v_booked FROM bar_local.reservations r
     WHERE r.business_id = v_ctx.business_id AND r.outlet_id = v_ctx.outlet_id
       AND r.id <> v_row.id
       AND r.reservation_date BETWEEN (v_date - 1) AND (v_date + 1)
       AND r.status IN ('booked','confirmed','seated')
       AND (r.reservation_date + r.reservation_time) < ((v_date + v_time) + (v_duration || ' minutes')::interval)
       AND (v_date + v_time) < ((r.reservation_date + r.reservation_time) + (COALESCE(r.duration_minutes, 90) || ' minutes')::interval);
    IF v_booked + v_party > v_total_seats THEN
      PERFORM bar_local.raise_business('reservation_capacity_full',
        'No capacity remains for that time. Add this caller to the reservation waitlist instead.');
    END IF;

    v_before := to_jsonb(v_row);
    UPDATE bar_local.reservations
       SET reservation_date = v_date,
           reservation_time = v_time,
           duration_minutes = v_duration,
           customer_name = v_name,
           customer_phone = v_phone,
           party_size = v_party,
           notes = v_notes,
           version = version + 1, updated_by = v_ctx.staff_id, updated_at = now()
     WHERE id = v_id
     RETURNING to_jsonb(reservations.*) INTO v_after;
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'reservation.updated', (p_envelope->>'operation_id')::uuid, v_before, v_after);
    v_after := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_after, v_after, NULL, bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_after, 'result', v_after);
  EXCEPTION
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
    WHEN invalid_text_representation OR datetime_field_overflow OR numeric_value_out_of_range THEN
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, 'VALIDATION_FAILED',
        'The reservation date, time, duration, party size, version, or identity is invalid.');
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_reservation_update(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_reservation_update(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_reservation_update(text,uuid,jsonb,text,text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_reservation_update(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_reservation_update(text,uuid,jsonb,text,text) TO bar_local_runtime;
