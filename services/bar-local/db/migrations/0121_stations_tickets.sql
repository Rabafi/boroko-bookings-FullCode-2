-- Original Kitchen board, Station setup and Kitchen analytics on the local Bar
-- authority. Stations and tickets are business/outlet scoped and versioned.
-- Ticket state changes are one atomic operation keyed by the caller's stable
-- operation ID; illegal transitions are refused with a machine-readable
-- TICKET_STATE_CONFLICT and never silently overwrite a later state.

CREATE TABLE bar_local.service_stations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  name text NOT NULL,
  type text NOT NULL DEFAULT 'kitchen' CHECK (type IN ('kitchen','bar','prep','other')),
  enabled boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  updated_by uuid NOT NULL REFERENCES bar_local.staff(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  UNIQUE (business_id, outlet_id, name)
);
ALTER TABLE bar_local.service_stations OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.service_stations FROM PUBLIC, bar_local_runtime;
CREATE INDEX service_stations_outlet_idx ON bar_local.service_stations (business_id, outlet_id, name);

CREATE TABLE bar_local.service_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  order_number text,
  table_name text,
  station_id uuid REFERENCES bar_local.service_stations(id),
  station text,
  service_mode text NOT NULL DEFAULT 'counter' CHECK (service_mode IN ('counter','tab')),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','preparing','ready','served')),
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text,
  waiter_name text,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  ready_at timestamptz,
  served_at timestamptz,
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id)
);
ALTER TABLE bar_local.service_tickets OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.service_tickets FROM PUBLIC, bar_local_runtime;
CREATE INDEX service_tickets_outlet_idx ON bar_local.service_tickets (business_id, outlet_id, created_at DESC, id DESC);
CREATE INDEX service_tickets_station_idx ON bar_local.service_tickets (business_id, outlet_id, station, status);

-- ---------------------------------------------------------------------------
-- ticket.status
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION bar_local.cmd_ticket_status(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_id uuid := NULLIF(v_payload->>'ticket_id', '')::uuid;
  v_target text := NULLIF(v_payload->>'status', '');
  v_expected integer := NULLIF(v_payload->>'expected_version', '')::integer;
  v_row bar_local.service_tickets%ROWTYPE;
  v_before jsonb;
  v_after jsonb;
  v_next text;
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
    IF v_target NOT IN ('preparing','ready','served') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The ticket status is not recognised.');
    END IF;
    SELECT * INTO v_row FROM bar_local.service_tickets
     WHERE id = v_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('TICKET_NOT_FOUND', 'The ticket could not be found in this outlet.');
    END IF;
    v_next := CASE v_row.status WHEN 'new' THEN 'preparing' WHEN 'preparing' THEN 'ready' WHEN 'ready' THEN 'served' ELSE NULL END;
    IF v_next IS DISTINCT FROM v_target THEN
      PERFORM bar_local.raise_business('TICKET_STATE_CONFLICT',
        'This ticket is ' || v_row.status || ' and cannot move directly to ' || v_target || '. Refresh the board.');
    END IF;
    IF v_expected IS NOT NULL AND v_row.version <> v_expected THEN
      PERFORM bar_local.raise_business('TICKET_STATE_CONFLICT', 'The ticket changed since it was shown. Refresh the board before updating it.');
    END IF;
    v_before := to_jsonb(v_row);
    UPDATE bar_local.service_tickets
       SET status = v_target,
           started_at = COALESCE(started_at, CASE WHEN v_target = 'preparing' THEN now() END),
           ready_at = COALESCE(ready_at, CASE WHEN v_target = 'ready' THEN now() END),
           served_at = COALESCE(served_at, CASE WHEN v_target = 'served' THEN now() END),
           version = version + 1
     WHERE id = v_id
     RETURNING to_jsonb(service_tickets.*) INTO v_after;
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'ticket.status', (p_envelope->>'operation_id')::uuid, v_before, v_after);
    v_after := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_after, v_after, NULL, bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_after, 'result', v_after);
  EXCEPTION
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_ticket_status(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_ticket_status(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_ticket_status(text,uuid,jsonb,text,text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_ticket_status(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_ticket_status(text,uuid,jsonb,text,text) TO bar_local_runtime;

-- ---------------------------------------------------------------------------
-- station.save / station.delete
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION bar_local.cmd_station_save(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_id uuid := NULLIF(v_payload->>'station_id', '')::uuid;
  v_name text := NULLIF(btrim(COALESCE(v_payload->>'name', '')), '');
  v_type text := COALESCE(NULLIF(v_payload->>'type', ''), 'kitchen');
  v_enabled boolean := COALESCE((v_payload->>'enabled')::boolean, true);
  v_expected integer := NULLIF(v_payload->>'expected_version', '')::integer;
  v_row bar_local.service_stations%ROWTYPE;
  v_exists boolean := false;
  v_before jsonb;
  v_after jsonb;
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
    IF v_name IS NULL OR v_type NOT IN ('kitchen','bar','prep','other') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A station name and valid type are required.');
    END IF;
    IF v_id IS NOT NULL THEN
      SELECT * INTO v_row FROM bar_local.service_stations
       WHERE id = v_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id FOR UPDATE;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('STATION_NOT_FOUND', 'The station could not be found in this outlet.');
      END IF;
      v_exists := true;
      IF v_row.version <> v_expected THEN
        PERFORM bar_local.raise_business('STATION_VERSION_CONFLICT', 'The station changed since it was loaded. Refresh before saving.');
      END IF;
      IF EXISTS (SELECT 1 FROM bar_local.service_stations s
                  WHERE s.business_id = v_ctx.business_id AND s.outlet_id = v_ctx.outlet_id
                    AND s.name = v_name AND s.id <> v_id) THEN
        PERFORM bar_local.raise_business('DUPLICATE_RECORD', 'Another station already uses this name.');
      END IF;
      v_before := to_jsonb(v_row);
      UPDATE bar_local.service_stations
         SET name = v_name, type = v_type, enabled = v_enabled, version = version + 1,
             updated_by = v_ctx.staff_id, updated_at = now()
       WHERE id = v_id
       RETURNING to_jsonb(service_stations.*) INTO v_after;
    ELSE
      IF v_expected IS NOT NULL THEN
        PERFORM bar_local.raise_business('STATION_VERSION_CONFLICT', 'No station exists for the loaded version. Refresh before saving.');
      END IF;
      INSERT INTO bar_local.service_stations (business_id, outlet_id, name, type, enabled,
        created_by, updated_by, operation_id)
      VALUES (v_ctx.business_id, v_ctx.outlet_id, v_name, v_type, v_enabled,
        v_ctx.staff_id, v_ctx.staff_id, (p_envelope->>'operation_id')::uuid)
      RETURNING to_jsonb(service_stations.*) INTO v_after;
      v_before := NULL;
    END IF;
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      CASE WHEN v_exists THEN 'station.updated' ELSE 'station.created' END,
      (p_envelope->>'operation_id')::uuid, v_before, v_after);
    v_after := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_after, v_after, NULL, bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_after, 'result', v_after);
  EXCEPTION
    WHEN unique_violation THEN
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, 'DUPLICATE_RECORD', 'Another station already uses this name.');
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_station_save(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_station_save(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_station_save(text,uuid,jsonb,text,text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_station_save(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_station_save(text,uuid,jsonb,text,text) TO bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_station_delete(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_id uuid := NULLIF(v_payload->>'station_id', '')::uuid;
  v_row bar_local.service_stations%ROWTYPE;
  v_before jsonb;
  v_after jsonb;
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
    SELECT * INTO v_row FROM bar_local.service_stations
     WHERE id = v_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('STATION_NOT_FOUND', 'The station could not be found in this outlet.');
    END IF;
    IF EXISTS (SELECT 1 FROM bar_local.service_tickets t
                WHERE t.business_id = v_ctx.business_id AND t.outlet_id = v_ctx.outlet_id
                  AND t.status IN ('new','preparing','ready')
                  AND (t.station_id = v_id OR t.station = v_row.name)) THEN
      PERFORM bar_local.raise_business('STATION_IN_USE', 'This station has active tickets. Clear the board before deleting it.');
    END IF;
    v_before := to_jsonb(v_row);
    DELETE FROM bar_local.service_stations WHERE id = v_id RETURNING to_jsonb(service_stations.*) INTO v_after;
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'station.deleted', (p_envelope->>'operation_id')::uuid, v_before, NULL);
    v_after := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_after, v_after, NULL, bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_after, 'result', v_after);
  EXCEPTION
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_station_delete(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_station_delete(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_station_delete(text,uuid,jsonb,text,text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_station_delete(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_station_delete(text,uuid,jsonb,text,text) TO bar_local_runtime;

INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_ticket_status'), ('cmd_station_save'), ('cmd_station_delete')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Queries: pos.stations, pos.tickets, reports.kitchen_timing
-- ---------------------------------------------------------------------------

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_stations_tickets;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_stations_tickets(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  v_outlet uuid;
  v_limit integer;
  v_watermark bigint;
  v_scope jsonb;
  v_as_of text;
  v_data jsonb := '[]'::jsonb;
  v_has_more boolean := false;
  v_next text;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
BEGIN
  IF p_query NOT IN ('pos.stations','pos.tickets','reports.kitchen_timing') THEN
    RETURN bar_local.query_dispatch_before_stations_tickets(p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
  END IF;
  c := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  IF p_query = 'reports.kitchen_timing' THEN
    PERFORM bar_local.assert_capability(c.capabilities, 'pos.reports');
  ELSE
    PERFORM bar_local.assert_capability(c.capabilities, 'pos.view');
  END IF;
  v_outlet := bar_local.query_outlet(c, v_filters);
  v_limit := bar_local.query_limit(v_filters);
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope := jsonb_build_object('business_id', c.business_id, 'outlet_id', v_outlet,
    'actor_staff_id', c.staff_id, 'role', c.role, 'device_id', c.device_id);

  IF p_query = 'pos.stations' THEN
    SELECT COALESCE(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.name), '[]'::jsonb) INTO v_data
      FROM (
        SELECT s.id, s.name, s.type, s.enabled, s.version, s.created_at, s.updated_at
          FROM bar_local.service_stations s
         WHERE s.business_id = c.business_id AND s.outlet_id = v_outlet
           AND (COALESCE((v_filters->>'include_disabled')::boolean, true) OR s.enabled)
           AND (v_filters->>'cursor' IS NULL OR s.name > v_filters->>'cursor')
         ORDER BY s.name LIMIT v_limit + 1
      ) x;
    IF jsonb_array_length(v_data) > v_limit THEN
      v_data := v_data - v_limit;
      v_has_more := true;
      v_next := v_data->-1->>'name';
    END IF;

  ELSIF p_query = 'pos.tickets' THEN
    SELECT COALESCE(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.created_at, x.id), '[]'::jsonb) INTO v_data
      FROM (
        SELECT t.id, t.order_number, t.table_name, t.station_id, t.station, t.service_mode, t.status,
               t.items, t.notes, t.waiter_name, t.version, t.created_at, t.started_at, t.ready_at, t.served_at
          FROM bar_local.service_tickets t
         WHERE t.business_id = c.business_id AND t.outlet_id = v_outlet
           AND (v_filters->>'station' IS NULL OR t.station = v_filters->>'station' OR t.station_id::text = v_filters->>'station')
           AND (v_filters->>'status' IS NULL
                OR (v_filters->>'status' = 'active' AND t.status NOT IN ('served'))
                OR t.status = v_filters->>'status')
           AND t.created_at::date >= COALESCE(NULLIF(v_filters->>'from', '')::date, bar_local.current_business_date())
           AND t.created_at::date <= COALESCE(NULLIF(v_filters->>'to', '')::date, bar_local.current_business_date())
           AND (v_filters->>'cursor' IS NULL OR t.id::text > v_filters->>'cursor')
         ORDER BY t.created_at, t.id LIMIT v_limit + 1
      ) x;
    IF jsonb_array_length(v_data) > v_limit THEN
      v_data := v_data - v_limit;
      v_has_more := true;
      v_next := v_data->-1->>'id';
    END IF;

  ELSIF p_query = 'reports.kitchen_timing' THEN
    SELECT COALESCE(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.station), '[]'::jsonb) INTO v_data
      FROM (
        SELECT COALESCE(t.station, 'Unassigned') AS station,
               count(*) AS total_tickets,
               count(*) FILTER (WHERE t.status IN ('new','preparing')) AS active_tickets,
               count(*) FILTER (WHERE t.status = 'ready') AS ready_count,
               count(*) FILTER (WHERE t.status = 'served') AS served_count,
               COALESCE(round(avg(EXTRACT(EPOCH FROM (t.ready_at - t.created_at)) / 60)
                 FILTER (WHERE t.ready_at IS NOT NULL), 2), 0) AS avg_prep_minutes
          FROM bar_local.service_tickets t
         WHERE t.business_id = c.business_id AND t.outlet_id = v_outlet
           AND t.created_at::date >= COALESCE(NULLIF(v_filters->>'from', '')::date, bar_local.current_business_date() - 6)
           AND t.created_at::date <= COALESCE(NULLIF(v_filters->>'to', '')::date, bar_local.current_business_date())
           AND (v_filters->>'station' IS NULL OR t.station = v_filters->>'station' OR t.station_id::text = v_filters->>'station')
         GROUP BY COALESCE(t.station, 'Unassigned')
      ) x;
  END IF;

  RETURN jsonb_build_object('data', v_data,
    'pagination', jsonb_build_object('next_cursor', v_next, 'has_more', v_has_more),
    'snapshot_watermark', COALESCE(v_watermark, 0), 'scope', v_scope, 'as_of', v_as_of,
    'complete', true, 'unavailable', '[]'::jsonb);
END;
$$;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
