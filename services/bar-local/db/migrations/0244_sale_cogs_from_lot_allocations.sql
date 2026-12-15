-- F12 (batch 05): COGS must come from the actual FEFO lot allocations of
-- the sale, not the product's current unit_cost (0228 stamped the product
-- average, which receives never maintain, so tracked sales silently
-- omitted the COGS pair) and not a gross-sales ratio on returns (0228
-- returned -round(original_cogs * returned_gross / original_gross), which
-- reverses P10 of COGS for a P2-cost item in a mixed basket).
--
-- Replacement costing, movement-backed only:
-- * Original sale: sum over depletion movements of (allocated quantity x
--   origin receipt movement unit_cost) from stock_lot_events 'allocate'
--   rows; a stamped movement unit_cost is the fallback only when a
--   movement has no lot allocations. Any incomplete evidence (unallocated
--   remainder without a stamp, or a lot whose origin movement has no
--   cost) returns NULL and the writer omits the pair — never estimated.
-- * Return/void: only restock movements reverse cost. The reversed cost
--   is restored quantity x original lot origin cost from the return lot
--   events (trigger-capped at allocated-minus-already-restored). Waste
--   dispositions create no restock movement, so they return NULL here:
--   the pair is omitted, inventory is never debited for wasted goods,
--   and the cost stays expensed.
CREATE OR REPLACE FUNCTION bar_local.sale_source_cogs_amount(p_sale_id uuid, p_operation_id uuid)
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_sale bar_local.sales%ROWTYPE;
  v_cost numeric(18,6);
  v_complete boolean;
BEGIN
  SELECT * INTO v_sale FROM bar_local.sales WHERE id = p_sale_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_sale.original_sale_id IS NULL THEN
    SELECT bool_and(per_movement.cost IS NOT NULL), COALESCE(round(sum(per_movement.cost), 2), 0)
      INTO v_complete, v_cost
      FROM (
        SELECT CASE
                 WHEN alloc.qty IS NOT NULL AND alloc.qty >= abs(m.delta) THEN alloc.cost
                 WHEN m.unit_cost IS NOT NULL THEN abs(m.delta) * m.unit_cost
                 ELSE NULL
               END AS cost
          FROM bar_local.stock_movements m
          LEFT JOIN (
            SELECT e.stock_movement_id,
                   sum(-e.delta_quantity) AS qty,
                   sum(-e.delta_quantity * om.unit_cost) AS cost
              FROM bar_local.stock_lot_events e
              JOIN bar_local.stock_lots l ON l.id = e.lot_id
              LEFT JOIN bar_local.stock_movements om ON om.id = l.origin_movement_id
             WHERE e.event_kind = 'allocate'
             GROUP BY e.stock_movement_id
          ) alloc ON alloc.stock_movement_id = m.id
         WHERE m.operation_id = p_operation_id AND m.business_id = v_sale.business_id
           AND m.outlet_id = v_sale.outlet_id
           AND m.reason IN ('sale.depletion', 'sale.recipe.depletion')
      ) per_movement;
    IF NOT COALESCE(v_complete, false) THEN
      RETURN NULL;
    END IF;
    RETURN v_cost;
  END IF;

  -- Return / void: waste dispositions have no restock movement -> omit.
  IF NOT EXISTS (
    SELECT 1 FROM bar_local.stock_movements
     WHERE operation_id = p_operation_id AND business_id = v_sale.business_id
       AND outlet_id = v_sale.outlet_id AND reason = 'sale.return.restock'
  ) THEN
    RETURN NULL;
  END IF;
  -- Restored units whose original lot cannot be identified have no
  -- trustworthy cost: omit rather than estimate.
  IF EXISTS (
    SELECT 1 FROM bar_local.stock_lot_events e
      JOIN bar_local.stock_movements m ON m.id = e.stock_movement_id
     WHERE m.operation_id = p_operation_id AND m.reason = 'sale.return.restock'
       AND e.event_kind IN ('return_restore', 'return_quarantine') AND e.linked_lot_id IS NULL
  ) THEN
    RETURN NULL;
  END IF;
  SELECT bool_and(om.unit_cost IS NOT NULL), COALESCE(round(sum(e.delta_quantity * om.unit_cost), 2), 0)
    INTO v_complete, v_cost
    FROM bar_local.stock_lot_events e
    JOIN bar_local.stock_movements m ON m.id = e.stock_movement_id
    JOIN bar_local.stock_lots ol ON ol.id = e.linked_lot_id
    LEFT JOIN bar_local.stock_movements om ON om.id = ol.origin_movement_id
   WHERE m.operation_id = p_operation_id AND m.business_id = v_sale.business_id
     AND m.outlet_id = v_sale.outlet_id AND m.reason = 'sale.return.restock'
     AND e.event_kind IN ('return_restore', 'return_quarantine') AND e.linked_lot_id IS NOT NULL;
  IF NOT COALESCE(v_complete, false) THEN
    RETURN NULL;
  END IF;
  RETURN -v_cost;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.sale_source_cogs_amount(uuid, uuid) FROM PUBLIC;
