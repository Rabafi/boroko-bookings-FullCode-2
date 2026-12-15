-- Local Bar station configuration for the original Kitchen Stations screen.
-- Ticket rows are deliberately not inferred from arbitrary sales here; they
-- require an explicit, immutable product-to-station routing contract first.

CREATE TABLE bar_local.prep_stations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  type text NOT NULL CHECK (type IN ('kitchen','bar','prep','other')),
  enabled boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  updated_by uuid NOT NULL REFERENCES bar_local.staff(id),
  operation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE bar_local.prep_stations OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.prep_stations FROM PUBLIC, bar_local_runtime;
CREATE UNIQUE INDEX prep_stations_name_per_outlet_unique
  ON bar_local.prep_stations (business_id, outlet_id, lower(name));
CREATE INDEX prep_stations_list_idx
  ON bar_local.prep_stations (business_id, outlet_id, id);

CREATE OR REPLACE FUNCTION bar_local.cmd_station_save(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_station_id uuid := NULLIF(v_payload->>'station_id', '')::uuid;
  v_name text := btrim(COALESCE(v_payload->>'name', ''));
  v_type text := COALESCE(NULLIF(v_payload->>'type', ''), 'kitchen');
  v_enabled boolean := COALESCE((v_payload->>'enabled')::boolean, true);
  v_expected integer := NULLIF(v_payload->>'expected_version', '')::integer;
  v_station bar_local.prep_stations%ROWTYPE;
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
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true,
        'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF jsonb_typeof(v_payload) IS DISTINCT FROM 'object'
       OR v_name = '' OR length(v_name) > 120 OR v_name ~ '[[:cntrl:]]'
       OR v_type NOT IN ('kitchen','bar','prep','other') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Enter a station name up to 120 characters and choose a valid station type.');
    END IF;
    IF v_station_id IS NOT NULL THEN
      SELECT * INTO v_station FROM bar_local.prep_stations
       WHERE id = v_station_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id FOR UPDATE;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('STATION_NOT_FOUND', 'This station is not available in the signed-in outlet. Refresh the station list.');
      END IF;
      IF v_expected IS NULL OR v_expected <> v_station.version THEN
        PERFORM bar_local.raise_business('STATION_VERSION_CONFLICT', 'This station changed on another till. Refresh and review before saving.');
      END IF;
      v_before := to_jsonb(v_station);
      UPDATE bar_local.prep_stations
         SET name = v_name, type = v_type, enabled = v_enabled,
             version = version + 1, updated_by = v_ctx.staff_id, operation_id = (p_envelope->>'operation_id')::uuid,
             updated_at = clock_timestamp()
       WHERE id = v_station_id
       RETURNING to_jsonb(prep_stations.*) INTO v_after;
    ELSE
      IF v_expected IS NOT NULL THEN
        PERFORM bar_local.raise_business('STATION_VERSION_CONFLICT', 'The station is not present at the version you loaded. Refresh before saving.');
      END IF;
      INSERT INTO bar_local.prep_stations
        (business_id, outlet_id, name, type, enabled, created_by, updated_by, operation_id)
      VALUES (v_ctx.business_id, v_ctx.outlet_id, v_name, v_type, v_enabled, v_ctx.staff_id, v_ctx.staff_id,
        (p_envelope->>'operation_id')::uuid)
      RETURNING to_jsonb(prep_stations.*) INTO v_after;
      v_before := NULL;
    END IF;
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      CASE WHEN v_station_id IS NULL THEN 'prep.station.created' ELSE 'prep.station.updated' END,
      (p_envelope->>'operation_id')::uuid, v_before, v_after);
    v_after := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_after, v_after, NULL, bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_after, 'result', v_after);
  EXCEPTION
    WHEN unique_violation THEN
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, 'DUPLICATE_STATION', 'A station with this name already exists in this outlet.');
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cmd_station_delete(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_station_id uuid := NULLIF(v_payload->>'station_id', '')::uuid;
  v_expected integer := NULLIF(v_payload->>'expected_version', '')::integer;
  v_station bar_local.prep_stations%ROWTYPE;
  v_before jsonb;
  v_result jsonb;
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
      RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'replayed', true,
        'receipt', v_claim.receipt, 'result', v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'replayed', true, 'error', v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF v_station_id IS NULL OR v_expected IS NULL THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Refresh the selected station before removing it.');
    END IF;
    SELECT * INTO v_station FROM bar_local.prep_stations
     WHERE id = v_station_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('STATION_NOT_FOUND', 'This station is not available in the signed-in outlet. Refresh the station list.');
    END IF;
    IF v_station.version <> v_expected THEN
      PERFORM bar_local.raise_business('STATION_VERSION_CONFLICT', 'This station changed on another till. Refresh before removing it.');
    END IF;
    v_before := to_jsonb(v_station);
    DELETE FROM bar_local.prep_stations WHERE id = v_station_id;
    v_result := jsonb_build_object('station_id', v_station_id, 'deleted', true, 'version', v_expected);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'prep.station.deleted', (p_envelope->>'operation_id')::uuid, v_before, v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_result, v_result, NULL, bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_result, 'result', v_result);
  EXCEPTION
    WHEN foreign_key_violation THEN
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, 'STATION_IN_USE', 'This station is still used by a saved prep route. Reassign the route before removing it.');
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
ALTER FUNCTION bar_local.cmd_station_delete(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_station_delete(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_station_delete(text,uuid,jsonb,text,text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_station_delete(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_station_delete(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_station_save'), ('cmd_station_delete') ON CONFLICT DO NOTHING;

-- Query: pos.stations. The query returns a complete, outlet-scoped page with
-- the same authority watermark contract as the other local operational lists.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_prep_stations;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_prep_stations(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_outlet uuid;
  v_limit integer;
  v_watermark bigint;
  v_data jsonb := '[]'::jsonb;
  v_has_more boolean := false;
  v_next text;
  v_as_of text;
  v_scope jsonb;
BEGIN
  IF p_query IS DISTINCT FROM 'pos.stations' THEN
    RETURN bar_local.query_dispatch_before_prep_stations(
      p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
  END IF;
  c := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities, 'pos.view');
  v_outlet := bar_local.query_outlet(c, v_filters);
  v_limit := bar_local.query_limit(v_filters);
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope := jsonb_build_object('business_id', c.business_id, 'outlet_id', v_outlet,
    'actor_staff_id', c.staff_id, 'role', c.role, 'device_id', c.device_id);

  SELECT COALESCE(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.id), '[]'::jsonb) INTO v_data
    FROM (
      SELECT s.id, s.name, s.type, s.enabled, s.version, s.created_at, s.updated_at
        FROM bar_local.prep_stations s
       WHERE s.business_id = c.business_id AND s.outlet_id = v_outlet
         AND (COALESCE((v_filters->>'include_disabled')::boolean, false) OR s.enabled)
         AND (v_filters->>'cursor' IS NULL OR s.id::text > v_filters->>'cursor')
       ORDER BY s.id LIMIT v_limit + 1
    ) x;
  IF jsonb_array_length(v_data) > v_limit THEN
    v_data := v_data - v_limit;
    v_has_more := true;
    v_next := v_data->-1->>'id';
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

