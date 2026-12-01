-- Add a date/outlet close snapshot to the already registered reports.cashup
-- read. This is a projection only: cash, payment and journal ledgers remain
-- owned by their existing atomic commands.

CREATE FUNCTION bar_local.close_of_night_report(
  p_token_hash text,
  p_device_id uuid,
  p_authority_id uuid,
  p_authority_epoch bigint,
  p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_outlet uuid;
  v_date_text text;
  v_date date;
  v_timezone text;
  v_cash_model text;
  v_watermark bigint;
  v_as_of text;
  v_scope jsonb;
  v_sales jsonb;
  v_tenders jsonb;
  v_cashups jsonb;
  v_periods jsonb;
  v_movements jsonb;
  v_tabs jsonb;
  v_totals jsonb;
  v_gaps jsonb := '[]'::jsonb;
  v_sale_count integer := 0;
  v_cashup_count integer := 0;
  v_period_count integer := 0;
  v_unknown_drawer_boundary integer := 0;
  v_movement_count integer := 0;
  v_pending_reviews integer := 0;
  v_missing_cashups integer := 0;
  v_open_shifts integer := 0;
  v_open_tabs integer := 0;
  v_unallocated_cash integer := 0;
  v_unposted_sales integer := 0;
  v_external_tender_count integer := 0;
  v_expected_card numeric(14,2) := 0;
  v_expected_mobile numeric(14,2) := 0;
  v_counted_card numeric(14,2);
  v_card_difference numeric(14,2);
  v_card_count_complete boolean := false;
  v_review_state text;
  v_report_id text;
  v_data jsonb;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  IF NOT ('pos.cashup' = ANY(COALESCE(v_ctx.capabilities, ARRAY[]::text[]))
       OR 'pos.reports' = ANY(COALESCE(v_ctx.capabilities, ARRAY[]::text[]))) THEN
    PERFORM bar_local.raise_business('CAPABILITY_DENIED',
      'This operator does not have the required local capability: pos.cashup or pos.reports');
  END IF;

  IF jsonb_typeof(v_filters) IS DISTINCT FROM 'object' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The close report filters must be an object.');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_filters) AS k(key)
              WHERE k.key NOT IN ('outlet_id','from','to')) THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The close report filter contains an unsupported field.');
  END IF;
  v_date_text := NULLIF(v_filters->>'from','');
  IF v_date_text IS NULL OR v_date_text !~ '^\d{4}-\d{2}-\d{2}$'
     OR NULLIF(v_filters->>'to','') IS DISTINCT FROM v_date_text THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Choose one business date for the close report.');
  END IF;
  v_date := v_date_text::date;
  IF v_date > bar_local.current_business_date() THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'A close report cannot be prepared for a future business date.');
  END IF;
  v_outlet := bar_local.query_outlet(v_ctx, v_filters);
  SELECT o.cash_model INTO v_cash_model
    FROM bar_local.outlets o
   WHERE o.id = v_outlet AND o.business_id = v_ctx.business_id;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('OUTLET_NOT_FOUND', 'The selected close report outlet is not available in this local business.');
  END IF;
  SELECT COALESCE(NULLIF(s.value #>> '{}',''), 'Africa/Gaborone')
    INTO v_timezone FROM bar_local.settings s WHERE s.key='timezone';
  v_timezone := COALESCE(v_timezone, 'Africa/Gaborone');
  SELECT COALESCE(commit_sequence,0) INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of := to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope := jsonb_build_object('business_id',v_ctx.business_id,'outlet_id',v_outlet,
    'actor_staff_id',v_ctx.staff_id,'role',v_ctx.role,'device_id',v_ctx.device_id);
  -- Stable report identity is business/outlet/date; the global commit watermark
  -- identifies the exact snapshot exported from that report.
  v_report_id := md5(v_ctx.business_id::text || ':' || v_outlet::text || ':' || v_date::text);

  SELECT count(*)::integer INTO v_sale_count
    FROM bar_local.sales s
   WHERE s.business_id=v_ctx.business_id AND s.outlet_id=v_outlet
              AND s.business_date = v_date;
  SELECT count(*)::integer INTO v_cashup_count
    FROM bar_local.cashups c JOIN bar_local.shifts sh ON sh.id=c.shift_id
   WHERE c.business_id=v_ctx.business_id AND c.outlet_id=v_outlet AND sh.business_date=v_date;
  SELECT count(*)::integer INTO v_period_count
    FROM bar_local.drawer_periods p
   WHERE p.business_id=v_ctx.business_id AND p.outlet_id=v_outlet AND p.business_date=v_date;
  SELECT count(*)::integer INTO v_unknown_drawer_boundary
    FROM bar_local.drawer_periods p
   WHERE p.business_id=v_ctx.business_id AND p.outlet_id=v_outlet AND p.business_date=v_date
     AND p.status='rejected'
     AND (p.rejected_recount_cash_cutoff_at IS NULL OR p.rejected_recount_cash_cutoff_at<p.opened_at);
  SELECT count(*)::integer INTO v_movement_count
    FROM bar_local.cash_movements cm JOIN bar_local.shifts sh
      ON sh.id=cm.shift_id AND sh.business_id=cm.business_id AND sh.outlet_id=cm.outlet_id
   WHERE cm.business_id=v_ctx.business_id AND cm.outlet_id=v_outlet AND cm.type<>'count'
     AND sh.business_date=v_date;
  SELECT count(*)::integer INTO v_open_shifts
    FROM bar_local.shifts sh
   WHERE sh.business_id=v_ctx.business_id AND sh.outlet_id=v_outlet
     AND sh.business_date=v_date AND sh.status='open';
  SELECT count(*)::integer INTO v_open_tabs
    FROM bar_local.tabs t
   WHERE t.business_id=v_ctx.business_id AND t.outlet_id=v_outlet AND t.status='open';

  SELECT count(*)::integer INTO v_pending_reviews FROM (
    SELECT c.id
      FROM bar_local.cashups c JOIN bar_local.shifts sh ON sh.id=c.shift_id
     WHERE c.business_id=v_ctx.business_id AND c.outlet_id=v_outlet AND sh.business_date=v_date
       AND (c.status <> 'approved' OR c.reviewed_by IS NULL OR c.reviewed_by=c.submitted_by)
    UNION ALL
    SELECT p.id
      FROM bar_local.drawer_periods p
     WHERE p.business_id=v_ctx.business_id AND p.outlet_id=v_outlet AND p.business_date=v_date
       AND (p.status <> 'approved' OR p.reviewed_by IS NULL OR p.reviewed_by=COALESCE(p.submitted_by,p.opened_by))
  ) pending;

  SELECT count(*)::integer INTO v_missing_cashups
    FROM bar_local.shifts sh
   WHERE v_cash_model IN ('personal','personal_bank')
     AND sh.business_id=v_ctx.business_id AND sh.outlet_id=v_outlet
     AND sh.business_date=v_date AND sh.status='closed'
     AND EXISTS (SELECT 1 FROM bar_local.sales s WHERE s.shift_id=sh.id AND s.total>0)
     AND NOT EXISTS (SELECT 1 FROM bar_local.cashups c WHERE c.shift_id=sh.id);

  IF v_cash_model='shared_drawer' THEN
    SELECT count(*)::integer INTO v_unallocated_cash FROM (
      SELECT st.id
        FROM bar_local.sale_tenders st JOIN bar_local.sales s ON s.id=st.sale_id
       WHERE s.business_id=v_ctx.business_id AND s.outlet_id=v_outlet AND st.method='cash'
         AND st.drawer_period_id IS NULL AND s.business_date = v_date
      UNION ALL
      SELECT cm.id FROM bar_local.cash_movements cm
       WHERE cm.business_id=v_ctx.business_id AND cm.outlet_id=v_outlet
         AND cm.type <> 'count' AND cm.drawer_period_id IS NULL
         AND EXISTS (SELECT 1 FROM bar_local.shifts sh
                      WHERE sh.id=cm.shift_id AND sh.business_id=cm.business_id
                        AND sh.outlet_id=cm.outlet_id AND sh.business_date=v_date)
    ) unallocated;
  END IF;

  SELECT count(*)::integer INTO v_unposted_sales
    FROM bar_local.sales s
   WHERE s.business_id=v_ctx.business_id AND s.outlet_id=v_outlet
     AND s.business_date = v_date
     AND NOT EXISTS (SELECT 1 FROM bar_local.journal_entries j
                      WHERE j.business_id=v_ctx.business_id
                        AND j.source_type IN ('pos.sale','sale','sale.return','sale.void')
                        AND j.source_id=s.id);

  SELECT COALESCE(sum(t.amount) FILTER (WHERE t.method='card'),0),
         COALESCE(sum(t.amount) FILTER (WHERE t.method='mobile_money'),0),
         count(*) FILTER (WHERE t.method IN ('card','mobile_money'))::integer
    INTO v_expected_card,v_expected_mobile,v_external_tender_count
    FROM bar_local.sale_tenders t JOIN bar_local.sales s ON s.id=t.sale_id
   WHERE s.business_id=v_ctx.business_id AND s.outlet_id=v_outlet
     AND s.business_date=v_date;
  SELECT CASE WHEN count(*) FILTER (WHERE c.id IS NULL OR c.counted_card IS NULL)>0 THEN NULL
              ELSE COALESCE(sum(c.counted_card),0) END,
         COALESCE(bool_and(c.id IS NOT NULL AND c.counted_card IS NOT NULL),false)
    INTO v_counted_card,v_card_count_complete
    FROM bar_local.shifts sh
    LEFT JOIN bar_local.cashups c ON c.shift_id=sh.id AND c.business_id=sh.business_id AND c.outlet_id=sh.outlet_id
   WHERE sh.business_id=v_ctx.business_id AND sh.outlet_id=v_outlet AND sh.business_date=v_date;
  IF v_card_count_complete THEN v_card_difference:=v_counted_card-v_expected_card; END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'sale_id',x.id,'receipt_series',x.receipt_series,'receipt_number',x.receipt_number::text,
      'original_sale_id',x.original_sale_id,'business_date',x.business_date,
      'activity_at',x.created_at,'status',x.status,'shift_id',x.shift_id,
      'staff_id',x.actor_staff_id,'staff_name',x.staff_name,'operation_id',x.operation_id,
      'subtotal',x.subtotal::text,'discount',x.discount_amount::text,'tax',x.tax::text,
      'tip',x.tip::text,'total',x.total::text,'tenders',x.tenders,'journal_entries',x.journals,
      'note',x.note,'journal_state',CASE WHEN jsonb_array_length(x.journals)>0 THEN 'posted' ELSE 'not_posted' END
    ) ORDER BY x.created_at,x.id),'[]'::jsonb)
    INTO v_sales
    FROM (
      SELECT s.id,s.receipt_series,s.receipt_number,s.original_sale_id,s.business_date,s.created_at,
             s.status,s.shift_id,s.actor_staff_id,st.display_name AS staff_name,s.operation_id,s.note,
             s.subtotal,s.tax,s.tip,s.total,
             COALESCE((SELECT sum(sl.line_discount) FROM bar_local.sale_lines sl WHERE sl.sale_id=s.id),s.discount) AS discount_amount,
             COALESCE((SELECT jsonb_agg(jsonb_build_object('method',t.method,'amount',t.amount::text,
                        'drawer_period_id',t.drawer_period_id,'operation_id',t.operation_id)
                        ORDER BY t.id) FROM bar_local.sale_tenders t WHERE t.sale_id=s.id),'[]'::jsonb) AS tenders,
             COALESCE((SELECT jsonb_agg(jsonb_build_object('journal_entry_id',j.id,
                        'entry_date',j.entry_date,'source_type',j.source_type,'operation_id',j.operation_id)
                        ORDER BY j.entry_date,j.id)
                        FROM bar_local.journal_entries j
                       WHERE j.business_id=v_ctx.business_id
                         AND j.source_type IN ('pos.sale','sale','sale.return','sale.void')
                         AND j.source_id=s.id),'[]'::jsonb) AS journals
        FROM bar_local.sales s
        LEFT JOIN bar_local.staff st ON st.id=s.actor_staff_id AND st.business_id=s.business_id
       WHERE s.business_id=v_ctx.business_id AND s.outlet_id=v_outlet
         AND s.business_date = v_date
    ) x;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('method',q.method,'amount',q.amount::text,'entry_count',q.entry_count)
                    ORDER BY q.method),'[]'::jsonb)
    INTO v_tenders
    FROM (SELECT t.method,sum(t.amount) AS amount,count(*)::integer AS entry_count
            FROM bar_local.sale_tenders t JOIN bar_local.sales s ON s.id=t.sale_id
           WHERE s.business_id=v_ctx.business_id AND s.outlet_id=v_outlet
             AND s.business_date = v_date
           GROUP BY t.method) q;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'cashup_id',q.id,'shift_id',q.shift_id,'staff_id',q.submitted_by,'staff_name',q.staff_name,
      'shift_status',q.shift_status,'status',q.status,'submitted_at',q.submitted_at,
      'operation_id',q.operation_id,'review_operation_id',q.review_operation_id,
      'expected_cash',q.expected_cash::text,'counted_cash',q.counted_cash::text,
      'variance',q.variance::text,'counted_card',q.counted_card::text,
      'reviewed_by',q.reviewed_by,'reviewer_name',q.reviewer_name,'reviewed_at',q.reviewed_at,
      'independent_review',q.reviewed_by IS NOT NULL AND q.reviewed_by<>q.submitted_by,
      'decision_reason',q.decision_reason
    ) ORDER BY q.submitted_at,q.id),'[]'::jsonb)
    INTO v_cashups
    FROM (
      SELECT c.*,sh.status AS shift_status,sh.business_date,submitter.display_name AS staff_name,
             reviewer.display_name AS reviewer_name
        FROM bar_local.cashups c
        JOIN bar_local.shifts sh ON sh.id=c.shift_id AND sh.business_id=c.business_id AND sh.outlet_id=c.outlet_id
        LEFT JOIN bar_local.staff submitter ON submitter.id=c.submitted_by AND submitter.business_id=c.business_id
        LEFT JOIN bar_local.staff reviewer ON reviewer.id=c.reviewed_by AND reviewer.business_id=c.business_id
       WHERE c.business_id=v_ctx.business_id AND c.outlet_id=v_outlet AND sh.business_date=v_date
    ) q;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'period_id',q.id,'business_date',q.business_date,'status',q.status,'version',q.version,
      'opened_at',q.opened_at,'opened_by',q.opened_by,'opened_by_name',q.opened_by_name,
      'opening_float',q.opening_float::text,'expected_cash',q.expected_cash::text,
      'counted_cash',q.counted_cash::text,'variance',q.variance::text,
      'submitted_at',q.submitted_at,'submitted_by',q.submitted_by,
      'reviewed_at',q.reviewed_at,'reviewed_by',q.reviewed_by,'reviewer_name',q.reviewer_name,
      'review_operation_id',q.review_operation_id,
      'independent_review',q.reviewed_by IS NOT NULL AND q.reviewed_by<>COALESCE(q.submitted_by,q.opened_by),
      'counts',q.counts,'cash_movements',q.cash_movements,'drawer_movements',q.drawer_movements
    ) ORDER BY q.opened_at,q.id),'[]'::jsonb)
    INTO v_periods
    FROM (
      SELECT p.*,opened.display_name AS opened_by_name,reviewer.display_name AS reviewer_name,
             CASE WHEN p.status='rejected'
                       AND (p.rejected_recount_cash_cutoff_at IS NULL OR p.rejected_recount_cash_cutoff_at<p.opened_at)
                    THEN NULL
                  ELSE COALESCE(p.expected_cash,bar_local.drawer_expected_cash(p.id)) END AS expected_cash,
             CASE WHEN p.counted_cash IS NULL OR (p.status='rejected'
                       AND (p.rejected_recount_cash_cutoff_at IS NULL OR p.rejected_recount_cash_cutoff_at<p.opened_at))
                    THEN NULL
                  WHEN COALESCE(p.expected_cash,bar_local.drawer_expected_cash(p.id)) IS NULL THEN NULL
                  ELSE p.counted_cash-COALESCE(p.expected_cash,bar_local.drawer_expected_cash(p.id)) END AS variance,
             COALESCE((SELECT jsonb_agg(jsonb_build_object('id',dc.id,'count_type',dc.count_type,
                        'counted_cash',dc.counted_cash::text,'operator_staff_id',dc.operator_staff_id,
                        'actor_staff_id',dc.actor_staff_id,'operation_id',dc.operation_id,'created_at',dc.created_at)
                        ORDER BY dc.created_at,dc.id)
                        FROM bar_local.drawer_counts dc WHERE dc.period_id=p.id),'[]'::jsonb) AS counts,
             COALESCE((SELECT jsonb_agg(jsonb_build_object('id',cm.id,'type',cm.type,'amount',cm.amount::text,
                        'shift_id',cm.shift_id,'operation_id',cm.operation_id,'created_at',cm.created_at,
                        'journal_entries',COALESCE((SELECT jsonb_agg(jsonb_build_object('journal_entry_id',j.id,
                          'source_type',j.source_type,'entry_date',j.entry_date) ORDER BY j.entry_date,j.id)
                          FROM bar_local.journal_entries j WHERE j.business_id=cm.business_id AND j.operation_id=cm.operation_id),'[]'::jsonb))
                        ORDER BY cm.created_at,cm.id)
                        FROM bar_local.cash_movements cm WHERE cm.drawer_period_id=p.id),'[]'::jsonb) AS cash_movements,
             COALESCE((SELECT jsonb_agg(jsonb_build_object('id',dm.id,'movement_type',dm.movement_type,
                        'amount',dm.amount::text,'operator_staff_id',dm.operator_staff_id,
                        'actor_staff_id',dm.actor_staff_id,'operation_id',dm.operation_id,'created_at',dm.created_at,
                        'journal_entries',COALESCE((SELECT jsonb_agg(jsonb_build_object('journal_entry_id',j.id,
                          'source_type',j.source_type,'entry_date',j.entry_date) ORDER BY j.entry_date,j.id)
                          FROM bar_local.journal_entries j WHERE j.business_id=dm.business_id AND j.operation_id=dm.operation_id),'[]'::jsonb))
                        ORDER BY dm.created_at,dm.id)
                        FROM bar_local.drawer_movements dm WHERE dm.period_id=p.id),'[]'::jsonb) AS drawer_movements
        FROM bar_local.drawer_periods p
        LEFT JOIN bar_local.staff opened ON opened.id=p.opened_by AND opened.business_id=p.business_id
        LEFT JOIN bar_local.staff reviewer ON reviewer.id=p.reviewed_by AND reviewer.business_id=p.business_id
       WHERE p.business_id=v_ctx.business_id AND p.outlet_id=v_outlet AND p.business_date=v_date
    ) q;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'movement_id',cm.id,'type',cm.type,'amount',cm.amount::text,'reason',cm.reason,
      'shift_id',cm.shift_id,'drawer_period_id',cm.drawer_period_id,
      'operation_id',cm.operation_id,'created_at',cm.created_at,
      'journal_entries',COALESCE((SELECT jsonb_agg(jsonb_build_object('journal_entry_id',j.id,
        'source_type',j.source_type,'entry_date',j.entry_date) ORDER BY j.entry_date,j.id)
        FROM bar_local.journal_entries j WHERE j.business_id=cm.business_id AND j.operation_id=cm.operation_id),'[]'::jsonb)
    ) ORDER BY cm.created_at,cm.id),'[]'::jsonb)
    INTO v_movements
    FROM bar_local.cash_movements cm
   WHERE cm.business_id=v_ctx.business_id AND cm.outlet_id=v_outlet AND cm.type<>'count'
     AND EXISTS (SELECT 1 FROM bar_local.shifts sh
                  WHERE sh.id=cm.shift_id AND sh.business_id=cm.business_id
                    AND sh.outlet_id=cm.outlet_id AND sh.business_date=v_date);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'tab_id',t.id,'table_label',t.table_label,'owner_staff_id',t.owner_staff_id,
      'owner_name',s.display_name,'opened_at',t.opened_at,'version',t.version,
      'operation_id',t.operation_id,
      'open_balance',COALESCE((SELECT sum(tl.line_total) FROM bar_local.tab_lines tl
                                WHERE tl.tab_id=t.id AND tl.status='open'),0)::text
    ) ORDER BY t.opened_at,t.id),'[]'::jsonb)
    INTO v_tabs
    FROM bar_local.tabs t
    LEFT JOIN bar_local.staff s ON s.id=t.owner_staff_id AND s.business_id=t.business_id
   WHERE t.business_id=v_ctx.business_id AND t.outlet_id=v_outlet AND t.status='open';

  SELECT jsonb_build_object(
      'sales_count',v_sale_count,
      'gross_sales',COALESCE((SELECT sum(sl.line_subtotal)
                                FROM bar_local.sale_lines sl JOIN bar_local.sales ss ON ss.id=sl.sale_id
                               WHERE ss.business_id=v_ctx.business_id AND ss.outlet_id=v_outlet
                                 AND ss.business_date=v_date AND ss.total>0),0)::text,
      'net_item_subtotal',COALESCE(sum(s.subtotal),0)::text,
      'refunds_and_corrections',COALESCE(sum(s.total) FILTER (WHERE s.total<0),0)::text,
      'net_tendered',COALESCE(sum(s.total),0)::text,
      'discounts',COALESCE((SELECT sum(sl.line_discount) FROM bar_local.sale_lines sl
                             JOIN bar_local.sales ss ON ss.id=sl.sale_id
                            WHERE ss.business_id=v_ctx.business_id AND ss.outlet_id=v_outlet
                              AND ss.business_date=v_date),0)::text,
      'tax',COALESCE(sum(s.tax),0)::text,'tips',COALESCE(sum(s.tip),0)::text,
      'return_count',count(*) FILTER (WHERE s.total<0)::integer
    ) INTO v_totals
    FROM bar_local.sales s
   WHERE s.business_id=v_ctx.business_id AND s.outlet_id=v_outlet
     AND s.business_date=v_date;

  IF v_sale_count=0 AND v_cashup_count=0 AND v_period_count=0 AND v_movement_count=0
     AND v_unallocated_cash=0 AND v_open_shifts=0
     AND (v_date<>bar_local.current_business_date() OR v_open_tabs=0) THEN
    v_review_state := 'no_close_evidence';
  ELSIF v_pending_reviews=0 AND v_missing_cashups=0 AND v_open_shifts=0
        AND (v_date<>bar_local.current_business_date() OR v_open_tabs=0)
        AND v_unallocated_cash=0 AND v_unposted_sales=0 THEN
    v_review_state := 'manager_reviews_complete';
  ELSE
    v_review_state := 'pending_review_or_reconciliation';
  END IF;
  IF v_pending_reviews>0 THEN v_gaps:=v_gaps||jsonb_build_array('manager_review_pending_or_not_independent'); END IF;
  IF v_unknown_drawer_boundary>0 THEN v_gaps:=v_gaps||jsonb_build_array('rejected_drawer_original_cash_boundary_unavailable'); END IF;
  IF v_missing_cashups>0 THEN v_gaps:=v_gaps||jsonb_build_array('closed_personal_shifts_missing_cashup'); END IF;
  IF v_open_shifts>0 THEN v_gaps:=v_gaps||jsonb_build_array('shift_still_open'); END IF;
  IF v_open_tabs>0 AND v_date=bar_local.current_business_date() THEN
    v_gaps:=v_gaps||jsonb_build_array('open_tabs_remain');
  END IF;
  IF v_unallocated_cash>0 THEN v_gaps:=v_gaps||jsonb_build_array('shared_drawer_cash_unattributed'); END IF;
  IF v_unposted_sales>0 THEN v_gaps:=v_gaps||jsonb_build_array('pos_journal_entries_missing'); END IF;
  IF v_external_tender_count>0 OR COALESCE(v_counted_card,0)<>0 THEN
    v_gaps:=v_gaps||jsonb_build_array('external_card_mobile_settlement_unverified');
  END IF;

  v_data:=jsonb_build_object(
    'projection_complete',true,
    'report_id',v_report_id,'business_id',v_ctx.business_id,'outlet_id',v_outlet,
    'business_date',v_date,'business_timezone',v_timezone,'cash_model',v_cash_model,
    'snapshot_watermark',COALESCE(v_watermark,0),'as_of',v_as_of,
    'report_state',v_review_state,'manager_review_gaps',v_gaps,
    'unavailable_fields',
      (CASE WHEN v_unknown_drawer_boundary>0
        THEN jsonb_build_array('rejected_drawer_original_cash_boundary') ELSE '[]'::jsonb END)
      || (CASE WHEN v_external_tender_count>0 OR COALESCE(v_counted_card,0)<>0
        THEN jsonb_build_array('provider_settlement_acknowledgement','mobile_money_statement') ELSE '[]'::jsonb END),
    'totals',v_totals,'tenders',v_tenders,'sales',v_sales,
    'cashups',v_cashups,'drawer_periods',v_periods,'cash_movements',v_movements,
    'currently_open_tabs',v_tabs,
    'counts',jsonb_build_object('cashups',v_cashup_count,'drawer_periods',v_period_count,
      'cash_movements',v_movement_count,
      'drawer_original_boundaries_unavailable',v_unknown_drawer_boundary,
      'pending_manager_reviews',v_pending_reviews,'missing_personal_cashups',v_missing_cashups,
      'open_shifts',v_open_shifts,'currently_open_tabs',v_open_tabs,
      'unattributed_shared_cash',v_unallocated_cash,'sales_without_journal',v_unposted_sales),
    'external_settlement',jsonb_build_object(
      'status',CASE WHEN v_external_tender_count=0 AND COALESCE(v_counted_card,0)=0
        THEN 'no_external_tenders' ELSE 'unverified_external' END,
      'evidence_only',true,
      'expected_card',v_expected_card::text,
      'operator_counted_card',CASE WHEN v_counted_card IS NULL THEN NULL ELSE v_counted_card::text END,
      'card_difference',CASE WHEN v_card_difference IS NULL THEN NULL ELSE v_card_difference::text END,
      'expected_mobile_money',v_expected_mobile::text,'operator_counted_mobile_money',NULL,
      'external_tender_entry_count',v_external_tender_count,
      'provider_acknowledged',NULL,
      'note','Card and mobile-money totals are local tender records. Any card count is operator evidence only; no provider settlement acknowledgement or mobile-money statement is available in the local Bar database.'),
    'manager_approval_basis','Existing independent drawer-period and Till cash-up approvals; this query does not create a separate report approval.'
  );
  RETURN jsonb_build_object('data',v_data,'pagination',jsonb_build_object('next_cursor',NULL,'has_more',false),
    'snapshot_watermark',COALESCE(v_watermark,0),'scope',v_scope,'as_of',v_as_of,
    'complete',true,'unavailable','[]'::jsonb);
END;
$$;

ALTER FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) FROM PUBLIC,bar_local_runtime;

-- Preserve the existing report route and all preceding dispatcher wrappers.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_close_of_night_report;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_close_of_night_report(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_result jsonb;
  v_close jsonb;
  v_filters jsonb:=COALESCE(p_filters,'{}'::jsonb);
BEGIN
  v_result:=bar_local.query_dispatch_before_close_of_night_report(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  IF p_query IS DISTINCT FROM 'reports.cashup' THEN
    RETURN v_result;
  END IF;
  -- The established cash-up query supports ranges and optional shift filters.
  -- Attach this close snapshot only to an exact one-day outlet report so the
  -- existing range contract keeps its original behavior.
  IF jsonb_typeof(v_filters) IS DISTINCT FROM 'object' THEN
    RETURN v_result;
  END IF;
  IF v_filters->>'from' IS NULL OR v_filters->>'to' IS NULL
     OR v_filters->>'from' IS DISTINCT FROM v_filters->>'to'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_filters) AS k(key)
                 WHERE k.key NOT IN ('outlet_id','from','to')) THEN
    RETURN v_result;
  END IF;
  v_close:=bar_local.close_of_night_report(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,v_filters);
  RETURN jsonb_set(v_result,'{data,close_of_night}',v_close->'data',true);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
