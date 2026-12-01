-- Bind each newly accepted cash tender/refund to the shared drawer period that
-- physically owns the movement. A period follows its own business-date close
-- boundary even when the operator's shift was opened before midnight.
--
-- Historical submitted/approved drawer totals are immutable evidence. Only
-- cash tenders and drawer cash movements recorded since the currently open
-- period began are backfilled; older entries are not guessed into another
-- period.

ALTER TABLE bar_local.sale_tenders
  ADD COLUMN IF NOT EXISTS drawer_period_id uuid REFERENCES bar_local.drawer_periods(id);

CREATE INDEX IF NOT EXISTS sale_tenders_drawer_period_idx
  ON bar_local.sale_tenders(drawer_period_id, id)
  WHERE drawer_period_id IS NOT NULL;

ALTER TABLE bar_local.cash_movements
  ADD COLUMN IF NOT EXISTS drawer_period_id uuid REFERENCES bar_local.drawer_periods(id);

CREATE INDEX IF NOT EXISTS cash_movements_drawer_period_idx
  ON bar_local.cash_movements(drawer_period_id, id)
  WHERE drawer_period_id IS NOT NULL;

UPDATE bar_local.sale_tenders st
   SET drawer_period_id = p.id
  FROM bar_local.sales s
  JOIN bar_local.drawer_periods p
    ON p.business_id = s.business_id
   AND p.outlet_id = s.outlet_id
   AND p.status = 'open'
   AND s.created_at >= p.opened_at
  JOIN bar_local.outlets o
    ON o.id = s.outlet_id AND o.business_id = s.business_id AND o.cash_model = 'shared_drawer'
 WHERE st.sale_id = s.id
   AND st.method = 'cash'
   AND st.drawer_period_id IS NULL;

UPDATE bar_local.cash_movements cm
   SET drawer_period_id = p.id
  FROM bar_local.shifts sh
  JOIN bar_local.drawer_periods p
    ON p.business_id = sh.business_id
   AND p.outlet_id = sh.outlet_id
   AND p.status = 'open'
  JOIN bar_local.outlets o
    ON o.id = sh.outlet_id AND o.business_id = sh.business_id AND o.cash_model = 'shared_drawer'
 WHERE cm.shift_id = sh.id
   AND cm.type IN ('paid_in','float','handover','paid_out','tip_payout')
   AND cm.created_at >= p.opened_at
   AND cm.drawer_period_id IS NULL;

CREATE OR REPLACE FUNCTION bar_local.bind_sale_tender_drawer_period()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_business_id uuid;
  v_outlet_id uuid;
  v_sale_business_date date;
  v_cash_model text;
  v_period bar_local.drawer_periods%ROWTYPE;
  v_business_date date;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION USING ERRCODE = 'BL001',
      MESSAGE = 'A recorded tender allocation is immutable; post a reasoned return or correction instead.',
      DETAIL = 'TENDER_ALLOCATION_IMMUTABLE';
  END IF;

  SELECT s.business_id, s.outlet_id, s.business_date
    INTO v_business_id, v_outlet_id, v_sale_business_date
    FROM bar_local.sales s
   WHERE s.id = NEW.sale_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'BL001',
      MESSAGE = 'The cash tender sale could not be verified in the local business.',
      DETAIL = 'SALE_NOT_FOUND';
  END IF;

  IF NEW.method <> 'cash' THEN
    NEW.drawer_period_id := NULL;
    RETURN NEW;
  END IF;

  SELECT o.cash_model INTO v_cash_model
    FROM bar_local.outlets o
   WHERE o.id = v_outlet_id AND o.business_id = v_business_id
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'BL001',
      MESSAGE = 'The cash tender outlet could not be verified.',
      DETAIL = 'OUTLET_NOT_FOUND';
  END IF;

  IF v_cash_model IS DISTINCT FROM 'shared_drawer' THEN
    NEW.drawer_period_id := NULL;
    RETURN NEW;
  END IF;

  v_business_date := bar_local.current_business_date();
  -- New receipts must use today's business date. A negative tender is a
  -- compensating cash movement for an earlier receipt, so it belongs to the
  -- current drawer period even when the return receipt retains the original
  -- sale's business date.
  IF NEW.amount > 0 AND v_sale_business_date IS DISTINCT FROM v_business_date THEN
    RAISE EXCEPTION USING ERRCODE = 'BL001',
      MESSAGE = 'This Till shift belongs to a different business date. Close its shift and drawer, then open today’s shift before taking cash.',
      DETAIL = 'DRAWER_DATE_BOUNDARY';
  END IF;

  SELECT * INTO v_period
    FROM bar_local.drawer_periods p
   WHERE p.business_id = v_business_id
     AND p.outlet_id = v_outlet_id
     AND p.status = 'open'
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'BL001',
      MESSAGE = 'Open today’s shared drawer before accepting or returning cash.',
      DETAIL = 'DRAWER_NOT_OPEN';
  END IF;
  IF v_period.business_date IS DISTINCT FROM v_business_date THEN
    RAISE EXCEPTION USING ERRCODE = 'BL001',
      MESSAGE = 'The shared drawer is still open from another business date. Close and review it, then open today’s drawer before accepting or returning cash.',
      DETAIL = 'DRAWER_DATE_BOUNDARY';
  END IF;

  NEW.drawer_period_id := v_period.id;
  RETURN NEW;
END;
$$;

ALTER FUNCTION bar_local.bind_sale_tender_drawer_period() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.bind_sale_tender_drawer_period() FROM PUBLIC, bar_local_runtime;

DROP TRIGGER IF EXISTS sale_tenders_bind_drawer_period ON bar_local.sale_tenders;
CREATE TRIGGER sale_tenders_bind_drawer_period
  BEFORE INSERT OR UPDATE ON bar_local.sale_tenders
  FOR EACH ROW EXECUTE FUNCTION bar_local.bind_sale_tender_drawer_period();

CREATE OR REPLACE FUNCTION bar_local.bind_cash_movement_drawer_period()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_shift bar_local.shifts%ROWTYPE;
  v_cash_model text;
  v_period bar_local.drawer_periods%ROWTYPE;
  v_business_date date;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION USING ERRCODE = 'BL001',
      MESSAGE = 'A recorded cash movement is immutable; use a reasoned compensating movement instead.',
      DETAIL = 'CASH_MOVEMENT_IMMUTABLE';
  END IF;

  IF NEW.type = 'count' THEN
    NEW.drawer_period_id := NULL;
    RETURN NEW;
  END IF;
  IF NEW.type NOT IN ('paid_in','float','handover','paid_out','tip_payout') THEN
    RAISE EXCEPTION USING ERRCODE = 'BL001',
      MESSAGE = 'This cash movement type is not supported by the shared drawer ledger.',
      DETAIL = 'CASH_MOVEMENT_TYPE_UNSUPPORTED';
  END IF;

  SELECT * INTO v_shift
    FROM bar_local.shifts s
   WHERE s.id = NEW.shift_id
     AND s.business_id = NEW.business_id
     AND s.outlet_id = NEW.outlet_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'BL001',
      MESSAGE = 'The cash movement shift could not be verified in the local outlet.',
      DETAIL = 'SHIFT_SCOPE_MISMATCH';
  END IF;

  SELECT o.cash_model INTO v_cash_model
    FROM bar_local.outlets o
   WHERE o.id = NEW.outlet_id AND o.business_id = NEW.business_id
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'BL001',
      MESSAGE = 'The cash movement outlet could not be verified.',
      DETAIL = 'OUTLET_NOT_FOUND';
  END IF;
  IF v_cash_model IS DISTINCT FROM 'shared_drawer' THEN
    NEW.drawer_period_id := NULL;
    RETURN NEW;
  END IF;

  v_business_date := bar_local.current_business_date();
  IF v_shift.business_date IS DISTINCT FROM v_business_date THEN
    RAISE EXCEPTION USING ERRCODE = 'BL001',
      MESSAGE = 'This Till shift belongs to a different business date. Close its shift and drawer before recording another cash movement.',
      DETAIL = 'DRAWER_DATE_BOUNDARY';
  END IF;
  SELECT * INTO v_period
    FROM bar_local.drawer_periods p
   WHERE p.business_id = NEW.business_id
     AND p.outlet_id = NEW.outlet_id
     AND p.status = 'open'
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'BL001',
      MESSAGE = 'Open today’s shared drawer before recording cash movement.',
      DETAIL = 'DRAWER_NOT_OPEN';
  END IF;
  IF v_period.business_date IS DISTINCT FROM v_business_date THEN
    RAISE EXCEPTION USING ERRCODE = 'BL001',
      MESSAGE = 'The shared drawer is still open from another business date. Close and review it, then open today’s drawer before recording cash movement.',
      DETAIL = 'DRAWER_DATE_BOUNDARY';
  END IF;
  NEW.drawer_period_id := v_period.id;
  RETURN NEW;
END;
$$;

ALTER FUNCTION bar_local.bind_cash_movement_drawer_period() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.bind_cash_movement_drawer_period() FROM PUBLIC, bar_local_runtime;

DROP TRIGGER IF EXISTS cash_movements_bind_drawer_period ON bar_local.cash_movements;
CREATE TRIGGER cash_movements_bind_drawer_period
  BEFORE INSERT OR UPDATE ON bar_local.cash_movements
  FOR EACH ROW EXECUTE FUNCTION bar_local.bind_cash_movement_drawer_period();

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
      FROM bar_local.drawer_periods p WHERE p.id = p_period_id
  ), 0)::numeric(14,2);
$$;

ALTER FUNCTION bar_local.drawer_expected_cash(uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.drawer_expected_cash(uuid) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.drawer_expected_cash(uuid) TO bar_local_runtime;
