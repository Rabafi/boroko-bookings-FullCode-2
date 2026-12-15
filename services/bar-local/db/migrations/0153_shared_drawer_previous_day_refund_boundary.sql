-- Ordinary returns and voids stay with the original open Till shift. For a
-- shared drawer, that is safe only while the shift still belongs to the
-- current business date: 0137 correctly binds negative cash tenders to the
-- current physical drawer period, which otherwise splits one refund across
-- today's drawer and yesterday's Till reconciliation. Previous-day
-- corrections must use the approved current-day post-close correction route.

CREATE OR REPLACE FUNCTION bar_local.reverse_sale(
  p_ctx bar_local.session_context,
  p_operation_id uuid,
  p_receipt_sequence bigint,
  p_original_sale_id uuid,
  p_lines jsonb,
  p_reason text,
  p_disposition text,
  p_mark_void boolean
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_shift_id uuid;
  v_shift bar_local.shifts%ROWTYPE;
  v_cash_model text;
  v_period_id uuid;
  v_before numeric;
  v_after numeric;
  v_result jsonb;
BEGIN
  SELECT s.shift_id INTO v_shift_id
    FROM bar_local.sales s
   WHERE s.id=p_original_sale_id
     AND s.business_id=p_ctx.business_id
     AND s.outlet_id=p_ctx.outlet_id;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('SALE_NOT_FOUND','The original sale could not be found in this outlet.');
  END IF;

  v_shift:=bar_local.require_open_shift(p_ctx.business_id,p_ctx.outlet_id,v_shift_id,p_ctx.staff_id,false);
  SELECT o.cash_model INTO v_cash_model
    FROM bar_local.outlets o
   WHERE o.id=p_ctx.outlet_id AND o.business_id=p_ctx.business_id
   FOR SHARE;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('OUTLET_NOT_FOUND','The original sale outlet could not be verified.');
  END IF;
  IF v_cash_model='shared_drawer'
     AND v_shift.business_date IS DISTINCT FROM bar_local.current_business_date() THEN
    PERFORM bar_local.raise_business('DRAWER_DATE_BOUNDARY',
      'This sale belongs to a previous business date. Close and reconcile the old Till shift and drawer, then use today’s approved post-close correction workflow.');
  END IF;

  IF v_cash_model='shared_drawer' THEN
    -- In shared-drawer mode the outlet period, not an operator's Till shift,
    -- owns the physical cash. Lock it before the return inserts its negative
    -- tender so concurrent drawer close/count cannot separate the check from
    -- attribution. This also permits a manager on another open shift to refund
    -- against the verified shared balance without pretending the original
    -- operator has a separate physical drawer.
    SELECT p.id INTO v_period_id
      FROM bar_local.drawer_periods p
     WHERE p.business_id=p_ctx.business_id
       AND p.outlet_id=p_ctx.outlet_id
       AND p.status='open'
       AND p.business_date=bar_local.current_business_date()
     FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('DRAWER_NOT_OPEN',
        'Open today’s shared drawer before returning cash. The refund was not recorded.');
    END IF;
    v_before:=bar_local.drawer_expected_cash(v_period_id);
  ELSE
    v_before:=bar_local.expected_shift_cash(v_shift_id);
  END IF;

  v_result:=bar_local.reverse_sale_before_shift_guard(
    p_ctx,p_operation_id,p_receipt_sequence,p_original_sale_id,p_lines,p_reason,p_disposition,p_mark_void);

  IF v_cash_model='shared_drawer' THEN
    v_after:=bar_local.drawer_expected_cash(v_period_id);
  ELSE
    v_after:=bar_local.expected_shift_cash(v_shift_id);
  END IF;
  IF v_after<0 AND v_after<v_before THEN
    PERFORM bar_local.raise_business('DRAWER_AMOUNT_INVALID',
      'This refund would make the verified cash balance negative. Reconcile or replenish the relevant Till or shared drawer before submitting a new authorised correction.');
  END IF;
  RETURN v_result;
END;
$$;

ALTER FUNCTION bar_local.reverse_sale(bar_local.session_context,uuid,bigint,uuid,jsonb,text,text,boolean)
  OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.reverse_sale(bar_local.session_context,uuid,bigint,uuid,jsonb,text,text,boolean)
  FROM PUBLIC,bar_local_runtime;
