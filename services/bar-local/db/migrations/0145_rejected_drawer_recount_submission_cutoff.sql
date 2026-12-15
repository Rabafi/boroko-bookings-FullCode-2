-- A returned shared-drawer count may be recounted, but only the unlinked
-- legacy cash that belonged to its original physical period can be included.
-- Migration 0138 restored unlinked legacy entries for rejected counts; bound
-- those entries to the original submission time so a later period cannot be
-- counted twice. If the original submission boundary is missing, refuse the
-- recount for owner reconciliation rather than inventing an expected amount.

CREATE OR REPLACE FUNCTION bar_local.drawer_expected_cash(p_period_id uuid)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_period bar_local.drawer_periods%ROWTYPE;
  v_expected numeric(14,2);
BEGIN
  SELECT * INTO v_period
    FROM bar_local.drawer_periods
   WHERE id = p_period_id;
  IF NOT FOUND THEN
    RETURN 0::numeric(14,2);
  END IF;

  IF v_period.status = 'rejected'
     AND (v_period.submitted_at IS NULL OR v_period.submitted_at < v_period.opened_at) THEN
    RAISE EXCEPTION USING ERRCODE = 'BL001',
      MESSAGE = 'The original shared-drawer count time is missing, so its cash cannot be safely reconstructed. Keep this period unchanged and ask the owner to reconcile it.',
      DETAIL = 'DRAWER_LEGACY_BOUNDARY_UNKNOWN';
  END IF;

  SELECT p.opening_float
      + COALESCE((SELECT sum(st.amount)
                    FROM bar_local.sale_tenders st
                   WHERE st.drawer_period_id = p.id AND st.method = 'cash'), 0)
      + COALESCE((SELECT sum(cm.amount)
                    FROM bar_local.cash_movements cm
                   WHERE cm.drawer_period_id = p.id AND cm.type IN ('paid_in','float','handover')), 0)
      - COALESCE((SELECT sum(cm.amount)
                    FROM bar_local.cash_movements cm
                   WHERE cm.drawer_period_id = p.id AND cm.type IN ('paid_out','tip_payout')), 0)
      + COALESCE((SELECT sum(m.amount)
                    FROM bar_local.drawer_movements m
                   WHERE m.period_id = p.id AND m.movement_type IN ('float_topup','pouch_to_drawer')), 0)
      - COALESCE((SELECT sum(m.amount)
                    FROM bar_local.drawer_movements m
                   WHERE m.period_id = p.id AND m.movement_type IN ('drop_to_safe','paid_out','drawer_to_pouch')), 0)
      + CASE WHEN p.status = 'rejected' THEN
          COALESCE((SELECT sum(st.amount)
                      FROM bar_local.sale_tenders st
                      JOIN bar_local.sales s ON s.id = st.sale_id
                     WHERE st.drawer_period_id IS NULL
                       AND st.method = 'cash'
                       AND s.business_id = p.business_id AND s.outlet_id = p.outlet_id
                       AND s.created_at >= p.opened_at AND s.created_at <= p.submitted_at), 0)
          + COALESCE((SELECT sum(cm.amount)
                        FROM bar_local.cash_movements cm
                        JOIN bar_local.shifts sh ON sh.id = cm.shift_id
                       WHERE cm.drawer_period_id IS NULL
                         AND cm.type IN ('paid_in','float','handover')
                         AND cm.business_id = p.business_id AND cm.outlet_id = p.outlet_id
                         AND sh.business_id = p.business_id AND sh.outlet_id = p.outlet_id
                         AND cm.created_at >= p.opened_at AND cm.created_at <= p.submitted_at), 0)
          - COALESCE((SELECT sum(cm.amount)
                        FROM bar_local.cash_movements cm
                        JOIN bar_local.shifts sh ON sh.id = cm.shift_id
                       WHERE cm.drawer_period_id IS NULL
                         AND cm.type IN ('paid_out','tip_payout')
                         AND cm.business_id = p.business_id AND cm.outlet_id = p.outlet_id
                         AND sh.business_id = p.business_id AND sh.outlet_id = p.outlet_id
                         AND cm.created_at >= p.opened_at AND cm.created_at <= p.submitted_at), 0)
        ELSE 0 END
    INTO v_expected
    FROM bar_local.drawer_periods p
   WHERE p.id = p_period_id;

  RETURN COALESCE(v_expected, 0)::numeric(14,2);
END;
$$;

ALTER FUNCTION bar_local.drawer_expected_cash(uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.drawer_expected_cash(uuid) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.drawer_expected_cash(uuid) TO bar_local_runtime;
