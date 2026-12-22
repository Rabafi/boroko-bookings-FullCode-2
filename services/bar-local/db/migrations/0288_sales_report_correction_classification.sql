-- Correct the certified report's classification while preserving the private
-- 0285 coverage delegate and its capability/scope checks. A partial return
-- marks the original sale returned, but its original value is still gross
-- sales. A void marks the original voided and writes linked negative rows;
-- exclude those rows from returns because the original is already excluded.
-- Post-close corrections leave the original intact and remain current-day
-- negative adjustments. No persisted financial records are rewritten.
CREATE OR REPLACE FUNCTION bar_local.query_reports_sales_controls_before_briefing_coverage(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_from date := COALESCE(NULLIF(v_filters->>'from', '')::date, bar_local.current_business_date() - 6);
  v_to date := COALESCE(NULLIF(v_filters->>'to', '')::date, bar_local.current_business_date());
  v_watermark bigint;
  v_scope jsonb;
  v_controls jsonb;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.reports');
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_scope := jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_ctx.outlet_id,
    'actor_staff_id', v_ctx.staff_id, 'role', v_ctx.role, 'device_id', v_ctx.device_id);

  WITH classified AS (
    SELECT s.id, s.total, s.discount, s.tax, s.tip,
           CASE
             WHEN s.status = 'voided' THEN 'void'
             WHEN s.total < 0 AND original.status = 'voided' THEN 'void_reversal'
             WHEN s.total < 0 THEN 'return'
             WHEN s.original_sale_id IS NULL AND s.status IN ('completed', 'returned') THEN 'sale'
             ELSE 'failed'
           END AS classification,
           EXISTS (SELECT 1 FROM bar_local.sale_tenders t WHERE t.sale_id = s.id
                    HAVING COALESCE(sum(t.amount), 0) = s.total) AS tender_envelope_complete
      FROM bar_local.sales s
      LEFT JOIN bar_local.sales original ON original.id = s.original_sale_id
     WHERE s.business_id = v_ctx.business_id AND s.outlet_id = v_ctx.outlet_id
       AND s.business_date >= v_from AND s.business_date <= v_to
  ), agg AS (
    SELECT
      COALESCE(sum(total) FILTER (WHERE classification = 'sale'), 0) AS gross_sales,
      COALESCE(sum(discount) FILTER (WHERE classification = 'sale'), 0) AS discounts,
      COALESCE(sum(tax) FILTER (WHERE classification = 'sale'), 0)
        - COALESCE(sum(abs(tax)) FILTER (WHERE classification = 'return'), 0) AS tax_total,
      COALESCE(sum(tip) FILTER (WHERE classification = 'sale'), 0)
        - COALESCE(sum(abs(tip)) FILTER (WHERE classification = 'return'), 0) AS tips,
      COALESCE(sum(abs(total)) FILTER (WHERE classification = 'return'), 0) AS returns,
      COALESCE(sum(total) FILTER (WHERE classification IN ('sale', 'return')), 0) AS net_recorded_sales,
      count(*) FILTER (WHERE classification = 'sale') AS completed_sale_count,
      count(*) FILTER (WHERE classification = 'return') AS return_count,
      count(*) FILTER (WHERE classification = 'void') AS void_count,
      count(*) FILTER (WHERE classification = 'cancelled') AS cancelled_count,
      count(*) FILTER (WHERE classification = 'pending') AS pending_count,
      count(*) FILTER (WHERE classification = 'failed') AS failed_manual_review_count,
      bool_and(tender_envelope_complete) FILTER (WHERE classification IN ('sale', 'return')) AS tender_complete
      FROM classified
  ), tenders AS (
    SELECT COALESCE(jsonb_object_agg(method, total), '{}'::jsonb) AS tender_totals
      FROM (
        SELECT t.method, round(sum(t.amount), 2) AS total
          FROM bar_local.sale_tenders t
          JOIN classified c ON c.id = t.sale_id
         WHERE c.classification IN ('sale', 'return') AND c.tender_envelope_complete
         GROUP BY t.method
      ) m
  )
  SELECT jsonb_build_object(
    'gross_sales', a.gross_sales,
    'discounts', a.discounts,
    'tax', a.tax_total,
    'tips', a.tips,
    'returns', a.returns,
    'net_recorded_sales', a.net_recorded_sales,
    'completed_sale_count', a.completed_sale_count,
    'return_count', a.return_count,
    'void_count', a.void_count,
    'cancelled_count', a.cancelled_count,
    'pending_count', a.pending_count,
    'failed_manual_review_count', a.failed_manual_review_count,
    'tender_totals', t.tender_totals,
    'average_completed_sale', CASE WHEN a.completed_sale_count > 0
      THEN round(a.gross_sales / a.completed_sale_count, 2) ELSE 0 END,
    'dataset_complete', true,
    'tender_complete', COALESCE(a.tender_complete, true),
    'item_complete', false,
    'from', v_from, 'to', v_to
  ) INTO v_controls FROM agg a CROSS JOIN tenders t;

  RETURN jsonb_build_object('data', v_controls,
    'pagination', jsonb_build_object('next_cursor', NULL, 'has_more', false),
    'snapshot_watermark', COALESCE(v_watermark, 0), 'scope', v_scope,
    'as_of', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'complete', true, 'unavailable', '[]'::jsonb);
END;
$$;
ALTER FUNCTION bar_local.query_reports_sales_controls_before_briefing_coverage(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_reports_sales_controls_before_briefing_coverage(text,uuid,uuid,bigint,jsonb) FROM PUBLIC,bar_local_runtime;
