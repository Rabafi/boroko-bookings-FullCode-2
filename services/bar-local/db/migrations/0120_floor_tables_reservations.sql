-- Original Floor, Table setup, Reservations and Waitlist screens on the local
-- Bar authority. Tables, reservations and the waitlist are business/outlet
-- scoped versioned records. Occupancy is derived from committed open tabs and
-- active reservations, never from renderer estimates. Creates and state changes
-- are one atomic operation with stable idempotency and full audit.

-- Compatibility: the original local schema bootstrap defined these shared
-- helpers. This migration is the first in this source tree to resolve them at
-- creation time, so define only the ones that are missing. Existing
-- installations already own the original definitions and are left unchanged.
DO $migration$
BEGIN
  IF pg_catalog.to_regprocedure('bar_local.raise_business(text,text)') IS NULL THEN
    EXECUTE $create$
      CREATE FUNCTION bar_local.raise_business(p_code text, p_message text)
      RETURNS void LANGUAGE plpgsql AS $body$
      BEGIN
        RAISE EXCEPTION '%', p_message USING ERRCODE = 'BL001', DETAIL = p_code;
      END;
      $body$;
    $create$;
  END IF;
  IF pg_catalog.to_regprocedure('bar_local.assert_capability(text[],text)') IS NULL THEN
    EXECUTE $create$
      CREATE FUNCTION bar_local.assert_capability(p_capabilities text[], p_required text)
      RETURNS void LANGUAGE plpgsql AS $body$
      BEGIN
        IF p_required IS NULL OR p_required = '' THEN RETURN; END IF;
        IF NOT (COALESCE(p_capabilities, ARRAY[]::text[]) @> ARRAY[p_required]) THEN
          PERFORM bar_local.raise_business('CAPABILITY_DENIED', 'This operator does not have the required local capability: ' || p_required);
        END IF;
      END;
      $body$;
    $create$;
  END IF;
  IF pg_catalog.to_regprocedure('bar_local.assert_feature(text)') IS NULL THEN
    EXECUTE $create$
      CREATE FUNCTION bar_local.assert_feature(p_feature text)
      RETURNS void LANGUAGE plpgsql AS $body$
      DECLARE
        v_features text[];
      BEGIN
        IF p_feature IS NULL OR p_feature = '' THEN RETURN; END IF;
        SELECT entitlement_features INTO v_features FROM bar_local.authority WHERE singleton;
        IF NOT (COALESCE(v_features, ARRAY[]::text[]) @> ARRAY[p_feature]) THEN
          PERFORM bar_local.raise_business('ENTITLEMENT_DENIED', 'This local authority does not hold the signed entitlement for ' || p_feature);
        END IF;
      END;
      $body$;
    $create$;
  END IF;
  IF pg_catalog.to_regprocedure('bar_local.canonical_jsonb_text(jsonb)') IS NULL THEN
    EXECUTE $create$
      CREATE FUNCTION bar_local.canonical_jsonb_text(p_value jsonb)
      RETURNS text LANGUAGE plpgsql IMMUTABLE AS $body$
      DECLARE
        v_type text := jsonb_typeof(p_value);
        v_result text;
      BEGIN
        IF p_value IS NULL OR v_type = 'null' THEN
          RETURN 'null';
        END IF;
        IF v_type IN ('string', 'number', 'boolean') THEN
          RETURN p_value::text;
        END IF;
        IF v_type = 'array' THEN
          SELECT COALESCE(string_agg(bar_local.canonical_jsonb_text(element), ',' ORDER BY ordinality), '')
            INTO v_result
            FROM jsonb_array_elements(p_value) WITH ORDINALITY AS items(element, ordinality);
          RETURN '[' || v_result || ']';
        END IF;
        IF v_type = 'object' THEN
          SELECT COALESCE(string_agg(to_jsonb(key)::text || ':' || bar_local.canonical_jsonb_text(value), ',' ORDER BY key COLLATE "C"), '')
            INTO v_result
            FROM jsonb_each(p_value);
          RETURN '{' || v_result || '}';
        END IF;
        RAISE EXCEPTION 'Unsupported jsonb type %', v_type USING ERRCODE = 'BL001', DETAIL = 'VALIDATION_FAILED';
      END;
      $body$;
    $create$;
  END IF;
  IF pg_catalog.to_regprocedure('bar_local.sha256_hex(text)') IS NULL THEN
    EXECUTE $create$
      CREATE FUNCTION bar_local.sha256_hex(p_text text)
      RETURNS text LANGUAGE sql IMMUTABLE AS $body$
        SELECT encode(sha256(convert_to(p_text, 'UTF8')), 'hex');
      $body$;
    $create$;
  END IF;
  IF pg_catalog.to_regprocedure('bar_local.audit_row(uuid,uuid,uuid,uuid,text,uuid,jsonb,jsonb)') IS NULL THEN
    EXECUTE $create$
      CREATE FUNCTION bar_local.audit_row(
        p_business_id uuid, p_outlet_id uuid, p_actor uuid, p_device uuid,
        p_action text, p_operation uuid, p_before jsonb, p_after jsonb
      ) RETURNS void LANGUAGE sql AS $body$
        INSERT INTO bar_local.audit_log (business_id, outlet_id, actor_staff_id, device_id, action, operation_id, before, after)
        VALUES (p_business_id, p_outlet_id, p_actor, p_device, p_action, p_operation, p_before, p_after);
      $body$;
    $create$;
  END IF;
  IF pg_catalog.to_regprocedure('bar_local.current_business_date()') IS NULL THEN
    EXECUTE $create$
      CREATE FUNCTION bar_local.current_business_date()
      RETURNS date LANGUAGE sql STABLE AS $body$
        SELECT (now() AT TIME ZONE COALESCE(
          NULLIF((SELECT value #>> '{}' FROM bar_local.settings WHERE key = 'timezone'), ''),
          'Africa/Gaborone'
        ))::date;
      $body$;
    $create$;
  END IF;
  IF pg_catalog.to_regprocedure('bar_local.record_refusal(uuid,text,text)') IS NULL THEN
    EXECUTE $create$
      CREATE FUNCTION bar_local.record_refusal(
        p_operation_id uuid,
        p_code text,
        p_message text
      ) RETURNS jsonb LANGUAGE plpgsql AS $body$
      DECLARE
        v_actor uuid;
        v_business uuid;
        v_outlet uuid;
        v_device uuid;
        v_error jsonb;
      BEGIN
        SELECT actor_staff_id, business_id, outlet_id, device_id
          INTO v_actor, v_business, v_outlet, v_device
          FROM bar_local.operations WHERE operation_id = p_operation_id FOR UPDATE;
        v_error := jsonb_build_object(
          'code', p_code, 'message', p_message, 'retry_same_operation', false,
          'requires_manager', p_code IN ('APPROVAL_REQUIRED','APPROVAL_INVALID','APPROVAL_EXPIRED','APPROVAL_CONSUMED','MAKER_CHECKER_VIOLATION','CAPABILITY_DENIED')
        );
        UPDATE bar_local.operations
           SET status = 'refused', outcome = 'refused', error = v_error, refused_at = now()
         WHERE operation_id = p_operation_id;
        INSERT INTO bar_local.audit_log (business_id, outlet_id, actor_staff_id, device_id, action, operation_id, after)
        VALUES (v_business, v_outlet, v_actor, v_device, 'operation.refused', p_operation_id, v_error);
        RETURN v_error;
      END;
      $body$;
    $create$;
  END IF;
END
$migration$;

-- ---------------------------------------------------------------------------
-- Records
-- ---------------------------------------------------------------------------

CREATE TABLE bar_local.dining_tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  table_number text NOT NULL,
  name text NOT NULL,
  seats integer NOT NULL CHECK (seats >= 1 AND seats <= 500),
  area text,
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  updated_by uuid NOT NULL REFERENCES bar_local.staff(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  UNIQUE (business_id, outlet_id, table_number)
);
ALTER TABLE bar_local.dining_tables OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.dining_tables FROM PUBLIC, bar_local_runtime;
CREATE INDEX dining_tables_outlet_idx ON bar_local.dining_tables (business_id, outlet_id, table_number);
CREATE UNIQUE INDEX dining_tables_active_number ON bar_local.dining_tables (business_id, outlet_id, table_number) WHERE active;

CREATE TABLE bar_local.reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  reservation_date date NOT NULL,
  reservation_time time,
  duration_minutes integer NOT NULL DEFAULT 90 CHECK (duration_minutes BETWEEN 15 AND 1440),
  customer_name text NOT NULL,
  customer_phone text,
  party_size integer NOT NULL CHECK (party_size >= 1),
  source text NOT NULL DEFAULT 'phone' CHECK (source IN ('phone','walk_in','whatsapp','online','manager')),
  notes text,
  status text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','confirmed','waiting','seated','completed','cancelled','no_show')),
  table_ids uuid[] NOT NULL DEFAULT '{}',
  reason text,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  updated_by uuid NOT NULL REFERENCES bar_local.staff(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id)
);
ALTER TABLE bar_local.reservations OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.reservations FROM PUBLIC, bar_local_runtime;
CREATE INDEX reservations_outlet_date_idx ON bar_local.reservations (business_id, outlet_id, reservation_date, id);

CREATE TABLE bar_local.waitlist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  customer_name text NOT NULL,
  customer_phone text,
  party_size integer NOT NULL CHECK (party_size >= 1),
  quoted_wait_minutes integer CHECK (quoted_wait_minutes IS NULL OR quoted_wait_minutes >= 1),
  notes text,
  waitlist_type text NOT NULL DEFAULT 'walk_in' CHECK (waitlist_type IN ('walk_in','reservation')),
  requested_reservation_date date,
  requested_reservation_time time,
  requested_duration_minutes integer CHECK (requested_duration_minutes IS NULL OR requested_duration_minutes BETWEEN 15 AND 1440),
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','seated','removed')),
  table_ids uuid[] NOT NULL DEFAULT '{}',
  removal_reason text,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  updated_by uuid NOT NULL REFERENCES bar_local.staff(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id)
);
ALTER TABLE bar_local.waitlist_entries OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.waitlist_entries FROM PUBLIC, bar_local_runtime;
CREATE INDEX waitlist_entries_outlet_idx ON bar_local.waitlist_entries (business_id, outlet_id, status, id);

-- Occupancy is server truth: an open tab on the table label or a live
-- reservation holding the table. Archived tables refuse archiving while held.
CREATE OR REPLACE FUNCTION bar_local.dining_table_occupied(
  p_table_id uuid, p_business_id uuid, p_outlet_id uuid
) RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, bar_local AS $$
  SELECT EXISTS (
    SELECT 1 FROM bar_local.tabs t
     WHERE t.business_id = p_business_id AND t.outlet_id = p_outlet_id AND t.status = 'open'
       AND t.table_label IN (SELECT name FROM bar_local.dining_tables WHERE id = p_table_id
                             UNION SELECT table_number FROM bar_local.dining_tables WHERE id = p_table_id)
  ) OR EXISTS (
    SELECT 1 FROM bar_local.reservations r
     WHERE r.business_id = p_business_id AND r.outlet_id = p_outlet_id
       AND r.status IN ('booked','confirmed','waiting','seated')
       AND r.reservation_date >= bar_local.current_business_date()
       AND r.table_ids @> ARRAY[p_table_id]
  );
$$;

-- ---------------------------------------------------------------------------
-- table.save
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION bar_local.cmd_table_save(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_table_id uuid := NULLIF(v_payload->>'table_id', '')::uuid;
  v_table_number text := btrim(COALESCE(v_payload->>'table_number', ''));
  v_name text := NULLIF(btrim(COALESCE(v_payload->>'name', '')), '');
  v_seats integer := NULLIF(v_payload->>'seats', '')::integer;
  v_area text := NULLIF(btrim(COALESCE(v_payload->>'area', '')), '');
  v_active boolean := COALESCE((v_payload->>'active')::boolean, true);
  v_expected integer := NULLIF(v_payload->>'expected_version', '')::integer;
  v_row bar_local.dining_tables%ROWTYPE;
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
    IF v_table_number = '' OR v_table_number !~ '^[A-Za-z0-9][A-Za-z0-9 _/-]{0,31}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A table number must be 1-32 letters, digits, spaces, hyphens or slashes.');
    END IF;
    IF v_name IS NULL THEN v_name := v_table_number; END IF;
    IF v_seats IS NULL OR v_seats < 1 OR v_seats > 500 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Seats must be a whole number between 1 and 500.');
    END IF;
    IF v_table_id IS NOT NULL THEN
      SELECT * INTO v_row FROM bar_local.dining_tables
       WHERE id = v_table_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id FOR UPDATE;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('TABLE_NOT_FOUND', 'The table could not be found in this outlet.');
      END IF;
      v_exists := true;
      IF v_row.version <> v_expected THEN
        PERFORM bar_local.raise_business('TABLE_VERSION_CONFLICT', 'The table changed since it was loaded. Refresh before saving.');
      END IF;
      IF NOT v_active AND bar_local.dining_table_occupied(v_table_id, v_ctx.business_id, v_ctx.outlet_id) THEN
        PERFORM bar_local.raise_business('TABLE_OCCUPIED', 'Resolve the open check or reservation before archiving this table.');
      END IF;
      IF (v_table_number <> v_row.table_number OR v_name <> v_row.name)
         AND EXISTS (SELECT 1 FROM bar_local.tabs tb
                      WHERE tb.business_id = v_ctx.business_id AND tb.outlet_id = v_ctx.outlet_id
                        AND tb.status = 'open' AND tb.table_label IN (v_row.name, v_row.table_number)) THEN
        PERFORM bar_local.raise_business('TABLE_OCCUPIED', 'Resolve the open check before renaming this table.');
      END IF;
      IF EXISTS (SELECT 1 FROM bar_local.dining_tables x
                  WHERE x.business_id = v_ctx.business_id AND x.outlet_id = v_ctx.outlet_id
                    AND x.table_number = v_table_number AND x.id <> v_table_id) THEN
        PERFORM bar_local.raise_business('DUPLICATE_RECORD', 'Another table already uses this number.');
      END IF;
      v_before := to_jsonb(v_row);
      UPDATE bar_local.dining_tables
         SET table_number = v_table_number, name = v_name, seats = v_seats, area = v_area,
             active = v_active, version = version + 1, updated_by = v_ctx.staff_id, updated_at = now()
       WHERE id = v_table_id
       RETURNING to_jsonb(dining_tables.*) INTO v_after;
    ELSE
      IF v_expected IS NOT NULL THEN
        PERFORM bar_local.raise_business('TABLE_VERSION_CONFLICT', 'No table exists for the loaded version. Refresh before saving.');
      END IF;
      INSERT INTO bar_local.dining_tables (business_id, outlet_id, table_number, name, seats, area, active,
        created_by, updated_by, operation_id)
      VALUES (v_ctx.business_id, v_ctx.outlet_id, v_table_number, v_name, v_seats, v_area, v_active,
        v_ctx.staff_id, v_ctx.staff_id, (p_envelope->>'operation_id')::uuid)
      RETURNING to_jsonb(dining_tables.*) INTO v_after;
      v_before := NULL;
    END IF;
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      CASE WHEN v_exists THEN 'floor.table.updated' ELSE 'floor.table.created' END,
      (p_envelope->>'operation_id')::uuid, v_before, v_after);
    v_after := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_after, v_after, NULL, bar_local.current_business_date());
    RETURN jsonb_build_object('ok', true, 'outcome', 'committed_local', 'receipt', v_after, 'result', v_after);
  EXCEPTION
    WHEN unique_violation THEN
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, 'DUPLICATE_RECORD', 'Another table already uses this number.');
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_table_save(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_table_save(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_table_save(text,uuid,jsonb,text,text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_table_save(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_table_save(text,uuid,jsonb,text,text) TO bar_local_runtime;

-- ---------------------------------------------------------------------------
-- reservation.create / update / action
-- ---------------------------------------------------------------------------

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
       AND r.reservation_date = v_date AND r.status IN ('booked','confirmed','seated')
       AND r.reservation_time < (v_time + (v_duration || ' minutes')::interval)::time
       AND v_time < (r.reservation_time + (COALESCE(r.duration_minutes, 90) || ' minutes')::interval)::time;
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
  v_id uuid := NULLIF(v_payload->>'reservation_id', '')::uuid;
  v_row bar_local.reservations%ROWTYPE;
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
    SELECT * INTO v_row FROM bar_local.reservations
     WHERE id = v_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND OR v_row.status IN ('completed','cancelled','no_show') THEN
      PERFORM bar_local.raise_business('RESERVATION_NOT_EDITABLE', 'This reservation is not available for editing.');
    END IF;
    IF v_row.version <> NULLIF(v_payload->>'expected_version', '')::integer THEN
      PERFORM bar_local.raise_business('RESERVATION_VERSION_CONFLICT', 'The reservation changed since it was loaded. Refresh before saving.');
    END IF;
    IF NULLIF(btrim(COALESCE(v_payload->>'customer_name', '')), '') IS NULL
       OR COALESCE(NULLIF(v_payload->>'party_size', '')::integer, 0) < 1 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A guest name and party size are required.');
    END IF;
    v_before := to_jsonb(v_row);
    UPDATE bar_local.reservations
       SET reservation_date = COALESCE(NULLIF(v_payload->>'reservation_date', '')::date, v_row.reservation_date),
           reservation_time = COALESCE(NULLIF(v_payload->>'reservation_time', '')::time, v_row.reservation_time),
           duration_minutes = COALESCE(NULLIF(v_payload->>'duration_minutes', '')::integer, v_row.duration_minutes),
           customer_name = btrim(v_payload->>'customer_name'),
           customer_phone = NULLIF(btrim(COALESCE(v_payload->>'customer_phone', '')), ''),
           party_size = NULLIF(v_payload->>'party_size', '')::integer,
           notes = NULLIF(btrim(COALESCE(v_payload->>'notes', '')), ''),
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
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_reservation_update(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_reservation_update(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_reservation_update(text,uuid,jsonb,text,text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_reservation_update(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_reservation_update(text,uuid,jsonb,text,text) TO bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_reservation_action(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_id uuid := NULLIF(v_payload->>'reservation_id', '')::uuid;
  v_action text := NULLIF(v_payload->>'action', '');
  v_table_ids uuid[] := COALESCE(ARRAY(SELECT (value #>> '{}')::uuid FROM jsonb_array_elements(COALESCE(v_payload->'table_ids','[]'::jsonb)) value), '{}'::uuid[]);
  v_row bar_local.reservations%ROWTYPE;
  v_before jsonb;
  v_after jsonb;
  v_seats integer;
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
    IF v_action NOT IN ('confirmed','seated','completed','cancelled','no_show') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The reservation action is not recognised.');
    END IF;
    SELECT * INTO v_row FROM bar_local.reservations
     WHERE id = v_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('RESERVATION_NOT_FOUND', 'The reservation could not be found in this outlet.');
    END IF;
    IF v_action = 'seated' THEN
      IF cardinality(v_table_ids) = 0 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Choose at least one table to seat this party.');
      END IF;
      SELECT COALESCE(sum(t.seats), 0) INTO v_seats FROM bar_local.dining_tables t
       WHERE t.id = ANY(v_table_ids) AND t.business_id = v_ctx.business_id AND t.outlet_id = v_ctx.outlet_id AND t.active;
      IF v_seats < v_row.party_size THEN
        PERFORM bar_local.raise_business('TABLE_CAPACITY_INSUFFICIENT', 'The selected tables cannot seat this party. Choose more tables.');
      END IF;
      IF EXISTS (SELECT 1 FROM bar_local.tabs tb
                  WHERE tb.business_id = v_ctx.business_id AND tb.outlet_id = v_ctx.outlet_id AND tb.status = 'open'
                    AND tb.table_label IN (
                      SELECT label FROM bar_local.dining_tables dt,
                        LATERAL (VALUES (dt.name), (dt.table_number)) AS labels(label)
                       WHERE dt.id = ANY(v_table_ids))) THEN
        PERFORM bar_local.raise_business('TABLE_OCCUPIED', 'One of the selected tables still has an open check. Close or move it before seating.');
      END IF;
    END IF;
    v_before := to_jsonb(v_row);
    UPDATE bar_local.reservations
       SET status = v_action,
           table_ids = CASE WHEN v_action = 'seated' THEN v_table_ids ELSE v_row.table_ids END,
           reason = CASE WHEN v_action IN ('cancelled','no_show') THEN NULLIF(btrim(COALESCE(v_payload->>'reason', '')), '') ELSE v_row.reason END,
           version = version + 1, updated_by = v_ctx.staff_id, updated_at = now()
     WHERE id = v_id
     RETURNING to_jsonb(reservations.*) INTO v_after;
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'reservation.action', (p_envelope->>'operation_id')::uuid, v_before, v_after);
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

ALTER FUNCTION bar_local.cmd_reservation_action(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_reservation_action(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_reservation_action(text,uuid,jsonb,text,text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_reservation_action(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_reservation_action(text,uuid,jsonb,text,text) TO bar_local_runtime;

-- ---------------------------------------------------------------------------
-- waitlist.create / update / seat / remove
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION bar_local.cmd_waitlist_create(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_name text := NULLIF(btrim(COALESCE(v_payload->>'customer_name', '')), '');
  v_phone text := NULLIF(btrim(COALESCE(v_payload->>'customer_phone', '')), '');
  v_party integer := NULLIF(v_payload->>'party_size', '')::integer;
  v_wait integer := NULLIF(v_payload->>'quoted_wait_minutes', '')::integer;
  v_notes text := NULLIF(btrim(COALESCE(v_payload->>'notes', '')), '');
  v_type text := COALESCE(NULLIF(v_payload->>'waitlist_type', ''), 'walk_in');
  v_rdate date := NULLIF(v_payload->>'requested_reservation_date', '')::date;
  v_rtime time := NULLIF(v_payload->>'requested_reservation_time', '')::time;
  v_rdur integer := NULLIF(v_payload->>'requested_duration_minutes', '')::integer;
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
    IF v_name IS NULL OR v_party IS NULL OR v_party < 1 OR v_type NOT IN ('walk_in','reservation') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A guest name, party size and waitlist type are required.');
    END IF;
    IF v_type = 'reservation' AND (v_rdate IS NULL OR v_rtime IS NULL OR v_rdur IS NULL) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A reservation waitlist request needs a date, time and duration.');
    END IF;
    INSERT INTO bar_local.waitlist_entries (business_id, outlet_id, customer_name, customer_phone, party_size,
      quoted_wait_minutes, notes, waitlist_type, requested_reservation_date, requested_reservation_time,
      requested_duration_minutes, status, version, created_by, updated_by, operation_id)
    VALUES (v_ctx.business_id, v_ctx.outlet_id, v_name, v_phone, v_party, v_wait, v_notes, v_type,
      v_rdate, v_rtime, v_rdur, 'waiting', 1, v_ctx.staff_id, v_ctx.staff_id, (p_envelope->>'operation_id')::uuid)
    RETURNING to_jsonb(waitlist_entries.*) INTO v_row;
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'waitlist.created', (p_envelope->>'operation_id')::uuid, NULL, v_row);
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

ALTER FUNCTION bar_local.cmd_waitlist_create(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_waitlist_create(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_waitlist_create(text,uuid,jsonb,text,text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_waitlist_create(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_waitlist_create(text,uuid,jsonb,text,text) TO bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_waitlist_update(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_id uuid := NULLIF(v_payload->>'waitlist_id', '')::uuid;
  v_row bar_local.waitlist_entries%ROWTYPE;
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
    SELECT * INTO v_row FROM bar_local.waitlist_entries
     WHERE id = v_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND OR v_row.status <> 'waiting' THEN
      PERFORM bar_local.raise_business('WAITLIST_NOT_EDITABLE', 'This waitlist entry is no longer waiting.');
    END IF;
    IF v_row.version <> NULLIF(v_payload->>'expected_version', '')::integer THEN
      PERFORM bar_local.raise_business('WAITLIST_VERSION_CONFLICT', 'The walk-in changed since it was loaded. Refresh before saving.');
    END IF;
    IF NULLIF(btrim(COALESCE(v_payload->>'customer_name', '')), '') IS NULL
       OR COALESCE(NULLIF(v_payload->>'party_size', '')::integer, 0) < 1 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A guest name and party size are required.');
    END IF;
    v_before := to_jsonb(v_row);
    UPDATE bar_local.waitlist_entries
       SET customer_name = btrim(v_payload->>'customer_name'),
           customer_phone = NULLIF(btrim(COALESCE(v_payload->>'customer_phone', '')), ''),
           party_size = NULLIF(v_payload->>'party_size', '')::integer,
           quoted_wait_minutes = NULLIF(v_payload->>'quoted_wait_minutes', '')::integer,
           notes = NULLIF(btrim(COALESCE(v_payload->>'notes', '')), ''),
           version = version + 1, updated_by = v_ctx.staff_id, updated_at = now()
     WHERE id = v_id
     RETURNING to_jsonb(waitlist_entries.*) INTO v_after;
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'waitlist.updated', (p_envelope->>'operation_id')::uuid, v_before, v_after);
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

ALTER FUNCTION bar_local.cmd_waitlist_update(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_waitlist_update(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_waitlist_update(text,uuid,jsonb,text,text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_waitlist_update(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_waitlist_update(text,uuid,jsonb,text,text) TO bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_waitlist_seat(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_id uuid := NULLIF(v_payload->>'waitlist_id', '')::uuid;
  v_table_ids uuid[] := COALESCE(ARRAY(SELECT (value #>> '{}')::uuid FROM jsonb_array_elements(COALESCE(v_payload->'table_ids','[]'::jsonb)) value), '{}'::uuid[]);
  v_row bar_local.waitlist_entries%ROWTYPE;
  v_before jsonb;
  v_after jsonb;
  v_seats integer;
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
    SELECT * INTO v_row FROM bar_local.waitlist_entries
     WHERE id = v_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND OR v_row.status <> 'waiting' THEN
      PERFORM bar_local.raise_business('WAITLIST_NOT_EDITABLE', 'This party is no longer waiting.');
    END IF;
    IF cardinality(v_table_ids) = 0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Choose at least one table to seat this party.');
    END IF;
    SELECT COALESCE(sum(t.seats), 0) INTO v_seats FROM bar_local.dining_tables t
     WHERE t.id = ANY(v_table_ids) AND t.business_id = v_ctx.business_id AND t.outlet_id = v_ctx.outlet_id AND t.active;
    IF v_seats < v_row.party_size THEN
      PERFORM bar_local.raise_business('TABLE_CAPACITY_INSUFFICIENT', 'The selected tables cannot seat this party. Choose more tables.');
    END IF;
    IF EXISTS (SELECT 1 FROM bar_local.tabs tb
                WHERE tb.business_id = v_ctx.business_id AND tb.outlet_id = v_ctx.outlet_id AND tb.status = 'open'
                  AND tb.table_label IN (
                    SELECT label FROM bar_local.dining_tables dt,
                      LATERAL (VALUES (dt.name), (dt.table_number)) AS labels(label)
                     WHERE dt.id = ANY(v_table_ids))) THEN
      PERFORM bar_local.raise_business('TABLE_OCCUPIED', 'One of the selected tables still has an open check. Close or move it before seating.');
    END IF;
    v_before := to_jsonb(v_row);
    UPDATE bar_local.waitlist_entries
       SET status = 'seated', table_ids = v_table_ids, version = version + 1,
           updated_by = v_ctx.staff_id, updated_at = now()
     WHERE id = v_id
     RETURNING to_jsonb(waitlist_entries.*) INTO v_after;
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'waitlist.seated', (p_envelope->>'operation_id')::uuid, v_before, v_after);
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

ALTER FUNCTION bar_local.cmd_waitlist_seat(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_waitlist_seat(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_waitlist_seat(text,uuid,jsonb,text,text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_waitlist_seat(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_waitlist_seat(text,uuid,jsonb,text,text) TO bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_waitlist_remove(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_id uuid := NULLIF(v_payload->>'waitlist_id', '')::uuid;
  v_reason text := NULLIF(btrim(COALESCE(v_payload->>'reason', '')), '');
  v_row bar_local.waitlist_entries%ROWTYPE;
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
    IF v_reason IS NULL THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Record why this guest left the waitlist.');
    END IF;
    SELECT * INTO v_row FROM bar_local.waitlist_entries
     WHERE id = v_id AND business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND OR v_row.status <> 'waiting' THEN
      PERFORM bar_local.raise_business('WAITLIST_NOT_EDITABLE', 'This party is no longer waiting.');
    END IF;
    v_before := to_jsonb(v_row);
    UPDATE bar_local.waitlist_entries
       SET status = 'removed', removal_reason = v_reason, version = version + 1,
           updated_by = v_ctx.staff_id, updated_at = now()
     WHERE id = v_id
     RETURNING to_jsonb(waitlist_entries.*) INTO v_after;
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'waitlist.removed', (p_envelope->>'operation_id')::uuid, v_before, v_after);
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

ALTER FUNCTION bar_local.cmd_waitlist_remove(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_waitlist_remove(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_waitlist_remove(text,uuid,jsonb,text,text) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_waitlist_remove(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_waitlist_remove(text,uuid,jsonb,text,text) TO bar_local_runtime;

INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_table_save'), ('cmd_reservation_create'), ('cmd_reservation_update'), ('cmd_reservation_action'),
       ('cmd_waitlist_create'), ('cmd_waitlist_update'), ('cmd_waitlist_seat'), ('cmd_waitlist_remove')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Queries: pos.tables, pos.reservations, pos.waitlist
-- ---------------------------------------------------------------------------

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_floor_tables;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_floor_tables(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC, bar_local_runtime;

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
  IF p_query NOT IN ('pos.tables','pos.reservations','pos.waitlist') THEN
    RETURN bar_local.query_dispatch_before_floor_tables(p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
  END IF;
  c := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities, 'pos.view');
  v_outlet := bar_local.query_outlet(c, v_filters);
  v_limit := bar_local.query_limit(v_filters);
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope := jsonb_build_object('business_id', c.business_id, 'outlet_id', v_outlet,
    'actor_staff_id', c.staff_id, 'role', c.role, 'device_id', c.device_id);

  IF p_query = 'pos.tables' THEN
    SELECT COALESCE(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.table_number), '[]'::jsonb) INTO v_data
      FROM (
        SELECT t.id, t.table_number, t.name, t.seats, t.area, t.active, t.version,
          CASE
            WHEN EXISTS (SELECT 1 FROM bar_local.tabs tb
                          WHERE tb.business_id = t.business_id AND tb.outlet_id = t.outlet_id
                            AND tb.status = 'open' AND tb.table_label IN (t.name, t.table_number)) THEN 'occupied'
            WHEN EXISTS (SELECT 1 FROM bar_local.reservations r
                          WHERE r.business_id = t.business_id AND r.outlet_id = t.outlet_id
                            AND r.reservation_date = bar_local.current_business_date()
                            AND r.status IN ('booked','confirmed','waiting','seated')
                            AND r.table_ids @> ARRAY[t.id]) THEN 'reserved'
            ELSE 'available'
          END AS status,
          (SELECT jsonb_build_object('id', tb.id, 'table_label', tb.table_label, 'opened_at', tb.opened_at,
                  'customer_name', tb.note, 'waiter_name', st.display_name)
             FROM bar_local.tabs tb LEFT JOIN bar_local.staff st ON st.id = tb.owner_staff_id
            WHERE tb.business_id = t.business_id AND tb.outlet_id = t.outlet_id AND tb.status = 'open'
              AND tb.table_label IN (t.name, t.table_number)
            ORDER BY tb.opened_at DESC, tb.id DESC LIMIT 1) AS tab,
          (SELECT jsonb_build_object('id', r.id, 'customer_name', r.customer_name, 'party_size', r.party_size,
                  'status', r.status, 'reservation_time', r.reservation_time)
             FROM bar_local.reservations r
            WHERE r.business_id = t.business_id AND r.outlet_id = t.outlet_id
              AND r.reservation_date = bar_local.current_business_date()
              AND r.status IN ('booked','confirmed','waiting','seated') AND r.table_ids @> ARRAY[t.id]
            ORDER BY r.reservation_time NULLS LAST, r.id LIMIT 1) AS reservation
          FROM bar_local.dining_tables t
         WHERE t.business_id = c.business_id AND t.outlet_id = v_outlet
           AND (COALESCE((v_filters->>'include_inactive')::boolean, false) OR t.active)
           AND (v_filters->>'cursor' IS NULL OR t.table_number > v_filters->>'cursor')
         ORDER BY t.table_number LIMIT v_limit + 1
      ) x;
    IF jsonb_array_length(v_data) > v_limit THEN
      v_data := v_data - v_limit;
      v_has_more := true;
      v_next := v_data->-1->>'table_number';
    END IF;

  ELSIF p_query = 'pos.reservations' THEN
    SELECT COALESCE(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.id), '[]'::jsonb) INTO v_data
      FROM (
        SELECT r.id, r.reservation_date, r.reservation_time, r.duration_minutes, r.customer_name,
               r.customer_phone, r.party_size, r.source, r.notes, r.status, r.table_ids, r.reason, r.version,
               r.created_at, r.updated_at
          FROM bar_local.reservations r
         WHERE r.business_id = c.business_id AND r.outlet_id = v_outlet
           AND r.reservation_date >= COALESCE(NULLIF(v_filters->>'from', '')::date, bar_local.current_business_date())
           AND r.reservation_date <= COALESCE(NULLIF(v_filters->>'to', '')::date, bar_local.current_business_date())
           AND (v_filters->>'status' IS NULL OR r.status = v_filters->>'status')
           AND (v_filters->>'cursor' IS NULL OR r.id::text > v_filters->>'cursor')
         ORDER BY r.id LIMIT v_limit + 1
      ) x;
    IF jsonb_array_length(v_data) > v_limit THEN
      v_data := v_data - v_limit;
      v_has_more := true;
      v_next := v_data->-1->>'id';
    END IF;

  ELSIF p_query = 'pos.waitlist' THEN
    SELECT COALESCE(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.id), '[]'::jsonb) INTO v_data
      FROM (
        SELECT w.id, w.customer_name, w.customer_phone, w.party_size, w.quoted_wait_minutes, w.notes,
               w.waitlist_type, w.requested_reservation_date, w.requested_reservation_time,
               w.requested_duration_minutes, w.status, w.table_ids, w.removal_reason, w.version,
               w.created_at, w.updated_at
          FROM bar_local.waitlist_entries w
         WHERE w.business_id = c.business_id AND w.outlet_id = v_outlet
           AND (COALESCE((v_filters->>'include_seated')::boolean, false) OR w.status = 'waiting')
           AND (v_filters->>'cursor' IS NULL OR w.id::text > v_filters->>'cursor')
         ORDER BY w.id LIMIT v_limit + 1
      ) x;
    IF jsonb_array_length(v_data) > v_limit THEN
      v_data := v_data - v_limit;
      v_has_more := true;
      v_next := v_data->-1->>'id';
    END IF;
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
