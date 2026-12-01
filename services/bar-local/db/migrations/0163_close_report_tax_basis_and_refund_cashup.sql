-- Version the local close-report projection so its gross and discount figures
-- come from immutable customer-price snapshots. Keep old manager approvals as
-- evidence, but do not let them approve this changed projection.
-- Also require personal cash-up evidence for any financial record on a closed
-- shift, including refund- or void-only shifts.

ALTER FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb)
  RENAME TO close_of_night_report_before_tax_basis;
REVOKE ALL ON FUNCTION bar_local.close_of_night_report_before_tax_basis(text,uuid,uuid,bigint,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.close_of_night_report(
  p_token_hash text,
  p_device_id uuid,
  p_authority_id uuid,
  p_authority_epoch bigint,
  p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_result jsonb;
  v_data jsonb;
  v_totals jsonb;
  v_unavailable jsonb;
  v_gaps jsonb;
  v_sales jsonb:='[]'::jsonb;
  v_sale_row jsonb;
  v_sale_gross_discount numeric(14,2);
  v_sale_discount_unavailable boolean;
  v_business_id uuid;
  v_outlet_id uuid;
  v_business_date date;
  v_report_id text;
  v_gross_sales numeric(14,2):=0;
  v_gross_discounts numeric(14,2):=0;
  v_missing_gross_lines integer:=0;
  v_missing_discount_lines integer:=0;
  v_missing_personal_cashups integer:=0;
  v_basis_unavailable boolean:=false;
  v_hash text;
  v_approval_row bar_local.close_report_approvals%ROWTYPE;
  v_approval jsonb;
  v_approval_status text;
BEGIN
  v_result:=bar_local.close_of_night_report_before_tax_basis(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_filters);
  v_data:=v_result->'data';
  IF jsonb_typeof(v_data) IS DISTINCT FROM 'object'
     OR v_data->>'projection_complete' IS DISTINCT FROM 'true'
     OR v_data->>'business_id' IS NULL
     OR v_data->>'outlet_id' IS NULL
     OR v_data->>'business_date' IS NULL
     OR jsonb_typeof(v_data->'totals') IS DISTINCT FROM 'object' THEN
    PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
      'The local close report is incomplete. Refresh the authenticated report before reviewing it.');
  END IF;
  v_business_id:=(v_data->>'business_id')::uuid;
  v_outlet_id:=(v_data->>'outlet_id')::uuid;
  v_business_date:=(v_data->>'business_date')::date;

  -- Keep the report identity stable for the new content schema while making
  -- earlier approvals visibly historical and re-approvable without changing
  -- or deleting their immutable rows.
  v_report_id:=md5(v_business_id::text||':'||v_outlet_id::text||':'||v_business_date::text||':close-v2');

  SELECT count(*) FILTER (WHERE s.original_sale_id IS NULL AND (
           s.tax_mode NOT IN ('exclusive','inclusive')
           OR (s.tax_mode='inclusive' AND COALESCE(s.tax_config_version,0)<1)
           OR sl.id IS NULL OR sl.tax_included IS NULL OR sl.gross_subtotal IS NULL
           OR sl.tax_included IS DISTINCT FROM (s.tax_mode='inclusive')
           OR (sl.tax_included AND COALESCE(sl.tax_config_version,0)<1))),
         COALESCE(sum(sl.gross_subtotal) FILTER (WHERE s.original_sale_id IS NULL),0)::numeric(14,2)
    INTO v_missing_gross_lines,v_gross_sales
    FROM bar_local.sales s
    LEFT JOIN bar_local.sale_lines sl ON sl.sale_id=s.id
   WHERE s.business_id=v_business_id AND s.outlet_id=v_outlet_id
     AND s.business_date=v_business_date;
  SELECT count(*) FILTER (WHERE sl.id IS NULL OR sl.tax_included IS NULL
           OR s.tax_mode NOT IN ('exclusive','inclusive')
           OR (s.tax_mode='inclusive' AND COALESCE(s.tax_config_version,0)<1)
           OR sl.tax_included IS DISTINCT FROM (s.tax_mode='inclusive')
           OR sl.gross_discount IS NULL
           OR (sl.tax_included AND COALESCE(sl.tax_config_version,0)<1)),
         COALESCE(sum(sl.gross_discount),0)::numeric(14,2)
    INTO v_missing_discount_lines,v_gross_discounts
    FROM bar_local.sales s
    LEFT JOIN bar_local.sale_lines sl ON sl.sale_id=s.id
   WHERE s.business_id=v_business_id AND s.outlet_id=v_outlet_id
     AND s.business_date=v_business_date
     AND (s.total<>0 OR s.discount<>0 OR EXISTS (SELECT 1 FROM bar_local.sale_lines sx WHERE sx.sale_id=s.id));

  SELECT count(*)::integer INTO v_missing_personal_cashups
    FROM bar_local.shifts sh
    JOIN bar_local.outlets o ON o.id=sh.outlet_id AND o.business_id=sh.business_id
   WHERE sh.business_id=v_business_id AND sh.outlet_id=v_outlet_id
     AND sh.business_date=v_business_date AND sh.status='closed'
     AND o.cash_model IN ('personal','personal_bank')
     AND EXISTS (SELECT 1 FROM bar_local.sales s WHERE s.shift_id=sh.id)
     AND NOT EXISTS (SELECT 1 FROM bar_local.cashups c WHERE c.shift_id=sh.id);

  v_basis_unavailable:=v_missing_gross_lines>0 OR v_missing_discount_lines>0;
  v_totals:=v_data->'totals';
  v_totals:=v_totals||jsonb_build_object(
    'gross_sales',CASE WHEN v_missing_gross_lines=0 THEN to_jsonb(v_gross_sales::text) ELSE 'null'::jsonb END,
    'discounts',CASE WHEN v_missing_discount_lines=0 THEN to_jsonb(v_gross_discounts::text) ELSE 'null'::jsonb END
  );
  FOR v_sale_row IN SELECT value FROM jsonb_array_elements(COALESCE(v_data->'sales','[]'::jsonb))
  LOOP
    SELECT COALESCE(sum(sl.gross_discount),0)::numeric(14,2),
           ((count(sl.id)=0 AND (s.total<>0 OR s.discount<>0))
             OR COALESCE(bool_or(sl.id IS NOT NULL AND (
               s.tax_mode NOT IN ('exclusive','inclusive')
               OR (s.tax_mode='inclusive' AND COALESCE(s.tax_config_version,0)<1)
               OR sl.tax_included IS NULL
               OR sl.tax_included IS DISTINCT FROM (s.tax_mode='inclusive')
               OR sl.gross_discount IS NULL
               OR (sl.tax_included AND COALESCE(sl.tax_config_version,0)<1)
             )),false))
      INTO v_sale_gross_discount,v_sale_discount_unavailable
      FROM bar_local.sales s
      LEFT JOIN bar_local.sale_lines sl ON sl.sale_id=s.id
     WHERE s.id=(v_sale_row->>'sale_id')::uuid
       AND s.business_id=v_business_id AND s.outlet_id=v_outlet_id
       AND s.business_date=v_business_date
     GROUP BY s.total,s.discount,s.tax_mode,s.tax_config_version;
    IF v_sale_discount_unavailable IS NULL THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A sale in the close report is outside the authenticated outlet/date snapshot. Refresh before reviewing it.');
    END IF;
    IF v_sale_discount_unavailable THEN
      v_sale_row:=v_sale_row||jsonb_build_object('discount',NULL,'discount_basis_status','unavailable');
    ELSE
      v_sale_row:=v_sale_row||jsonb_build_object('discount',v_sale_gross_discount::text,
        'discount_basis_status','verified_customer_price');
    END IF;
    v_sales:=v_sales||jsonb_build_array(v_sale_row);
  END LOOP;
  v_data:=jsonb_set(v_data,'{sales}',v_sales,true);
  v_data:=jsonb_set(v_data,'{report_id}',to_jsonb(v_report_id),true);
  v_data:=jsonb_set(v_data,'{report_schema_version}',to_jsonb(2),true);
  v_data:=jsonb_set(v_data,'{totals}',v_totals,true);
  v_data:=jsonb_set(v_data,'{counts,missing_personal_cashups}',to_jsonb(v_missing_personal_cashups),true);
  v_data:=jsonb_set(v_data,'{counts,unverified_price_snapshot_fields}',
    to_jsonb(v_missing_gross_lines+v_missing_discount_lines),true);

  SELECT COALESCE(jsonb_agg(x.value ORDER BY x.ordinality),'[]'::jsonb)
    INTO v_gaps
    FROM jsonb_array_elements_text(COALESCE(v_data->'manager_review_gaps','[]'::jsonb))
      WITH ORDINALITY AS x(value,ordinality)
   WHERE x.value NOT IN ('closed_personal_shifts_missing_cashup','tax_price_basis_unavailable');
  IF v_missing_personal_cashups>0 THEN
    v_gaps:=v_gaps||jsonb_build_array('closed_personal_shifts_missing_cashup');
  END IF;
  IF v_basis_unavailable THEN
    v_gaps:=v_gaps||jsonb_build_array('tax_price_basis_unavailable');
  END IF;
  v_data:=jsonb_set(v_data,'{manager_review_gaps}',v_gaps,true);

  v_unavailable:=COALESCE(v_data->'unavailable_fields','[]'::jsonb);
  IF v_missing_gross_lines>0 AND NOT (v_unavailable ? 'gross_sales_price_basis') THEN
    v_unavailable:=v_unavailable||jsonb_build_array('gross_sales_price_basis');
  END IF;
  IF v_missing_discount_lines>0 AND NOT (v_unavailable ? 'customer_price_discount_basis') THEN
    v_unavailable:=v_unavailable||jsonb_build_array('customer_price_discount_basis');
  END IF;
  v_data:=jsonb_set(v_data,'{unavailable_fields}',v_unavailable,true);

  IF v_missing_personal_cashups>0 OR v_basis_unavailable THEN
    v_data:=jsonb_set(v_data,'{report_state}',to_jsonb('pending_review_or_reconciliation'::text),true);
  END IF;

  -- Content identity and approval status are recomputed after correcting every
  -- exported field. Old approvals remain immutable under the prior report ID.
  v_data:=v_data-'content_sha256'-'report_approval';
  v_hash:=bar_local.close_report_content_sha256(v_data);
  SELECT * INTO v_approval_row
    FROM bar_local.close_report_approvals a
   WHERE a.business_id=v_business_id AND a.outlet_id=v_outlet_id
     AND a.business_date=v_business_date AND a.report_id=v_report_id
   ORDER BY a.commit_sequence DESC,a.id DESC LIMIT 1;
  IF NOT FOUND THEN
    v_approval_status:='unsigned';
    v_approval:=jsonb_build_object(
      'status',v_approval_status,'report_id',v_report_id,'business_id',v_business_id,
      'outlet_id',v_outlet_id,'business_date',v_business_date,
      'snapshot_watermark',(v_data->>'snapshot_watermark')::bigint,'content_sha256',v_hash,
      'actor_staff_id',NULL,'approved_by_staff_id',NULL,'approved_at',NULL,
      'operation_id',NULL,'commit_sequence',NULL,'external_settlement_acknowledged',false,
      'note',NULL,'cryptographic_signature',false
    );
  ELSE
    v_approval_status:=CASE
      WHEN v_approval_row.content_sha256=v_hash
       AND v_approval_row.commit_sequence=(v_data->>'snapshot_watermark')::bigint
        THEN 'manager_approved' ELSE 'stale' END;
    v_approval:=jsonb_build_object(
      'status',v_approval_status,'report_id',v_report_id,'business_id',v_business_id,
      'outlet_id',v_outlet_id,'business_date',v_business_date,
      'snapshot_watermark',v_approval_row.snapshot_watermark,'content_sha256',v_approval_row.content_sha256,
      'actor_staff_id',v_approval_row.actor_staff_id,'approved_by_staff_id',v_approval_row.approved_by_staff_id,
      'approval_id',v_approval_row.approval_id,'approved_at',v_approval_row.approved_at,
      'operation_id',v_approval_row.operation_id,'commit_sequence',v_approval_row.commit_sequence,
      'external_settlement_acknowledged',v_approval_row.external_settlement_acknowledged,
      'note',v_approval_row.note,'cryptographic_signature',false
    );
  END IF;
  v_data:=v_data||jsonb_build_object('content_sha256',v_hash,'report_approval',v_approval);
  RETURN jsonb_set(v_result,'{data}',v_data,true);
END;
$$;
ALTER FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) FROM PUBLIC,bar_local_runtime;

-- Preserve every later query wrapper (including saved-tab quotes) and replace
-- only the one-day close projection with this corrected, hashed report.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_close_report_tax_basis;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_close_report_tax_basis(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,
  p_device_id uuid,
  p_authority_id uuid,
  p_authority_epoch bigint,
  p_query text,
  p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_result jsonb;
  v_close jsonb;
  v_filters jsonb:=COALESCE(p_filters,'{}'::jsonb);
BEGIN
  v_result:=bar_local.query_dispatch_before_close_report_tax_basis(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  IF p_query IS DISTINCT FROM 'reports.cashup'
     OR jsonb_typeof(v_filters) IS DISTINCT FROM 'object'
     OR v_filters->>'from' IS NULL
     OR v_filters->>'to' IS NULL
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
