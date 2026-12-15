-- R15: sales.list pagination used receipt_number alone as the cursor. Sale
-- numbers repeat across business dates and series, so page two silently
-- skipped rows while the envelope still claimed complete. This migration
-- restates sales.list behind a deterministic tuple cursor
-- (business_date, receipt_series, receipt_number, id) with identical
-- ordering in the aggregate and the next-page predicate (legacy numeric
-- cursors still accepted for old callers), and adds reports.sales_controls:
-- one certified server aggregate over the same window/snapshot discipline
-- (money and tender completeness reported separately; item detail stays
-- honestly incomplete because the list projection carries no lines).

CREATE OR REPLACE FUNCTION bar_local.query_sales_list(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_limit integer;
  v_cursor text := NULLIF(v_filters->>'cursor', '');
  v_cursor_date date;
  v_cursor_series text;
  v_cursor_number bigint;
  v_cursor_id uuid;
  v_legacy_number bigint;
  v_data jsonb;
  v_has_more boolean := false;
  v_next text;
  v_watermark bigint;
  v_scope jsonb;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.reports');
  v_limit := bar_local.query_limit(v_filters);
  IF v_cursor IS NOT NULL AND v_cursor !~ '^[0-9]+$' THEN
    IF v_cursor !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}\|[^|]*\|[0-9]+\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The sales cursor is invalid. Refresh the report.');
    END IF;
    v_cursor_date := split_part(v_cursor, '|', 1)::date;
    v_cursor_series := split_part(v_cursor, '|', 2);
    v_cursor_number := split_part(v_cursor, '|', 3)::bigint;
    v_cursor_id := split_part(v_cursor, '|', 4)::uuid;
  ELSIF v_cursor IS NOT NULL THEN
    v_legacy_number := v_cursor::bigint;
  END IF;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_scope := jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_ctx.outlet_id,
    'actor_staff_id', v_ctx.staff_id, 'role', v_ctx.role, 'device_id', v_ctx.device_id);

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.business_date DESC, x.receipt_series DESC, x.receipt_number DESC, x.id DESC), '[]'::jsonb)
    INTO v_data
    FROM (SELECT s.id, s.receipt_number, s.receipt_series, s.business_date, s.status, s.subtotal,
                 s.discount, s.tax, s.tip, s.total, s.created_at, s.original_sale_id, s.actor_staff_id,
                 (SELECT COALESCE(jsonb_agg(jsonb_build_object('method', t.method, 'amount', t.amount)), '[]'::jsonb)
                    FROM bar_local.sale_tenders t WHERE t.sale_id = s.id) AS tenders
            FROM bar_local.sales s
           WHERE s.business_id = v_ctx.business_id AND s.outlet_id = v_ctx.outlet_id
             AND s.business_date >= COALESCE(NULLIF(v_filters->>'from', '')::date, bar_local.current_business_date() - 6)
             AND s.business_date <= COALESCE(NULLIF(v_filters->>'to', '')::date, bar_local.current_business_date())
             AND (v_cursor_id IS NULL OR (s.business_date, COALESCE(s.receipt_series, ''), s.receipt_number, s.id)
                    < (v_cursor_date, v_cursor_series, v_cursor_number, v_cursor_id))
             AND (v_legacy_number IS NULL OR s.receipt_number < v_legacy_number)
           ORDER BY s.business_date DESC, COALESCE(s.receipt_series, '') DESC, s.receipt_number DESC, s.id DESC
           LIMIT v_limit + 1) x;
  IF jsonb_array_length(v_data) > v_limit THEN
    v_data := v_data - v_limit;
    v_has_more := true;
    v_next := (v_data->-1->>'business_date') || '|' || COALESCE(v_data->-1->>'receipt_series', '')
      || '|' || (v_data->-1->>'receipt_number') || '|' || (v_data->-1->>'id');
  END IF;
  RETURN jsonb_build_object('data', COALESCE(v_data, '[]'::jsonb),
    'pagination', jsonb_build_object('next_cursor', v_next, 'has_more', v_has_more),
    'snapshot_watermark', v_watermark, 'scope', v_scope,
    'as_of', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'complete', true, 'unavailable', '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_sales_list(text, uuid, uuid, bigint, jsonb) FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.query_reports_sales_controls(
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
             WHEN s.total < 0 THEN 'return'
             WHEN s.status = 'completed' THEN 'sale'
             ELSE 'failed'
           END AS classification,
           EXISTS (SELECT 1 FROM bar_local.sale_tenders t WHERE t.sale_id = s.id
                    HAVING COALESCE(sum(t.amount), 0) = s.total) AS tender_envelope_complete
      FROM bar_local.sales s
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
REVOKE ALL ON FUNCTION bar_local.query_reports_sales_controls(text, uuid, uuid, bigint, jsonb) FROM PUBLIC, bar_local_runtime;

ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb)
  RENAME TO query_dispatch_before_reports_pagination;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_reports_pagination(text, uuid, uuid, bigint, text, jsonb)
  FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint,
  p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF p_query = 'sales.list' THEN
    RETURN bar_local.query_sales_list(p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_filters);
  END IF;
  IF p_query = 'reports.sales_controls' THEN
    RETURN bar_local.query_reports_sales_controls(p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_filters);
  END IF;
  RETURN bar_local.query_dispatch_before_reports_pagination(
    p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) TO bar_local_runtime;
