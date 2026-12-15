-- Local Bar prep tickets are created only for products explicitly routed to
-- an enabled station. Routing is versioned per outlet and copied to the sale
-- line at commit time; no category or product-name inference creates work.

CREATE TABLE bar_local.product_prep_routes (
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  product_id uuid NOT NULL REFERENCES bar_local.products(id) ON DELETE CASCADE,
  station_id uuid NOT NULL REFERENCES bar_local.prep_stations(id) ON DELETE RESTRICT,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  operation_id uuid NOT NULL,
  updated_by uuid NOT NULL REFERENCES bar_local.staff(id),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (business_id, outlet_id, product_id)
);
ALTER TABLE bar_local.product_prep_routes OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.product_prep_routes FROM PUBLIC, bar_local_runtime;
CREATE INDEX product_prep_routes_station_idx
  ON bar_local.product_prep_routes (business_id, outlet_id, station_id, product_id);

ALTER TABLE bar_local.sale_lines
  ADD COLUMN prep_station_id uuid,
  ADD COLUMN prep_station_name text,
  ADD COLUMN prep_station_type text,
  ADD COLUMN prep_route_version integer,
  ADD COLUMN prep_station_version integer,
  ADD CONSTRAINT sale_lines_prep_route_snapshot_complete CHECK (
    (prep_station_id IS NULL AND prep_station_name IS NULL AND prep_station_type IS NULL
      AND prep_route_version IS NULL AND prep_station_version IS NULL)
    OR (prep_station_id IS NOT NULL AND prep_station_name IS NOT NULL AND prep_station_type IS NOT NULL
      AND prep_route_version IS NOT NULL AND prep_station_version IS NOT NULL)
  );

CREATE TABLE bar_local.prep_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  sale_id uuid NOT NULL REFERENCES bar_local.sales(id),
  station_id uuid NOT NULL,
  station_name_snapshot text NOT NULL,
  station_type_snapshot text NOT NULL CHECK (station_type_snapshot IN ('kitchen','bar','prep','other')),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','preparing','ready','served','cancelled')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  sale_operation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at timestamptz,
  ready_at timestamptz,
  served_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (business_id, outlet_id, sale_id, station_id)
);
ALTER TABLE bar_local.prep_tickets OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.prep_tickets FROM PUBLIC, bar_local_runtime;
CREATE INDEX prep_tickets_board_idx
  ON bar_local.prep_tickets (business_id, outlet_id, created_at, id);

CREATE TABLE bar_local.prep_ticket_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES bar_local.prep_tickets(id) ON DELETE RESTRICT,
  sale_line_id uuid NOT NULL UNIQUE REFERENCES bar_local.sale_lines(id) ON DELETE RESTRICT,
  name_snapshot text NOT NULL,
  quantity_snapshot numeric(18,6) NOT NULL CHECK (quantity_snapshot > 0),
  modifier_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(modifier_snapshot) = 'array'),
  notes_snapshot text,
  prep_route_version integer NOT NULL CHECK (prep_route_version > 0),
  prep_station_version integer NOT NULL CHECK (prep_station_version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE bar_local.prep_ticket_items OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.prep_ticket_items FROM PUBLIC, bar_local_runtime;
CREATE INDEX prep_ticket_items_ticket_idx ON bar_local.prep_ticket_items (ticket_id, id);

CREATE OR REPLACE FUNCTION bar_local.capture_sale_line_prep_route()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_sale record;
  v_original record;
  v_route record;
BEGIN
  -- Returns and compensating lines retain the original line's immutable route
  -- facts, but can never create a second prep ticket.
  IF NEW.original_sale_line_id IS NOT NULL THEN
    SELECT prep_station_id, prep_station_name, prep_station_type, prep_route_version, prep_station_version
      INTO v_original FROM bar_local.sale_lines WHERE id = NEW.original_sale_line_id;
    IF FOUND THEN
      NEW.prep_station_id := v_original.prep_station_id;
      NEW.prep_station_name := v_original.prep_station_name;
      NEW.prep_station_type := v_original.prep_station_type;
      NEW.prep_route_version := v_original.prep_route_version;
      NEW.prep_station_version := v_original.prep_station_version;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.quantity <= 0 THEN RETURN NEW; END IF;

  SELECT business_id, outlet_id, status INTO v_sale
    FROM bar_local.sales WHERE id = NEW.sale_id;
  IF NOT FOUND OR v_sale.status <> 'completed' THEN RETURN NEW; END IF;

  SELECT r.station_id, s.name, s.type, r.version AS route_version, s.version AS station_version
    INTO v_route
    FROM bar_local.product_prep_routes r
    JOIN bar_local.prep_stations s
      ON s.id = r.station_id AND s.business_id = r.business_id AND s.outlet_id = r.outlet_id
   WHERE r.business_id = v_sale.business_id AND r.outlet_id = v_sale.outlet_id
     AND r.product_id = NEW.product_id AND s.enabled
   FOR SHARE OF r, s;
  IF FOUND THEN
    NEW.prep_station_id := v_route.station_id;
    NEW.prep_station_name := v_route.name;
    NEW.prep_station_type := v_route.type;
    NEW.prep_route_version := v_route.route_version;
    NEW.prep_station_version := v_route.station_version;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.capture_sale_line_prep_route() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.capture_sale_line_prep_route() FROM PUBLIC, bar_local_runtime;

CREATE TRIGGER sale_lines_capture_prep_route
  BEFORE INSERT ON bar_local.sale_lines
  FOR EACH ROW EXECUTE FUNCTION bar_local.capture_sale_line_prep_route();

CREATE OR REPLACE FUNCTION bar_local.guard_sale_line_prep_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF ROW(NEW.prep_station_id, NEW.prep_station_name, NEW.prep_station_type,
         NEW.prep_route_version, NEW.prep_station_version)
     IS DISTINCT FROM
     ROW(OLD.prep_station_id, OLD.prep_station_name, OLD.prep_station_type,
         OLD.prep_route_version, OLD.prep_station_version) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Committed prep routing snapshots are immutable.';
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.guard_sale_line_prep_snapshot() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_sale_line_prep_snapshot() FROM PUBLIC, bar_local_runtime;
CREATE TRIGGER sale_lines_prep_snapshot_immutable
  BEFORE UPDATE OF prep_station_id, prep_station_name, prep_station_type, prep_route_version, prep_station_version
  ON bar_local.sale_lines FOR EACH ROW EXECUTE FUNCTION bar_local.guard_sale_line_prep_snapshot();

CREATE OR REPLACE FUNCTION bar_local.create_prep_ticket_from_sale_line()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_sale record;
  v_ticket_id uuid;
BEGIN
  IF NEW.original_sale_line_id IS NOT NULL OR NEW.quantity <= 0 OR NEW.prep_station_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT business_id, outlet_id, status, actor_staff_id, operation_id
    INTO v_sale FROM bar_local.sales WHERE id = NEW.sale_id;
  IF NOT FOUND OR v_sale.status <> 'completed' THEN RETURN NEW; END IF;

  INSERT INTO bar_local.prep_tickets
    (business_id, outlet_id, sale_id, station_id, station_name_snapshot, station_type_snapshot, created_by, sale_operation_id)
  VALUES
    (v_sale.business_id, v_sale.outlet_id, NEW.sale_id, NEW.prep_station_id,
     NEW.prep_station_name, NEW.prep_station_type, v_sale.actor_staff_id, v_sale.operation_id)
  ON CONFLICT (business_id, outlet_id, sale_id, station_id) DO NOTHING
  RETURNING id INTO v_ticket_id;
  IF v_ticket_id IS NULL THEN
    SELECT id INTO v_ticket_id FROM bar_local.prep_tickets
     WHERE business_id = v_sale.business_id AND outlet_id = v_sale.outlet_id
       AND sale_id = NEW.sale_id AND station_id = NEW.prep_station_id;
  END IF;

  INSERT INTO bar_local.prep_ticket_items
    (ticket_id, sale_line_id, name_snapshot, quantity_snapshot, modifier_snapshot, notes_snapshot,
     prep_route_version, prep_station_version)
  VALUES
    (v_ticket_id, NEW.id, NEW.name_snapshot, NEW.quantity, COALESCE(NEW.modifier_snapshot, '[]'::jsonb),
     NEW.notes, NEW.prep_route_version, NEW.prep_station_version);
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.create_prep_ticket_from_sale_line() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.create_prep_ticket_from_sale_line() FROM PUBLIC, bar_local_runtime;
CREATE TRIGGER sale_lines_create_prep_ticket
  AFTER INSERT ON bar_local.sale_lines
  FOR EACH ROW EXECUTE FUNCTION bar_local.create_prep_ticket_from_sale_line();

-- A routed station cannot be disabled while a current product still points to
-- it. Reassign the products first so the next sale cannot silently miss work.
CREATE OR REPLACE FUNCTION bar_local.guard_routed_prep_station_disable()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF OLD.enabled AND NOT NEW.enabled AND EXISTS (
    SELECT 1 FROM bar_local.product_prep_routes r
     WHERE r.business_id = OLD.business_id AND r.outlet_id = OLD.outlet_id AND r.station_id = OLD.id
  ) THEN
    PERFORM bar_local.raise_business('PREP_STATION_IN_USE', 'Reassign every product using this station before disabling it.');
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.guard_routed_prep_station_disable() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_routed_prep_station_disable() FROM PUBLIC, bar_local_runtime;
CREATE TRIGGER prep_stations_keep_routed_enabled
  BEFORE UPDATE OF enabled ON bar_local.prep_stations
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_routed_prep_station_disable();

-- Extend the existing product operation so product details and its local
-- outlet-specific prep route commit or refuse together under one exact key.
ALTER FUNCTION bar_local.cmd_catalogue_bar_product_save(text,uuid,jsonb,text,text)
  RENAME TO cmd_catalogue_bar_product_save_before_prep_routing;
REVOKE ALL ON FUNCTION bar_local.cmd_catalogue_bar_product_save_before_prep_routing(text,uuid,jsonb,text,text)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_catalogue_bar_product_save(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_payload jsonb := p_envelope->'payload';
  v_station_id uuid := NULLIF(v_payload->>'kitchen_station_id', '')::uuid;
  v_has_route_field boolean := COALESCE(v_payload ? 'kitchen_station_id', false);
  v_has_route_version boolean := COALESCE(v_payload ? 'prep_route_version', false);
  v_expected_route_version integer := NULLIF(v_payload->>'prep_route_version', '')::integer;
  v_menu_id uuid;
  v_result jsonb;
  v_route bar_local.product_prep_routes%ROWTYPE;
  v_route_found boolean := false;
  v_station_found boolean := false;
  v_before jsonb;
  v_after jsonb;
  v_error jsonb;
  v_code text;
  v_message text;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash, p_device_id, (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint, (p_envelope->>'business_id')::uuid, (p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.menu_manage');
  BEGIN
    v_result := bar_local.cmd_catalogue_bar_product_save_before_prep_routing(
      p_token_hash, p_device_id, p_envelope, p_payload_hash, p_approval_hash);
    IF v_result->>'outcome' <> 'committed_local' OR COALESCE((v_result->>'replayed')::boolean, false) THEN
      RETURN v_result;
    END IF;
    v_menu_id := COALESCE(NULLIF(v_result->'result'->>'menu_item_id', '')::uuid,
      NULLIF(v_payload->>'menu_item_id', '')::uuid);
    IF v_menu_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM bar_local.products p WHERE p.id = v_menu_id AND p.business_id = v_ctx.business_id AND p.sellable
    ) THEN
      PERFORM bar_local.raise_business('PRODUCT_VERSION_CONFLICT', 'The saved product identity could not be verified. Refresh Menu before continuing.');
    END IF;
    -- Older product editors do not know about prep routing. Omission preserves
    -- the saved route; an explicit null from the current editor removes it.
    IF NOT v_has_route_field THEN RETURN v_result; END IF;
    IF v_station_id IS NOT NULL THEN
      PERFORM 1 FROM bar_local.prep_stations s
       WHERE s.id = v_station_id AND s.business_id = v_ctx.business_id
         AND s.outlet_id = v_ctx.outlet_id AND s.enabled
       FOR UPDATE;
      v_station_found := FOUND;
      IF NOT v_station_found THEN
        PERFORM bar_local.raise_business('PREP_STATION_UNAVAILABLE', 'Choose an active preparation station in this outlet. Refresh stations before saving.');
      END IF;
    END IF;
    SELECT * INTO v_route FROM bar_local.product_prep_routes
     WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id AND product_id = v_menu_id FOR UPDATE;
    v_route_found := FOUND;
    IF NOT v_has_route_version
       OR (v_route_found AND (v_expected_route_version IS NULL OR v_route.version <> v_expected_route_version))
       OR (NOT v_route_found AND v_expected_route_version IS NOT NULL) THEN
      PERFORM bar_local.raise_business('PREP_ROUTE_VERSION_CONFLICT', 'The product preparation route changed on another till. Refresh Products before saving it again.');
    END IF;
    IF v_station_id IS NULL THEN
      IF v_route_found THEN
        v_before := to_jsonb(v_route);
        DELETE FROM bar_local.product_prep_routes
         WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id AND product_id = v_menu_id;
        PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
          'catalogue.prep_route.removed', (p_envelope->>'operation_id')::uuid, v_before,
          jsonb_build_object('product_id', v_menu_id, 'kitchen_station_id', NULL));
      END IF;
    ELSE
      IF v_route_found AND v_route.station_id = v_station_id THEN
        RETURN v_result;
      ELSIF v_route_found THEN
        v_before := to_jsonb(v_route);
        UPDATE bar_local.product_prep_routes
           SET station_id = v_station_id, version = version + 1,
               operation_id = (p_envelope->>'operation_id')::uuid,
               updated_by = v_ctx.staff_id, updated_at = clock_timestamp()
         WHERE business_id = v_ctx.business_id AND outlet_id = v_ctx.outlet_id AND product_id = v_menu_id
         RETURNING to_jsonb(product_prep_routes.*) INTO v_after;
      ELSE
        INSERT INTO bar_local.product_prep_routes
          (business_id, outlet_id, product_id, station_id, operation_id, updated_by)
        VALUES (v_ctx.business_id, v_ctx.outlet_id, v_menu_id, v_station_id,
          (p_envelope->>'operation_id')::uuid, v_ctx.staff_id)
        RETURNING to_jsonb(product_prep_routes.*) INTO v_after;
        v_before := NULL;
      END IF;
      PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
        'catalogue.prep_route.saved', (p_envelope->>'operation_id')::uuid, v_before, v_after);
    END IF;
    RETURN v_result;
  EXCEPTION
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code = PG_EXCEPTION_DETAIL, v_message = MESSAGE_TEXT;
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid, v_code, v_message);
      RETURN jsonb_build_object('ok', false, 'outcome', 'refused', 'error', v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_catalogue_bar_product_save(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_catalogue_bar_product_save(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_catalogue_bar_product_save(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_catalogue_bar_product_save') ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION bar_local.cmd_ticket_status(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_ticket_id uuid := NULLIF(v_payload->>'ticket_id', '')::uuid;
  v_expected integer := NULLIF(v_payload->>'expected_version', '')::integer;
  v_target text := v_payload->>'status';
  v_ticket record;
  v_sale_status text;
  v_business_date date;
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
    IF v_ticket_id IS NULL OR v_expected IS NULL OR v_expected < 1 OR v_target IS NULL
       OR v_target NOT IN ('new','preparing','ready','served','cancelled') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Refresh the prep ticket and choose a valid status.');
    END IF;
    SELECT t.*, s.status AS sale_status, s.business_date
      INTO v_ticket
      FROM bar_local.prep_tickets t
      JOIN bar_local.sales s ON s.id = t.sale_id AND s.business_id = t.business_id AND s.outlet_id = t.outlet_id
     WHERE t.id = v_ticket_id AND t.business_id = v_ctx.business_id AND t.outlet_id = v_ctx.outlet_id
     FOR UPDATE OF t, s;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('PREP_TICKET_NOT_FOUND', 'This prep ticket is not available in the signed-in outlet. Refresh the board.');
    END IF;
    IF v_ticket.version <> v_expected THEN
      PERFORM bar_local.raise_business('PREP_TICKET_VERSION_CONFLICT', 'This ticket changed on another till. Refresh it before advancing its status.');
    END IF;
    v_sale_status := v_ticket.sale_status;
    v_business_date := v_ticket.business_date;
    IF v_target = 'cancelled' THEN
      IF v_ticket.status NOT IN ('new','preparing') OR v_sale_status NOT IN ('voided','returned') THEN
        PERFORM bar_local.raise_business('PREP_TICKET_CANCEL_NOT_ALLOWED', 'Only an unserved ticket for a voided or fully returned sale can be cancelled.');
      END IF;
    ELSIF v_sale_status <> 'completed' THEN
      PERFORM bar_local.raise_business('PREP_TICKET_SALE_NOT_COMPLETED', 'This sale is no longer active. Refresh the board and resolve the cancelled preparation ticket.');
    ELSIF NOT ((v_ticket.status = 'new' AND v_target = 'preparing')
      OR (v_ticket.status = 'preparing' AND v_target = 'ready')
      OR (v_ticket.status = 'ready' AND v_target = 'served')) THEN
      PERFORM bar_local.raise_business('PREP_TICKET_TRANSITION_INVALID', 'Prep tickets must move from New to Preparing, Preparing to Ready, then Ready to Served. Refresh the ticket.');
    END IF;
    v_before := jsonb_build_object('ticket_id', v_ticket.id, 'status', v_ticket.status, 'version', v_ticket.version,
      'station_id', v_ticket.station_id, 'sale_id', v_ticket.sale_id);
    UPDATE bar_local.prep_tickets
       SET status = v_target, version = version + 1,
           started_at = CASE WHEN v_target = 'preparing' THEN COALESCE(started_at, clock_timestamp()) ELSE started_at END,
           ready_at = CASE WHEN v_target = 'ready' THEN clock_timestamp() ELSE ready_at END,
           served_at = CASE WHEN v_target = 'served' THEN clock_timestamp() ELSE served_at END,
           updated_at = clock_timestamp()
     WHERE id = v_ticket.id
     RETURNING * INTO v_ticket;
    v_after := jsonb_build_object('ticket_id', v_ticket.id, 'sale_id', v_ticket.sale_id,
      'station_id', v_ticket.station_id, 'status', v_ticket.status, 'version', v_ticket.version,
      'started_at', v_ticket.started_at, 'ready_at', v_ticket.ready_at, 'served_at', v_ticket.served_at);
    PERFORM bar_local.audit_row(v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id,
      'prep.ticket.status', (p_envelope->>'operation_id')::uuid, v_before, v_after);
    v_after := bar_local.finish_committed((p_envelope->>'operation_id')::uuid, v_seq.commit_sequence,
      v_after, v_after, NULL, v_business_date);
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
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_ticket_status') ON CONFLICT DO NOTHING;

-- Read-only page that enriches the original menu read with exact station
-- routing and serves scoped prep tickets. Every other query delegates to the
-- previous authoritative query chain unchanged.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_prep_tickets;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_prep_tickets(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_result jsonb;
  v_data jsonb := '[]'::jsonb;
  v_outlet uuid;
  v_limit integer;
  v_watermark bigint;
  v_scope jsonb;
  v_as_of text;
  v_has_more boolean := false;
  v_next text;
  v_from date;
  v_to date;
  v_station text := NULLIF(v_filters->>'station', '');
  v_status text := NULLIF(v_filters->>'status', '');
  v_cursor text := NULLIF(v_filters->>'cursor', '');
  v_cursor_epoch bigint;
  v_cursor_ticket uuid;
BEGIN
  IF p_query = 'menu.availability' THEN
    c := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
    PERFORM bar_local.assert_capability(c.capabilities, 'pos.view');
    v_outlet := bar_local.query_outlet(c, v_filters);
    v_result := bar_local.query_dispatch_before_prep_tickets(
      p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
    IF v_result->>'complete' IS DISTINCT FROM 'true' OR jsonb_typeof(v_result->'data') IS DISTINCT FROM 'array' THEN
      RETURN v_result;
    END IF;
    SELECT COALESCE(jsonb_agg(e.value || jsonb_build_object(
        'kitchen_station_id', r.station_id,
        'kitchen_station_name', s.name,
        'kitchen_station_enabled', COALESCE(s.enabled, false),
        'prep_route_version', r.version
      ) ORDER BY e.ordinality), '[]'::jsonb)
      INTO v_data
      FROM jsonb_array_elements(v_result->'data') WITH ORDINALITY AS e(value, ordinality)
      LEFT JOIN bar_local.product_prep_routes r
        ON r.business_id = c.business_id AND r.outlet_id = v_outlet
       AND r.product_id = NULLIF(e.value->>'product_id', '')::uuid
      LEFT JOIN bar_local.prep_stations s
        ON s.id = r.station_id AND s.business_id = r.business_id AND s.outlet_id = r.outlet_id;
    RETURN v_result || jsonb_build_object('data', v_data);
  END IF;

  IF p_query IS DISTINCT FROM 'pos.tickets' THEN
    RETURN bar_local.query_dispatch_before_prep_tickets(
      p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
  END IF;

  c := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities, 'pos.view');
  v_outlet := bar_local.query_outlet(c, v_filters);
  v_limit := bar_local.query_limit(v_filters, 50, 200);
  IF NULLIF(v_filters->>'from', '') IS NOT NULL THEN
    IF v_filters->>'from' !~ '^\d{4}-\d{2}-\d{2}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The prep-board start date is invalid.');
    END IF;
    v_from := (v_filters->>'from')::date;
  END IF;
  IF NULLIF(v_filters->>'to', '') IS NOT NULL THEN
    IF v_filters->>'to' !~ '^\d{4}-\d{2}-\d{2}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The prep-board end date is invalid.');
    END IF;
    v_to := (v_filters->>'to')::date;
  END IF;
  IF v_from IS NOT NULL AND v_to IS NOT NULL AND v_to < v_from THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The prep-board end date must not be before its start date.');
  END IF;
  IF v_status IS NOT NULL AND v_status NOT IN ('all','new','pending','preparing','ready','served','cancelled') THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Choose a valid prep-ticket status filter.');
  END IF;
  IF v_cursor IS NOT NULL THEN
    IF v_cursor !~ '^[0-9]{1,20}:[0-9a-fA-F-]{36}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The prep-board page cursor is invalid. Refresh the board.');
    END IF;
    v_cursor_epoch := split_part(v_cursor, ':', 1)::bigint;
    v_cursor_ticket := split_part(v_cursor, ':', 2)::uuid;
  END IF;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope := jsonb_build_object('business_id', c.business_id, 'outlet_id', v_outlet,
    'actor_staff_id', c.staff_id, 'role', c.role, 'device_id', c.device_id);

  SELECT COALESCE(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.created_at, x.id), '[]'::jsonb) INTO v_data
    FROM (
      SELECT t.id, t.sale_id, s.receipt_number AS order_number,
        s.receipt_series || '-' || s.receipt_number::text AS receipt_number,
        tb.table_label AS table_name,
        CASE WHEN s.tab_id IS NULL THEN 'counter' ELSE 'tab' END AS service_mode,
        t.station_name_snapshot AS station, t.station_id, t.status, t.version,
        t.created_at, t.started_at, t.ready_at, t.served_at,
        s.note AS notes, st.display_name AS waiter_name,
        s.status AS sale_status,
        (s.status IN ('voided','returned')) AS sale_voided,
        s.business_date,
        GREATEST(floor(extract(epoch FROM t.created_at) * 1000000)::bigint, 0)::text || ':' || t.id::text AS cursor_key,
        COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'item_name', i.name_snapshot, 'quantity', i.quantity_snapshot,
          'modifiers', CASE WHEN jsonb_typeof(i.modifier_snapshot) = 'array' THEN COALESCE((
            SELECT string_agg(COALESCE(m.value->>'name', m.value->>'label', m.value->>'option_name', ''), ', ' ORDER BY m.ordinality)
              FROM jsonb_array_elements(i.modifier_snapshot) WITH ORDINALITY AS m(value, ordinality)
             WHERE COALESCE(m.value->>'name', m.value->>'label', m.value->>'option_name', '') <> ''
          ), '') ELSE '' END,
          'item_notes', i.notes_snapshot
        ) ORDER BY sl.line_number, i.id)
           FROM bar_local.prep_ticket_items i
           JOIN bar_local.sale_lines sl ON sl.id = i.sale_line_id
          WHERE i.ticket_id = t.id), '[]'::jsonb) AS items
      FROM bar_local.prep_tickets t
      JOIN bar_local.sales s ON s.id = t.sale_id AND s.business_id = t.business_id AND s.outlet_id = t.outlet_id
      JOIN bar_local.staff st ON st.id = t.created_by
      LEFT JOIN bar_local.tabs tb ON tb.id = s.tab_id AND tb.business_id = s.business_id AND tb.outlet_id = s.outlet_id
      WHERE t.business_id = c.business_id AND t.outlet_id = v_outlet
        AND (v_from IS NULL OR s.business_date >= v_from)
        AND (v_to IS NULL OR s.business_date <= v_to)
        AND (v_status IS NULL OR v_status = 'all' OR (v_status = 'pending' AND t.status = 'new') OR t.status = v_status)
        AND (v_station IS NULL OR v_station = 'all' OR t.station_id::text = v_station
          OR lower(t.station_type_snapshot) = lower(v_station) OR lower(t.station_name_snapshot) = lower(v_station))
        AND (v_cursor_epoch IS NULL OR (t.created_at, t.id) >
          (to_timestamp(v_cursor_epoch::numeric / 1000000), v_cursor_ticket))
      ORDER BY t.created_at, t.id LIMIT v_limit + 1
    ) x;
  IF jsonb_array_length(v_data) > v_limit THEN
    v_next := v_data->(v_limit - 1)->>'cursor_key';
    v_data := v_data - v_limit;
    v_has_more := true;
  END IF;
  SELECT COALESCE(jsonb_agg(value - 'cursor_key' ORDER BY ordinality), '[]'::jsonb)
    INTO v_data FROM jsonb_array_elements(v_data) WITH ORDINALITY AS rows(value, ordinality);
  RETURN jsonb_build_object('data', v_data,
    'pagination', jsonb_build_object('next_cursor', v_next, 'has_more', v_has_more),
    'snapshot_watermark', COALESCE(v_watermark, 0), 'scope', v_scope, 'as_of', v_as_of,
    'complete', true, 'unavailable', '[]'::jsonb);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;

