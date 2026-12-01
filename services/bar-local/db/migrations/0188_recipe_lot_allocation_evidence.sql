-- Persist the exact ordinary-sale recipe component -> movement -> lot-event
-- chain on the sale line in the same transaction as depletion. Historical
-- lines without that source link remain valid at product level, but cannot be
-- assigned to a lot after the fact.
BEGIN;

CREATE TABLE bar_local.sale_recipe_lot_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  sale_id uuid NOT NULL REFERENCES bar_local.sales(id),
  sale_line_id uuid NOT NULL REFERENCES bar_local.sale_lines(id),
  sale_operation_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  recipe_component_id uuid NOT NULL,
  recipe_component_line_number integer NOT NULL CHECK (recipe_component_line_number > 0),
  ingredient_product_id uuid NOT NULL REFERENCES bar_local.products(id),
  stock_movement_id uuid NOT NULL REFERENCES bar_local.stock_movements(id),
  stock_lot_event_id uuid NOT NULL REFERENCES bar_local.stock_lot_events(id),
  lot_id uuid NOT NULL REFERENCES bar_local.stock_lots(id),
  movement_business_date date NOT NULL,
  component_expected_quantity numeric(18,6) NOT NULL CHECK (component_expected_quantity > 0),
  component_frozen_unit_cost numeric(14,4) NOT NULL CHECK (component_frozen_unit_cost >= 0),
  component_frozen_cost numeric(18,6) NOT NULL CHECK (component_frozen_cost >= 0),
  allocated_quantity numeric(18,6) NOT NULL CHECK (allocated_quantity > 0),
  allocated_frozen_cost numeric(18,6) NOT NULL CHECK (allocated_frozen_cost >= 0),
  lot_code_snapshot text,
  expires_on_snapshot date,
  allocation_version smallint NOT NULL DEFAULT 1 CHECK (allocation_version = 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (stock_lot_event_id),
  UNIQUE (sale_line_id, recipe_component_id, stock_lot_event_id)
);
CREATE INDEX sale_recipe_lot_allocations_scope_idx
  ON bar_local.sale_recipe_lot_allocations(business_id,outlet_id,ingredient_product_id,sale_line_id);
CREATE INDEX sale_recipe_lot_allocations_operation_idx
  ON bar_local.sale_recipe_lot_allocations(operation_id,stock_movement_id);
ALTER TABLE bar_local.sale_recipe_lot_allocations OWNER TO bar_local_migrator;
REVOKE ALL ON TABLE bar_local.sale_recipe_lot_allocations FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.reject_sale_recipe_lot_allocation_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Recipe-to-lot sale evidence is immutable.';
END;
$$;
ALTER FUNCTION bar_local.reject_sale_recipe_lot_allocation_mutation() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.reject_sale_recipe_lot_allocation_mutation() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER sale_recipe_lot_allocations_immutable
  BEFORE UPDATE OR DELETE ON bar_local.sale_recipe_lot_allocations
  FOR EACH ROW EXECUTE FUNCTION bar_local.reject_sale_recipe_lot_allocation_mutation();

-- Attach the generated sale-line ID and validate every source row while the
-- sale transaction is still open. Tab additions keep their original movement
-- operation IDs in the snapshot until settlement creates the sale line.
CREATE FUNCTION bar_local.attach_sale_recipe_lot_identity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_scope record;
  v_component jsonb;
  v_evidence jsonb;
  v_allocation jsonb;
  v_snapshot jsonb:='[]'::jsonb;
  v_movement bar_local.stock_movements%ROWTYPE;
  v_event record;
  v_component_id uuid;
  v_movement_id uuid;
  v_operation_id uuid;
  v_quantity numeric(18,6);
  v_unit_cost numeric(14,4);
  v_total numeric(18,6):=0;
  v_count integer:=0;
BEGIN
  IF NEW.recipe_snapshot IS NULL THEN
    NEW.recipe_snapshot:='[]'::jsonb;
  END IF;
  IF jsonb_typeof(NEW.recipe_snapshot) IS DISTINCT FROM 'array' THEN
    RETURN NEW;
  END IF;
  SELECT s.business_id,s.outlet_id,s.operation_id,s.tab_id,s.business_date,s.original_sale_id
    INTO v_scope FROM bar_local.sales s WHERE s.id=NEW.sale_id;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('SALE_NOT_FOUND','The sale line cannot be linked to a saved local sale.');
  END IF;

  FOR v_component IN SELECT value FROM jsonb_array_elements(NEW.recipe_snapshot) AS item(value)
  LOOP
    v_evidence:=v_component->'allocation_evidence';
    IF COALESCE((v_component->>'allocation_required')::boolean,false) AND v_evidence IS NULL THEN
      PERFORM bar_local.raise_business('RECIPE_LOT_EVIDENCE_MISSING',
        'A stock-tracked recipe line is missing its exact lot allocation. No sale line was saved; refresh and retry.');
    END IF;
    IF v_evidence IS NULL OR v_scope.original_sale_id IS NOT NULL THEN
      v_snapshot:=v_snapshot||jsonb_build_array(v_component);
      CONTINUE;
    END IF;
    IF jsonb_typeof(v_evidence) IS DISTINCT FROM 'object'
       OR COALESCE(v_evidence->>'version','')<>'1'
       OR COALESCE(v_evidence->>'operation_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR COALESCE(v_evidence->>'stock_movement_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR COALESCE(v_component->>'recipe_component_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR COALESCE(v_component->>'ingredient_product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR COALESCE(v_component->>'quantity_total','') !~ '^[0-9]+([.][0-9]+)?$'
       OR COALESCE(v_component->>'unit_cost','') !~ '^[0-9]+([.][0-9]+)?$'
       OR COALESCE(v_component->>'line_cost','') !~ '^[0-9]+([.][0-9]+)?$'
       OR jsonb_typeof(v_evidence->'lot_allocations') IS DISTINCT FROM 'array'
       OR jsonb_array_length(v_evidence->'lot_allocations')=0 THEN
      PERFORM bar_local.raise_business('RECIPE_LOT_EVIDENCE_INVALID',
        'The sale recipe lot evidence is malformed. No sale line was saved; refresh and retry.');
    END IF;
    IF v_evidence ? 'sale_line_id' AND v_evidence->>'sale_line_id' IS DISTINCT FROM NEW.id::text THEN
      PERFORM bar_local.raise_business('RECIPE_LOT_EVIDENCE_MISMATCH',
        'The recipe allocation belongs to a different sale line. No sale line was saved.');
    END IF;
    v_component_id:=(v_component->>'recipe_component_id')::uuid;
    v_movement_id:=(v_evidence->>'stock_movement_id')::uuid;
    v_operation_id:=(v_evidence->>'operation_id')::uuid;
    v_quantity:=(v_component->>'quantity_total')::numeric;
    v_unit_cost:=(v_component->>'unit_cost')::numeric;

    SELECT * INTO v_movement FROM bar_local.stock_movements m
     WHERE m.id=v_movement_id AND m.business_id=v_scope.business_id AND m.outlet_id=v_scope.outlet_id;
    IF NOT FOUND OR v_movement.operation_id IS DISTINCT FROM v_operation_id
       OR v_movement.reason IS DISTINCT FROM 'sale.recipe.depletion'
       OR v_movement.product_id IS DISTINCT FROM (v_component->>'ingredient_product_id')::uuid
       OR v_movement.reference IS DISTINCT FROM NEW.product_id::text
       OR v_movement.delta IS DISTINCT FROM -v_quantity
       OR v_movement.unit_cost IS DISTINCT FROM v_unit_cost
       OR (v_evidence->>'allocated_quantity')::numeric IS DISTINCT FROM v_quantity
       OR (v_evidence->>'frozen_unit_cost')::numeric IS DISTINCT FROM v_unit_cost THEN
      PERFORM bar_local.raise_business('RECIPE_LOT_EVIDENCE_MISMATCH',
        'The recipe movement does not match its saved sale line and frozen recipe quantity/cost. No sale line was saved.');
    END IF;

    v_total:=0; v_count:=0;
    FOR v_allocation IN SELECT value FROM jsonb_array_elements(v_evidence->'lot_allocations') AS item(value)
    LOOP
      IF COALESCE(v_allocation->>'stock_lot_event_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         OR COALESCE(v_allocation->>'lot_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         OR COALESCE(v_allocation->>'allocated_quantity','') !~ '^[0-9]+([.][0-9]+)?$'
         OR COALESCE(v_allocation->>'frozen_unit_cost','') !~ '^[0-9]+([.][0-9]+)?$'
         OR COALESCE(v_allocation->>'allocated_frozen_cost','') !~ '^[0-9]+([.][0-9]+)?$' THEN
        PERFORM bar_local.raise_business('RECIPE_LOT_EVIDENCE_INVALID',
          'A saved recipe lot event is malformed. No sale line was saved; refresh and retry.');
      END IF;
      SELECT e.*,l.lot_code AS current_lot_code,l.expires_on AS current_expires_on
        INTO v_event
        FROM bar_local.stock_lot_events e
        JOIN bar_local.stock_lots l ON l.id=e.lot_id AND l.business_id=e.business_id
          AND l.outlet_id=e.outlet_id AND l.product_id=e.product_id
       WHERE e.id=(v_allocation->>'stock_lot_event_id')::uuid
         AND e.stock_movement_id=v_movement_id AND e.business_id=v_scope.business_id
         AND e.outlet_id=v_scope.outlet_id AND e.product_id=v_movement.product_id;
      IF NOT FOUND OR v_event.event_kind IS DISTINCT FROM 'allocate'
         OR v_event.lot_id IS DISTINCT FROM (v_allocation->>'lot_id')::uuid
         OR v_event.delta_quantity IS DISTINCT FROM -(v_allocation->>'allocated_quantity')::numeric
         OR v_event.current_lot_code IS DISTINCT FROM v_allocation->>'lot_code_snapshot'
         OR v_event.current_expires_on IS DISTINCT FROM (v_allocation->>'expires_on_snapshot')::date
         OR (v_allocation->>'frozen_unit_cost')::numeric IS DISTINCT FROM v_movement.unit_cost
         OR (v_allocation->>'allocated_frozen_cost')::numeric IS DISTINCT FROM
              round((-v_event.delta_quantity)*v_movement.unit_cost,6) THEN
        PERFORM bar_local.raise_business('RECIPE_LOT_EVIDENCE_MISMATCH',
          'A recipe allocation does not match its exact lot event and frozen cost. No sale line was saved.');
      END IF;
      v_total:=v_total-v_event.delta_quantity;
      v_count:=v_count+1;
    END LOOP;
    IF v_total IS DISTINCT FROM v_quantity
       OR v_count<>jsonb_array_length(v_evidence->'lot_allocations') THEN
      PERFORM bar_local.raise_business('RECIPE_LOT_EVIDENCE_INCOMPLETE',
        'The recipe movement is not fully allocated to verified lots. No sale line was saved; manager review is required.');
    END IF;
    v_evidence:=v_evidence||jsonb_build_object('sale_line_id',NEW.id::text);
    v_snapshot:=v_snapshot||jsonb_build_array(v_component||jsonb_build_object('allocation_evidence',v_evidence));
  END LOOP;
  NEW.recipe_snapshot:=v_snapshot;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.attach_sale_recipe_lot_identity() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.attach_sale_recipe_lot_identity() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER sale_lines_recipe_lot_identity
  BEFORE INSERT ON bar_local.sale_lines
  FOR EACH ROW EXECUTE FUNCTION bar_local.attach_sale_recipe_lot_identity();

CREATE FUNCTION bar_local.persist_sale_recipe_lot_allocations()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_scope record;
  v_component jsonb;
  v_evidence jsonb;
  v_allocation jsonb;
  v_inserted integer;
  v_expected integer;
BEGIN
  SELECT s.business_id,s.outlet_id,s.operation_id,s.original_sale_id INTO v_scope
    FROM bar_local.sales s WHERE s.id=NEW.sale_id;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('SALE_NOT_FOUND','The sale line cannot be linked to a saved local sale.');
  END IF;
  IF v_scope.original_sale_id IS NOT NULL OR jsonb_typeof(NEW.recipe_snapshot) IS DISTINCT FROM 'array' THEN
    RETURN NEW;
  END IF;
  FOR v_component IN SELECT value FROM jsonb_array_elements(NEW.recipe_snapshot) AS item(value)
  LOOP
    v_evidence:=v_component->'allocation_evidence';
    IF v_evidence IS NULL THEN CONTINUE; END IF;
    IF v_evidence->>'sale_line_id' IS DISTINCT FROM NEW.id::text THEN
      PERFORM bar_local.raise_business('RECIPE_LOT_EVIDENCE_MISMATCH',
        'The recipe allocation lost its sale-line identity. The sale was rolled back.');
    END IF;
    v_inserted:=0;
    v_expected:=jsonb_array_length(v_evidence->'lot_allocations');
    FOR v_allocation IN SELECT value FROM jsonb_array_elements(v_evidence->'lot_allocations') AS item(value)
    LOOP
      INSERT INTO bar_local.sale_recipe_lot_allocations
        (business_id,outlet_id,sale_id,sale_line_id,sale_operation_id,operation_id,
         recipe_component_id,recipe_component_line_number,ingredient_product_id,
         stock_movement_id,stock_lot_event_id,lot_id,movement_business_date,
         component_expected_quantity,component_frozen_unit_cost,component_frozen_cost,
         allocated_quantity,allocated_frozen_cost,lot_code_snapshot,expires_on_snapshot)
      SELECT v_scope.business_id,v_scope.outlet_id,NEW.sale_id,NEW.id,v_scope.operation_id,
         (v_evidence->>'operation_id')::uuid,(v_component->>'recipe_component_id')::uuid,
         (v_component->>'recipe_component_line_number')::integer,
         (v_component->>'ingredient_product_id')::uuid,m.id,e.id,e.lot_id,m.business_date,
         (v_component->>'quantity_total')::numeric,m.unit_cost,
         (v_component->>'line_cost')::numeric,(-e.delta_quantity)::numeric,
         round((-e.delta_quantity)*m.unit_cost,6),NULLIF(v_allocation->>'lot_code_snapshot',''),
         NULLIF(v_allocation->>'expires_on_snapshot','')::date
        FROM bar_local.stock_movements m
        JOIN bar_local.stock_lot_events e ON e.stock_movement_id=m.id
          AND e.id=(v_allocation->>'stock_lot_event_id')::uuid
          AND e.lot_id=(v_allocation->>'lot_id')::uuid AND e.event_kind='allocate'
       WHERE m.id=(v_evidence->>'stock_movement_id')::uuid
         AND m.business_id=v_scope.business_id AND m.outlet_id=v_scope.outlet_id
         AND m.operation_id=(v_evidence->>'operation_id')::uuid
         AND m.product_id=(v_component->>'ingredient_product_id')::uuid
         AND m.reason='sale.recipe.depletion'
         AND m.reference=NEW.product_id::text
         AND m.delta=-(v_component->>'quantity_total')::numeric
         AND m.unit_cost=(v_component->>'unit_cost')::numeric;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('RECIPE_LOT_EVIDENCE_INCOMPLETE',
          'A verified recipe lot allocation could not be persisted. The sale was rolled back; manager review is required.');
      END IF;
      v_inserted:=v_inserted+1;
    END LOOP;
    IF v_inserted<>v_expected THEN
      PERFORM bar_local.raise_business('RECIPE_LOT_EVIDENCE_INCOMPLETE',
        'Not every recipe lot event was persisted. The sale was rolled back; manager review is required.');
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.persist_sale_recipe_lot_allocations() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.persist_sale_recipe_lot_allocations() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER sale_lines_persist_recipe_lot_allocations
  AFTER INSERT ON bar_local.sale_lines
  FOR EACH ROW EXECUTE FUNCTION bar_local.persist_sale_recipe_lot_allocations();

-- Do not allow later edits to rewrite the embedded source proof from which the
-- normalized immutable allocation rows were committed.
CREATE FUNCTION bar_local.protect_recipe_lot_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF OLD.recipe_snapshot IS DISTINCT FROM NEW.recipe_snapshot THEN
    PERFORM bar_local.raise_business('RECIPE_LOT_EVIDENCE_IMMUTABLE',
      'Saved recipe and lot-allocation evidence cannot be changed.');
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.protect_recipe_lot_snapshot() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.protect_recipe_lot_snapshot() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER sale_lines_recipe_lot_snapshot_immutable
  BEFORE UPDATE ON bar_local.sale_lines
  FOR EACH ROW EXECUTE FUNCTION bar_local.protect_recipe_lot_snapshot();
CREATE TRIGGER tab_lines_recipe_lot_snapshot_immutable
  BEFORE UPDATE ON bar_local.tab_lines
  FOR EACH ROW EXECUTE FUNCTION bar_local.protect_recipe_lot_snapshot();

-- The ordinary sale helper already runs inside the atomic sale/tab command.
-- Capture its exact movement and FEFO-generated lot events in the component
-- snapshot, which is carried into the exact sale_lines row.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  v_definition:=pg_get_functiondef(
    'bar_local.price_and_deplete_items(uuid,uuid,jsonb,uuid,date,boolean)'::regprocedure);

  v_old:=$old$  v_recipe_snapshot jsonb := '[]'::jsonb;
  v_required_qty numeric(18,6);
BEGIN$old$;
  v_new:=$new$  v_recipe_snapshot jsonb := '[]'::jsonb;
  v_required_qty numeric(18,6);
  v_movement_id uuid;
  v_allocation_evidence jsonb;
  v_allocation_total numeric(18,6);
  v_component_snapshot jsonb;
BEGIN$new$;
  IF length(v_definition)-length(replace(v_definition,v_old,''))<>length(v_old) THEN
    RAISE EXCEPTION 'Recipe helper declaration was missing or ambiguous; lot evidence was not installed';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$        SELECT rl.ingredient_product_id, rl.quantity, rl.unit_cost, rl.line_number,
               p.sku, p.name, p.track_stock, p.active, p.business_id$old$;
  v_new:=$new$        SELECT rl.id,rl.ingredient_product_id,rl.quantity,rl.unit_cost,rl.line_number,
               p.sku,p.name,p.track_stock,p.active,p.business_id$new$;
  IF length(v_definition)-length(replace(v_definition,v_old,''))<>length(v_old) THEN
    RAISE EXCEPTION 'Recipe component projection was missing or ambiguous; lot evidence was not installed';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$            INSERT INTO bar_local.stock_movements
              (business_id, outlet_id, product_id, delta, reason, operation_id, business_date, unit_cost, reference)
            VALUES
              (p_business_id, p_outlet_id, v_recipe_line.ingredient_product_id, -v_required_qty,
               'sale.recipe.depletion', p_operation_id, p_business_date, v_recipe_line.unit_cost,
               v_product.id::text);$old$;
  v_new:=$new$            INSERT INTO bar_local.stock_movements
              (business_id,outlet_id,product_id,delta,reason,operation_id,business_date,unit_cost,reference)
            VALUES
              (p_business_id,p_outlet_id,v_recipe_line.ingredient_product_id,-v_required_qty,
               'sale.recipe.depletion',p_operation_id,p_business_date,v_recipe_line.unit_cost,v_product.id::text)
            RETURNING id INTO v_movement_id;
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                     'stock_lot_event_id',e.id::text,'lot_id',e.lot_id::text,
                     'lot_code_snapshot',l.lot_code,'expires_on_snapshot',l.expires_on::text,
                     'allocated_quantity',(-e.delta_quantity)::text,
                     'frozen_unit_cost',m.unit_cost::text,
                     'allocated_frozen_cost',round((-e.delta_quantity)*m.unit_cost,6)::text
                   ) ORDER BY e.id),'[]'::jsonb),
                   COALESCE(sum(-e.delta_quantity),0)
              INTO v_allocation_evidence,v_allocation_total
              FROM bar_local.stock_movements m
              JOIN bar_local.stock_lot_events e ON e.stock_movement_id=m.id
                AND e.business_id=m.business_id AND e.outlet_id=m.outlet_id
                AND e.product_id=m.product_id AND e.event_kind='allocate'
              JOIN bar_local.stock_lots l ON l.id=e.lot_id AND l.business_id=e.business_id
                AND l.outlet_id=e.outlet_id AND l.product_id=e.product_id
             WHERE m.id=v_movement_id AND m.business_id=p_business_id
               AND m.outlet_id=p_outlet_id AND m.product_id=v_recipe_line.ingredient_product_id
               AND m.operation_id=p_operation_id AND m.reason='sale.recipe.depletion';
            IF v_allocation_total IS DISTINCT FROM v_required_qty
               OR jsonb_array_length(COALESCE(v_allocation_evidence,'[]'::jsonb))=0 THEN
              PERFORM bar_local.raise_business('RECIPE_LOT_EVIDENCE_INCOMPLETE',
                'The recipe depletion did not produce a complete FEFO lot allocation. No sale was committed.');
            END IF;$new$;
  IF length(v_definition)-length(replace(v_definition,v_old,''))<>length(v_old) THEN
    RAISE EXCEPTION 'Recipe movement insertion was missing or ambiguous; lot evidence was not installed';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$        v_recipe_snapshot := v_recipe_snapshot || jsonb_build_array(jsonb_build_object(
          'ingredient_product_id', v_recipe_line.ingredient_product_id,
          'sku', v_recipe_line.sku, 'name', v_recipe_line.name,
          'quantity_per_unit', v_recipe_line.quantity,
          'quantity_total', v_required_qty,
          'unit_cost', v_recipe_line.unit_cost,
          'line_cost', round(v_required_qty * v_recipe_line.unit_cost, 6)
        ));$old$;
  v_new:=$new$        v_component_snapshot:=jsonb_build_object(
          'recipe_component_id',v_recipe_line.id,
          'recipe_component_line_number',v_recipe_line.line_number,
          'ingredient_product_id',v_recipe_line.ingredient_product_id,
          'sku',v_recipe_line.sku,'name',v_recipe_line.name,
          'track_stock',v_recipe_line.track_stock,
          'allocation_required',v_recipe_line.track_stock,
          'quantity_per_unit',v_recipe_line.quantity,
          'quantity_total',v_required_qty,
          'unit_cost',v_recipe_line.unit_cost,
          'line_cost',round(v_required_qty*v_recipe_line.unit_cost,6));
        IF p_deplete AND v_recipe_line.track_stock THEN
          v_component_snapshot:=v_component_snapshot||jsonb_build_object('allocation_evidence',
            jsonb_build_object('version',1,'operation_id',p_operation_id::text,
              'stock_movement_id',v_movement_id::text,'allocated_quantity',v_allocation_total::text,
              'frozen_unit_cost',v_recipe_line.unit_cost::text,
              'component_frozen_cost',round(v_required_qty*v_recipe_line.unit_cost,6)::text,
              'lot_allocations',v_allocation_evidence));
        END IF;
        v_recipe_snapshot:=v_recipe_snapshot||jsonb_build_array(v_component_snapshot);$new$;
  IF length(v_definition)-length(replace(v_definition,v_old,''))<>length(v_old) THEN
    RAISE EXCEPTION 'Recipe snapshot construction was missing or ambiguous; lot evidence was not installed';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);
  EXECUTE v_definition;
END;
$migration$;

CREATE FUNCTION bar_local.recipe_snapshot_without_lot_allocation(p_snapshot jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,bar_local AS $$
  SELECT CASE WHEN jsonb_typeof(p_snapshot) IS DISTINCT FROM 'array' THEN p_snapshot
    ELSE COALESCE((SELECT jsonb_agg(item.value-'allocation_evidence' ORDER BY item.ordinality)
                     FROM jsonb_array_elements(p_snapshot) WITH ORDINALITY AS item(value,ordinality)),'[]'::jsonb)
  END
$$;
ALTER FUNCTION bar_local.recipe_snapshot_without_lot_allocation(jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.recipe_snapshot_without_lot_allocation(jsonb) FROM PUBLIC,bar_local_runtime;

-- A comp's approved quote is still the original price/recipe snapshot. Its
-- post-depletion evidence is deliberately excluded from quote comparison; the
-- existing immutable comp movement and lot links remain authoritative.
DO $migration$
DECLARE v_definition text; v_old text; v_new text;
BEGIN
  v_definition:=pg_get_functiondef('bar_local.cmd_sale_comp(text,uuid,jsonb,text,text)'::regprocedure);
  v_old:=$old$OR v_line->'recipe_snapshot' IS DISTINCT FROM v_quote_line->'recipe_snapshot' THEN$old$;
  v_new:=$new$OR bar_local.recipe_snapshot_without_lot_allocation(v_line->'recipe_snapshot')
          IS DISTINCT FROM v_quote_line->'recipe_snapshot' THEN$new$;
  IF length(v_definition)-length(replace(v_definition,v_old,''))<>length(v_old) THEN
    RAISE EXCEPTION 'Comp quote comparison was missing or ambiguous; exact quote preservation was not installed';
  END IF;
  EXECUTE replace(v_definition,v_old,v_new);
END;
$migration$;

CREATE FUNCTION bar_local.recipe_lot_attribution_report(
  p_business_id uuid,p_outlet_id uuid,p_product_id uuid,p_from date,p_to date
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_source record;
  v_component_count integer:=0;
  v_historical_unavailable integer:=0;
  v_expected_events integer;
  v_table_events integer;
  v_total_quantity numeric(18,6);
  v_expected_quantity numeric(18,6);
  v_expected_unit_cost numeric(14,4);
  v_expected_cost numeric(18,6);
  v_linked_events integer;
  v_linked_quantity numeric(18,6);
  v_evidence jsonb;
  v_allocation jsonb;
  v_allocations jsonb;
  v_comp_allocations jsonb;
  v_status text;
BEGIN
  IF p_business_id IS NULL OR p_outlet_id IS NULL OR p_product_id IS NULL
     OR p_from IS NULL OR p_to IS NULL OR p_to<p_from THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The lot-attribution report scope or date range is invalid.');
  END IF;

  FOR v_source IN
    SELECT sl.id AS sale_line_id,s.id AS sale_id,s.operation_id AS sale_operation_id,
      s.business_date,s.receipt_number,sl.line_number,sl.product_id AS menu_product_id,
      line.value AS component
    FROM bar_local.sales s
    JOIN bar_local.sale_lines sl ON sl.sale_id=s.id
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(sl.recipe_snapshot)='array' THEN sl.recipe_snapshot ELSE '[]'::jsonb END
    ) AS line(value)
    WHERE s.business_id=p_business_id AND s.outlet_id=p_outlet_id
      AND s.status='completed' AND s.business_date BETWEEN p_from AND p_to
      AND line.value->>'ingredient_product_id'=p_product_id::text
      AND COALESCE((line.value->>'allocation_required')::boolean,
        (line.value->>'track_stock')::boolean,true)
      AND NOT EXISTS(SELECT 1 FROM bar_local.sale_comps comp
        WHERE comp.sale_id=s.id AND comp.sale_line_id=sl.id
          AND comp.business_id=s.business_id AND comp.outlet_id=s.outlet_id)
    ORDER BY s.business_date,s.id,sl.line_number,
      COALESCE((line.value->>'recipe_component_line_number')::integer,0)
  LOOP
    v_component_count:=v_component_count+1;
    v_evidence:=v_source.component->'allocation_evidence';
    IF v_evidence IS NULL THEN
      v_historical_unavailable:=v_historical_unavailable+1;
      CONTINUE;
    END IF;
    IF jsonb_typeof(v_evidence) IS DISTINCT FROM 'object'
       OR v_evidence->>'sale_line_id' IS DISTINCT FROM v_source.sale_line_id::text
       OR COALESCE(v_evidence->>'operation_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR COALESCE(v_evidence->>'stock_movement_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR COALESCE(v_source.component->>'recipe_component_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR COALESCE(v_source.component->>'quantity_total','') !~ '^[0-9]+([.][0-9]+)?$'
       OR COALESCE(v_source.component->>'unit_cost','') !~ '^[0-9]+([.][0-9]+)?$'
       OR COALESCE(v_source.component->>'line_cost','') !~ '^[0-9]+([.][0-9]+)?$'
       OR jsonb_typeof(v_evidence->'lot_allocations') IS DISTINCT FROM 'array' THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A saved recipe component has malformed lot-allocation evidence. Refresh and have a manager review the local stock ledger.');
    END IF;
    v_expected_quantity:=(v_source.component->>'quantity_total')::numeric;
    v_expected_unit_cost:=(v_source.component->>'unit_cost')::numeric;
    v_expected_cost:=(v_source.component->>'line_cost')::numeric;
    v_expected_events:=jsonb_array_length(v_evidence->'lot_allocations');
    IF NOT EXISTS (
      SELECT 1 FROM bar_local.operations op
       WHERE op.operation_id=(v_evidence->>'operation_id')::uuid
         AND op.business_id=p_business_id AND op.outlet_id=p_outlet_id
         AND op.status='committed' AND op.commit_sequence IS NOT NULL
    ) THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A recipe lot allocation has no committed local source operation. Refresh and reconcile before relying on it.');
    END IF;
    SELECT count(*)::integer,COALESCE(sum(a.allocated_quantity),0)::numeric
      INTO v_table_events,v_total_quantity
      FROM bar_local.sale_recipe_lot_allocations a
     WHERE a.business_id=p_business_id AND a.outlet_id=p_outlet_id
       AND a.sale_id=v_source.sale_id AND a.sale_line_id=v_source.sale_line_id
       AND a.recipe_component_id=(v_source.component->>'recipe_component_id')::uuid
       AND a.ingredient_product_id=p_product_id
       AND a.operation_id=(v_evidence->>'operation_id')::uuid
       AND a.stock_movement_id=(v_evidence->>'stock_movement_id')::uuid
       AND a.component_expected_quantity=v_expected_quantity
       AND a.component_frozen_unit_cost=v_expected_unit_cost
       AND a.component_frozen_cost=v_expected_cost;
    IF v_table_events<>v_expected_events OR v_table_events=0
       OR v_total_quantity IS DISTINCT FROM v_expected_quantity
       OR (v_evidence->>'allocated_quantity')::numeric IS DISTINCT FROM v_expected_quantity
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(v_evidence->'lot_allocations') AS expected(value)
         WHERE NOT EXISTS (
           SELECT 1 FROM bar_local.sale_recipe_lot_allocations a
            WHERE a.business_id=p_business_id AND a.outlet_id=p_outlet_id
              AND a.sale_line_id=v_source.sale_line_id
              AND a.recipe_component_id=(v_source.component->>'recipe_component_id')::uuid
              AND a.stock_movement_id=(v_evidence->>'stock_movement_id')::uuid
              AND a.stock_lot_event_id=(expected.value->>'stock_lot_event_id')::uuid
              AND a.lot_id=(expected.value->>'lot_id')::uuid
              AND a.allocated_quantity=(expected.value->>'allocated_quantity')::numeric
              AND a.allocated_frozen_cost=(expected.value->>'allocated_frozen_cost')::numeric
         )
       ) THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A saved recipe lot allocation is missing or differs from its immutable movement/event link. Refresh and reconcile the local stock ledger.');
    END IF;
  END LOOP;

  -- Approved comps use the same immutable sale-line -> movement -> lot-event
  -- allocations, then are cross-checked against their existing comp ledger
  -- links. The first pass skips comp lines so each component is counted once.
  FOR v_source IN
    SELECT comp.id AS comp_id,comp.reason AS comp_reason,
      comp.approved_by_staff_id,approver.display_name AS approved_by_name,
      sl.id AS sale_line_id,s.id AS sale_id,s.operation_id AS sale_operation_id,
      s.business_date,s.receipt_number,sl.line_number,sl.product_id AS menu_product_id,
      line.value AS component
    FROM bar_local.sale_comps comp
    JOIN bar_local.sales s ON s.id=comp.sale_id AND s.business_id=comp.business_id
      AND s.outlet_id=comp.outlet_id AND s.operation_id=comp.operation_id
    JOIN bar_local.sale_lines sl ON sl.id=comp.sale_line_id AND sl.sale_id=s.id
      AND sl.operation_id=s.operation_id AND sl.product_id=comp.product_id
    LEFT JOIN bar_local.staff approver ON approver.id=comp.approved_by_staff_id
      AND approver.business_id=comp.business_id
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(sl.recipe_snapshot)='array' THEN sl.recipe_snapshot ELSE '[]'::jsonb END
    ) AS line(value)
    WHERE comp.business_id=p_business_id AND comp.outlet_id=p_outlet_id
      AND s.status='completed' AND s.business_date BETWEEN p_from AND p_to
      AND line.value->>'ingredient_product_id'=p_product_id::text
      AND COALESCE((line.value->>'allocation_required')::boolean,
        (line.value->>'track_stock')::boolean,true)
    ORDER BY s.business_date,s.id,sl.line_number,
      COALESCE((line.value->>'recipe_component_line_number')::integer,0)
  LOOP
    v_component_count:=v_component_count+1;
    IF v_source.approved_by_staff_id IS NULL OR v_source.approved_by_name IS NULL THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A complimentary sale is missing its approver identity. Refresh and reconcile it before use.');
    END IF;
    v_evidence:=v_source.component->'allocation_evidence';
    IF COALESCE(v_source.component->>'quantity_total','') !~ '^[0-9]+([.][0-9]+)?$'
       OR COALESCE(v_source.component->>'unit_cost','') !~ '^[0-9]+([.][0-9]+)?$'
       OR COALESCE(v_source.component->>'line_cost','') !~ '^[0-9]+([.][0-9]+)?$' THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A complimentary sale recipe snapshot is malformed. Refresh and reconcile the local stock ledger.');
    END IF;
    v_expected_quantity:=(v_source.component->>'quantity_total')::numeric;
    v_expected_unit_cost:=(v_source.component->>'unit_cost')::numeric;
    v_expected_cost:=(v_source.component->>'line_cost')::numeric;
    IF v_evidence IS NOT NULL AND
       (jsonb_typeof(v_evidence) IS DISTINCT FROM 'object'
        OR v_evidence->>'sale_line_id' IS DISTINCT FROM v_source.sale_line_id::text
        OR COALESCE(v_evidence->>'operation_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        OR COALESCE(v_evidence->>'stock_movement_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        OR jsonb_typeof(v_evidence->'lot_allocations') IS DISTINCT FROM 'array') THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A complimentary sale has malformed exact lot evidence. Refresh and reconcile it before use.');
    END IF;
    SELECT count(*)::integer,COALESCE(sum(-lot_link.event_delta_quantity),0)::numeric
      INTO v_table_events,v_total_quantity
      FROM bar_local.sale_comp_stock_movements movement_link
      JOIN bar_local.stock_movements movement ON movement.id=movement_link.stock_movement_id
        AND movement.business_id=movement_link.business_id AND movement.outlet_id=movement_link.outlet_id
        AND movement.product_id=movement_link.product_id AND movement.operation_id=movement_link.operation_id
      JOIN bar_local.sale_comp_lot_events lot_link ON lot_link.comp_id=movement_link.comp_id
        AND lot_link.stock_movement_id=movement_link.stock_movement_id
        AND lot_link.business_id=movement_link.business_id AND lot_link.outlet_id=movement_link.outlet_id
        AND lot_link.product_id=movement_link.product_id AND lot_link.operation_id=movement_link.operation_id
        AND lot_link.event_kind='allocate'
      JOIN bar_local.stock_lot_events event ON event.stock_movement_id=lot_link.stock_movement_id
        AND event.lot_id=lot_link.lot_id AND event.event_kind=lot_link.event_kind
        AND event.business_id=lot_link.business_id AND event.outlet_id=lot_link.outlet_id
        AND event.product_id=lot_link.product_id AND event.delta_quantity=lot_link.event_delta_quantity
     WHERE movement_link.comp_id=v_source.comp_id
       AND movement.business_id=p_business_id AND movement.outlet_id=p_outlet_id
       AND movement.product_id=p_product_id AND movement.reason='sale.recipe.depletion'
       AND movement.reference=v_source.menu_product_id::text
       AND movement.delta=-v_expected_quantity AND movement.unit_cost=v_expected_unit_cost
       AND (v_evidence IS NULL OR movement.id=(v_evidence->>'stock_movement_id')::uuid);
    IF v_table_events=0 OR v_total_quantity IS DISTINCT FROM v_expected_quantity THEN
      IF v_evidence IS NULL THEN
        v_historical_unavailable:=v_historical_unavailable+1;
        CONTINUE;
      END IF;
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A complimentary sale movement does not reconcile to its frozen recipe and exact lot-event evidence.');
    END IF;
    IF v_evidence IS NULL THEN
      -- Legacy comps retain their exact comp tables, but do not have the new
      -- recipe-component identity. Keep product totals and existing comp
      -- movement history; do not invent a component-to-lot relationship.
      v_historical_unavailable:=v_historical_unavailable+1;
      CONTINUE;
    END IF;
    IF v_evidence IS NOT NULL AND (
      jsonb_array_length(v_evidence->'lot_allocations')<>v_table_events
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_evidence->'lot_allocations') AS expected(value)
        WHERE NOT EXISTS (
          SELECT 1 FROM bar_local.sale_comp_stock_movements movement_link
          JOIN bar_local.sale_comp_lot_events lot_link ON lot_link.comp_id=movement_link.comp_id
            AND lot_link.stock_movement_id=movement_link.stock_movement_id
            AND lot_link.event_kind='allocate'
          JOIN bar_local.stock_lot_events event ON event.stock_movement_id=lot_link.stock_movement_id
            AND event.lot_id=lot_link.lot_id AND event.event_kind=lot_link.event_kind
            AND event.business_id=lot_link.business_id AND event.outlet_id=lot_link.outlet_id
            AND event.product_id=lot_link.product_id AND event.delta_quantity=lot_link.event_delta_quantity
          WHERE movement_link.comp_id=v_source.comp_id
            AND event.id=(expected.value->>'stock_lot_event_id')::uuid
            AND event.lot_id=(expected.value->>'lot_id')::uuid
            AND event.delta_quantity=-(expected.value->>'allocated_quantity')::numeric
        )
      )) THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A complimentary sale lot event differs from its immutable line allocation.');
    END IF;
    SELECT count(*)::integer,COALESCE(sum(a.allocated_quantity),0)::numeric
      INTO v_linked_events,v_linked_quantity
      FROM bar_local.sale_recipe_lot_allocations a
     WHERE a.business_id=p_business_id AND a.outlet_id=p_outlet_id
       AND a.sale_id=v_source.sale_id AND a.sale_line_id=v_source.sale_line_id
       AND a.recipe_component_id=(v_source.component->>'recipe_component_id')::uuid
       AND a.ingredient_product_id=p_product_id
       AND a.operation_id=(v_evidence->>'operation_id')::uuid
       AND a.stock_movement_id=(v_evidence->>'stock_movement_id')::uuid
       AND a.component_expected_quantity=v_expected_quantity
       AND a.component_frozen_unit_cost=v_expected_unit_cost
       AND a.component_frozen_cost=v_expected_cost;
    IF v_linked_events<>jsonb_array_length(v_evidence->'lot_allocations')
       OR v_linked_events=0 OR v_linked_quantity IS DISTINCT FROM v_expected_quantity THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A complimentary sale recipe allocation is missing from the immutable sale-line link table.');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM bar_local.operations op
        WHERE op.operation_id=v_source.sale_operation_id AND op.business_id=p_business_id
          AND op.outlet_id=p_outlet_id AND op.status='committed' AND op.commit_sequence IS NOT NULL)
       OR NOT EXISTS (SELECT 1 FROM bar_local.operations op
        WHERE op.operation_id=COALESCE((v_evidence->>'operation_id')::uuid,v_source.sale_operation_id)
          AND op.business_id=p_business_id AND op.outlet_id=p_outlet_id
          AND op.status='committed' AND op.commit_sequence IS NOT NULL) THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A complimentary sale or its exact source operation is not committed locally.');
    END IF;
  END LOOP;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'sale_id',s.id::text,'sale_line_id',a.sale_line_id::text,
      'source_kind',CASE WHEN comp.id IS NULL THEN 'sale' ELSE 'comp' END,
      'comp_id',comp.id::text,'comp_reason',comp.reason,
      'approved_by_staff_id',comp.approved_by_staff_id::text,
      'approved_by_name',approver.display_name,
      'sale_line_number',sl.line_number,'business_date',s.business_date::text,
      'receipt_number',s.receipt_number::text,'menu_product_id',sl.product_id::text,
      'menu_item_name',sl.name_snapshot,'sale_operation_id',s.operation_id::text,
      'operation_id',a.operation_id::text,'recipe_component_id',a.recipe_component_id::text,
      'recipe_component_line_number',a.recipe_component_line_number,
      'ingredient_product_id',a.ingredient_product_id::text,
      'stock_movement_id',a.stock_movement_id::text,
      'stock_lot_event_id',a.stock_lot_event_id::text,'lot_id',a.lot_id::text,
      'lot_code_snapshot',a.lot_code_snapshot,'expires_on_snapshot',a.expires_on_snapshot::text,
      'component_expected_quantity',a.component_expected_quantity::text,
      'component_frozen_unit_cost',a.component_frozen_unit_cost::text,
      'component_frozen_cost',a.component_frozen_cost::text,
      'allocated_quantity',a.allocated_quantity::text,
      'allocated_frozen_cost',a.allocated_frozen_cost::text,
      'allocation_version',a.allocation_version
    ) ORDER BY s.business_date,s.id,sl.line_number,a.recipe_component_line_number,a.stock_lot_event_id),'[]'::jsonb)
    INTO v_allocations
    FROM bar_local.sale_recipe_lot_allocations a
    JOIN bar_local.sale_lines sl ON sl.id=a.sale_line_id AND sl.sale_id=a.sale_id
    JOIN bar_local.sales s ON s.id=a.sale_id AND s.business_id=a.business_id
      AND s.outlet_id=a.outlet_id AND s.status='completed'
    LEFT JOIN bar_local.sale_comps comp ON comp.sale_id=s.id AND comp.sale_line_id=sl.id
      AND comp.business_id=s.business_id AND comp.outlet_id=s.outlet_id
    LEFT JOIN bar_local.staff approver ON approver.id=comp.approved_by_staff_id
      AND approver.business_id=comp.business_id
    WHERE a.business_id=p_business_id AND a.outlet_id=p_outlet_id
      AND a.ingredient_product_id=p_product_id AND s.business_date BETWEEN p_from AND p_to;

  v_status:=CASE WHEN v_component_count=0 THEN 'not_applicable'
    WHEN v_historical_unavailable>0 THEN 'historical_unavailable' ELSE 'complete' END;
  RETURN jsonb_build_object('status',v_status,'component_count',v_component_count,
    'historical_unavailable_components',v_historical_unavailable,
    'allocation_count',jsonb_array_length(v_allocations),'allocations',v_allocations,
    'scope',jsonb_build_object('business_id',p_business_id,'outlet_id',p_outlet_id,
      'ingredient_product_id',p_product_id,'from',p_from,'to',p_to),
    'basis','immutable_sale_line_recipe_and_fefo_lot_event');
END;
$$;
ALTER FUNCTION bar_local.recipe_lot_attribution_report(uuid,uuid,uuid,date,date) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.recipe_lot_attribution_report(uuid,uuid,uuid,date,date) FROM PUBLIC,bar_local_runtime;

-- Preserve the current query registry/allowlist: enrich only the existing
-- authenticated recipe_variance result after its authoritative product-level
-- report has completed. Historical product totals remain available.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_recipe_lot_attribution;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_recipe_lot_attribution(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_result jsonb;
  v_rows jsonb;
  v_data jsonb;
  v_business uuid;
  v_outlet uuid;
  v_from date;
  v_to date;
BEGIN
  v_result:=bar_local.query_dispatch_before_recipe_lot_attribution(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  IF p_query IS DISTINCT FROM 'reports.recipe_variance' THEN RETURN v_result; END IF;
  IF jsonb_typeof(v_result->'data') IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_result->'scope') IS DISTINCT FROM 'object'
     OR COALESCE(v_result->>'complete','false')<>'true'
     OR jsonb_typeof(COALESCE(v_result->'unavailable','[]'::jsonb)) IS DISTINCT FROM 'array'
     OR jsonb_array_length(COALESCE(v_result->'unavailable','[]'::jsonb))<>0 THEN
    PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
      'The product-level recipe report is incomplete. Refresh before using lot attribution.');
  END IF;
  v_business:=(v_result->'scope'->>'business_id')::uuid;
  v_outlet:=(v_result->'scope'->>'outlet_id')::uuid;
  v_from:=COALESCE(NULLIF(p_filters->>'from','')::date,bar_local.current_business_date()-7);
  v_to:=COALESCE(NULLIF(p_filters->>'to','')::date,bar_local.current_business_date());
  IF v_to<v_from THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The report end date must be on or after the start date.');
  END IF;
  v_data:=v_result->'data';
  SELECT COALESCE(jsonb_agg(item.value||jsonb_build_object('lot_attribution',
      bar_local.recipe_lot_attribution_report(v_business,v_outlet,(item.value->>'product_id')::uuid,v_from,v_to))
      ORDER BY item.ordinality),'[]'::jsonb)
    INTO v_rows
    FROM jsonb_array_elements(v_data) WITH ORDINALITY AS item(value,ordinality);
  RETURN jsonb_set(v_result,'{data}',v_rows,false);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;

COMMIT;
