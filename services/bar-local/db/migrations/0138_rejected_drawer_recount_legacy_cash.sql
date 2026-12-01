-- A rejected shared-drawer count may be recounted. Before migration 0137,
-- cash tenders and shift cash movements were not linked to a drawer period;
-- 0137 backfills only the period that is still open. Include the unlinked
-- entries from a rejected period's physical lifetime when it is resubmitted.
-- The earlier count rows, review decision and stored expected amount remain
-- untouched; cmd_drawer_period_submit writes a new count and records the old
-- period state in its existing audit event.

CREATE OR REPLACE FUNCTION bar_local.drawer_expected_cash(p_period_id uuid)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
  SELECT COALESCE((
    SELECT p.opening_float
      + COALESCE((SELECT sum(st.amount) FROM bar_local.sale_tenders st
                   WHERE st.drawer_period_id = p.id AND st.method = 'cash'), 0)
      + COALESCE((SELECT sum(cm.amount) FROM bar_local.cash_movements cm
                   WHERE cm.drawer_period_id = p.id AND cm.type IN ('paid_in','float','handover')), 0)
      - COALESCE((SELECT sum(cm.amount) FROM bar_local.cash_movements cm
                   WHERE cm.drawer_period_id = p.id AND cm.type IN ('paid_out','tip_payout')), 0)
      + COALESCE((SELECT sum(m.amount) FROM bar_local.drawer_movements m
                   WHERE m.period_id = p.id AND m.movement_type IN ('float_topup','pouch_to_drawer')), 0)
      - COALESCE((SELECT sum(m.amount) FROM bar_local.drawer_movements m
                   WHERE m.period_id = p.id AND m.movement_type IN ('drop_to_safe','paid_out','drawer_to_pouch')), 0)
      + CASE WHEN p.status = 'rejected' THEN
          COALESCE((SELECT sum(st.amount)
                      FROM bar_local.sale_tenders st
                      JOIN bar_local.sales s ON s.id = st.sale_id
                     WHERE st.drawer_period_id IS NULL
                       AND st.method = 'cash'
                       AND s.business_id = p.business_id AND s.outlet_id = p.outlet_id
                       AND s.created_at >= p.opened_at), 0)
        ELSE 0 END
      + CASE WHEN p.status = 'rejected' THEN
          COALESCE((SELECT sum(cm.amount)
                      FROM bar_local.cash_movements cm
                      JOIN bar_local.shifts sh ON sh.id = cm.shift_id
                     WHERE cm.drawer_period_id IS NULL
                       AND cm.type IN ('paid_in','float','handover')
                       AND cm.business_id = p.business_id AND cm.outlet_id = p.outlet_id
                       AND sh.business_id = p.business_id AND sh.outlet_id = p.outlet_id
                       AND cm.created_at >= p.opened_at), 0)
          - COALESCE((SELECT sum(cm.amount)
                        FROM bar_local.cash_movements cm
                        JOIN bar_local.shifts sh ON sh.id = cm.shift_id
                       WHERE cm.drawer_period_id IS NULL
                         AND cm.type IN ('paid_out','tip_payout')
                         AND cm.business_id = p.business_id AND cm.outlet_id = p.outlet_id
                         AND sh.business_id = p.business_id AND sh.outlet_id = p.outlet_id
                         AND cm.created_at >= p.opened_at), 0)
        ELSE 0 END
      FROM bar_local.drawer_periods p WHERE p.id = p_period_id
  ), 0)::numeric(14,2);
$$;

ALTER FUNCTION bar_local.drawer_expected_cash(uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.drawer_expected_cash(uuid) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.drawer_expected_cash(uuid) TO bar_local_runtime;
