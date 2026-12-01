-- Include the exact evidence for approved zero-tender comps in the existing
-- close-of-night snapshot. These comps intentionally have no automatic GL
-- journal; their frozen stock cost and honest ledger state remain visible.
ALTER FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb)
  RENAME TO close_of_night_report_before_sale_comp;
REVOKE ALL ON FUNCTION bar_local.close_of_night_report_before_sale_comp(text,uuid,uuid,bigint,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.close_of_night_report(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_result jsonb;
  v_data jsonb;
  v_sale jsonb;
  v_sales jsonb:='[]'::jsonb;
  v_comp_row record;
  v_comp jsonb;
  v_stock_movements jsonb;
  v_ledger_entries jsonb;
  v_sale_id uuid;
  v_operation_id uuid;
  v_comp_count integer:=0;
  v_comp_unposted_count integer:=0;
  v_missing_count integer:=0;
  v_exempt_count integer:=0;
  v_unposted integer:=0;
  v_uncosted_comp_count integer:=0;
  v_stock_movement_count integer;
  v_uncosted_movement_count integer;
  v_movement_cost numeric(14,2);
  v_recipe_cost numeric(14,2);
  v_stock_cost numeric(14,2);
  v_cost_complete boolean;
  v_cost_basis text;
  v_was_unposted boolean;
  v_reason text;
  v_menu_value numeric(14,2);
  v_approval_row bar_local.close_report_approvals%ROWTYPE;
  v_approval jsonb;
  v_approval_status text;
  v_gaps jsonb:='[]'::jsonb;
  v_gap text;
  v_counts jsonb;
  v_external_only boolean;
  v_hash text;
  v_report_id text;
BEGIN
  v_result:=bar_local.close_of_night_report_before_sale_comp(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_filters);
  v_data:=v_result->'data';
  IF jsonb_typeof(v_data) IS DISTINCT FROM 'object'
     OR v_data->>'projection_complete' IS DISTINCT FROM 'true'
     OR jsonb_typeof(v_data->'sales') IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_data->'counts') IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_data->'manager_review_gaps') IS DISTINCT FROM 'array' THEN
    RETURN v_result;
  END IF;

  v_report_id:=v_data->>'report_id';
  v_counts:=v_data->'counts';
  IF COALESCE(v_counts->>'sales_without_journal','') !~ '^(0|[1-9][0-9]{0,9})$' THEN
    PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
      'The close report could not verify the count of sales without ledger journals. Refresh before review.');
  END IF;
  v_unposted:=(v_counts->>'sales_without_journal')::integer;

  FOR v_sale IN SELECT value FROM jsonb_array_elements(v_data->'sales')
  LOOP
    IF COALESCE(v_sale->>'sale_id','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A close report sale has no valid identity. Refresh before relying on the report.');
    END IF;
    v_sale_id:=(v_sale->>'sale_id')::uuid;
    v_operation_id:=NULLIF(v_sale->>'operation_id','')::uuid;
    v_ledger_entries:=COALESCE(v_sale->'journal_entries','[]'::jsonb);
    IF jsonb_typeof(v_ledger_entries) IS DISTINCT FROM 'array' THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A sale journal projection is malformed. Refresh before relying on the report.');
    END IF;
    v_was_unposted:=jsonb_array_length(v_ledger_entries)=0;
    IF v_was_unposted THEN v_missing_count:=v_missing_count+1; END IF;

    v_comp:=NULL;
    SELECT c.id AS comp_id,c.sale_line_id AS comp_sale_line_id,c.product_id AS comp_product_id,
           c.operation_id AS comp_operation_id,c.actor_staff_id AS comp_actor_staff_id,
           c.approved_by_staff_id AS comp_approved_by_staff_id,c.reason AS comp_reason,
           c.menu_value_discount AS comp_menu_value_discount,c.tax_removed AS comp_tax_removed,
           c.tax_config_version AS comp_tax_config_version,c.created_at AS comp_created_at,
           sl.name_snapshot AS line_name,sl.quantity AS line_quantity,sl.recipe_cost AS line_recipe_cost,
           sl.gross_subtotal AS line_gross_subtotal,sl.gross_discount AS line_gross_discount,
           sl.line_discount AS line_discount,sl.line_tax AS line_tax,sl.line_total AS line_total,
           s.subtotal AS sale_subtotal,s.discount AS sale_discount,s.tax AS sale_tax,s.tip AS sale_tip,
           s.total AS sale_total,s.status AS sale_status,s.operation_id AS sale_operation_id,
           s.actor_staff_id AS sale_actor_staff_id,
           COALESCE(approver.display_name,'Unknown manager') AS approver_name,
           (SELECT count(*)::integer FROM bar_local.sale_lines all_lines
             WHERE all_lines.sale_id=s.id AND all_lines.operation_id=s.operation_id) AS sale_line_count,
           (SELECT count(*)::integer FROM bar_local.sale_tenders t
             WHERE t.sale_id=s.id AND t.business_id=s.business_id AND t.outlet_id=s.outlet_id) AS tender_count
      INTO v_comp_row
      FROM bar_local.sale_comps c
      JOIN bar_local.sales s ON s.id=c.sale_id AND s.business_id=c.business_id
       AND s.outlet_id=c.outlet_id AND s.operation_id=c.operation_id
      JOIN bar_local.sale_lines sl ON sl.id=c.sale_line_id AND sl.sale_id=s.id
       AND sl.operation_id=s.operation_id AND sl.product_id=c.product_id
      LEFT JOIN bar_local.staff approver ON approver.id=c.approved_by_staff_id
       AND approver.business_id=c.business_id
     WHERE c.sale_id=v_sale_id AND c.business_id=(v_data->>'business_id')::uuid
       AND c.outlet_id=(v_data->>'outlet_id')::uuid
       AND s.business_date=(v_data->>'business_date')::date;

    IF FOUND THEN
      IF v_comp_row.comp_operation_id IS DISTINCT FROM v_operation_id
         OR v_comp_row.sale_operation_id IS DISTINCT FROM v_operation_id
         OR v_comp_row.comp_actor_staff_id IS DISTINCT FROM v_comp_row.sale_actor_staff_id
         OR v_comp_row.comp_approved_by_staff_id IS NULL
         OR v_comp_row.comp_approved_by_staff_id=v_comp_row.comp_actor_staff_id
         OR v_comp_row.sale_line_count IS DISTINCT FROM 1 OR v_comp_row.tender_count IS DISTINCT FROM 0
         OR v_comp_row.sale_status IS DISTINCT FROM 'completed'
         OR v_comp_row.sale_subtotal IS DISTINCT FROM 0::numeric
         OR v_comp_row.sale_discount IS DISTINCT FROM v_comp_row.comp_menu_value_discount
         OR v_comp_row.sale_tax IS DISTINCT FROM 0::numeric OR v_comp_row.sale_tip IS DISTINCT FROM 0::numeric
         OR v_comp_row.sale_total IS DISTINCT FROM 0::numeric
         OR v_comp_row.line_tax IS DISTINCT FROM 0::numeric OR v_comp_row.line_total IS DISTINCT FROM 0::numeric
         OR v_comp_row.line_gross_subtotal IS DISTINCT FROM v_comp_row.comp_menu_value_discount
         OR v_comp_row.line_gross_discount IS DISTINCT FROM v_comp_row.comp_menu_value_discount
         OR v_comp_row.line_discount IS DISTINCT FROM v_comp_row.comp_menu_value_discount
         OR v_comp_row.comp_menu_value_discount<=0 OR v_comp_row.comp_tax_removed IS DISTINCT FROM true
         OR v_comp_row.comp_tax_config_version<1
         OR v_comp_row.comp_reason IS NULL OR length(btrim(v_comp_row.comp_reason))=0 THEN
        PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
          'A saved comp does not match its exact zero-tender sale line, independent approval or saved ledger totals. Refresh and reconcile it before close.');
      END IF;

      SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'stock_movement_id',movement.stock_movement_id,
          'product_id',movement.product_id,
          'quantity_delta',movement.movement_delta::text,
          'reason',movement.movement_reason,
          'unit_cost',CASE WHEN movement.unit_cost IS NULL THEN NULL ELSE movement.unit_cost::text END,
          'lot_events',COALESCE((
            SELECT jsonb_agg(jsonb_build_object('lot_id',event.lot_id,
              'event_kind',event.event_kind,'quantity_delta',event.event_delta_quantity::text,
              'linked_lot_id',event.linked_lot_id)
              ORDER BY event.lot_id,event.event_kind)
              FROM bar_local.sale_comp_lot_events event
             WHERE event.comp_id=movement.comp_id
               AND event.stock_movement_id=movement.stock_movement_id
               AND event.business_id=movement.business_id AND event.outlet_id=movement.outlet_id
          ),'[]'::jsonb)
        ) ORDER BY movement.stock_movement_id),'[]'::jsonb),
        count(*)::integer,count(*) FILTER(WHERE movement.unit_cost IS NULL)::integer,
        sum(abs(movement.movement_delta)*movement.unit_cost)
        INTO v_stock_movements,v_stock_movement_count,v_uncosted_movement_count,v_movement_cost
        FROM bar_local.sale_comp_stock_movements movement
       WHERE movement.comp_id=v_comp_row.comp_id AND movement.business_id=(v_data->>'business_id')::uuid
         AND movement.outlet_id=(v_data->>'outlet_id')::uuid
         AND movement.operation_id=v_operation_id;

      v_recipe_cost:=COALESCE(v_comp_row.line_recipe_cost,0);
      v_cost_complete:=(v_stock_movement_count>0 AND v_uncosted_movement_count=0)
        OR (v_stock_movement_count=0 AND v_recipe_cost>0);
      v_cost_basis:=CASE
        WHEN v_stock_movement_count>0 AND v_uncosted_movement_count=0 THEN 'frozen_stock_movements'
        WHEN v_stock_movement_count=0 AND v_recipe_cost>0 THEN 'frozen_recipe_snapshot'
        ELSE 'unavailable' END;
      v_stock_cost:=CASE
        WHEN v_stock_movement_count>0 AND v_uncosted_movement_count=0 THEN round(v_movement_cost,2)
        WHEN v_stock_movement_count=0 AND v_recipe_cost>0 THEN round(v_recipe_cost,2)
        ELSE NULL END;
      IF NOT v_cost_complete THEN v_uncosted_comp_count:=v_uncosted_comp_count+1; END IF;

      v_comp:=jsonb_build_object(
        'comp_id',v_comp_row.comp_id,'sale_line_id',v_comp_row.comp_sale_line_id,'product_id',v_comp_row.comp_product_id,
        'operation_id',v_comp_row.comp_operation_id,'name',v_comp_row.line_name,
        'quantity',v_comp_row.line_quantity::text,'reason',v_comp_row.comp_reason,
        'menu_value_discount',v_comp_row.comp_menu_value_discount::text,
        'tax_removed',v_comp_row.comp_tax_removed,'tax_config_version',v_comp_row.comp_tax_config_version,
        'created_at',v_comp_row.comp_created_at,'approved_by_staff_id',v_comp_row.comp_approved_by_staff_id,
        'approved_by_name',v_comp_row.approver_name,
        'stock_cost',CASE WHEN v_stock_cost IS NULL THEN NULL ELSE v_stock_cost::text END,
        'stock_cost_complete',v_cost_complete,'stock_cost_basis',v_cost_basis,
        'stock_movements',v_stock_movements,
        'stock_cost_posting',jsonb_build_object(
          'status','not_posted',
          'reason','No verified local stock-cost GL posting is linked to this comp; frozen cost is evidence for accounting review, not a posted COGS amount.',
          'journal_entries','[]'::jsonb
        )
      );
      v_comp_count:=v_comp_count+1;
      IF v_was_unposted THEN
        v_comp_unposted_count:=v_comp_unposted_count+1;
        IF v_cost_complete THEN v_exempt_count:=v_exempt_count+1; END IF;
      END IF;
      v_sale:=v_sale||jsonb_build_object('comp',v_comp);
    END IF;
    v_sales:=v_sales||jsonb_build_array(v_sale);
  END LOOP;

  IF v_missing_count<>v_unposted THEN
    PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
      'The close report sale list does not match its unposted-journal count. Refresh before approval.');
  END IF;
  IF v_exempt_count>v_unposted THEN
    PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
      'The comp count exceeds the close report journal gap count. Refresh before approval.');
  END IF;

  IF v_comp_count>0 THEN
    v_unposted:=v_unposted-v_exempt_count;
    v_data:=jsonb_set(v_data,'{sales}',v_sales,true);
    v_counts:=v_counts||jsonb_build_object('sales_without_journal',v_unposted);
    v_counts:=v_counts||jsonb_build_object('comps_without_journal',v_comp_unposted_count);
    v_data:=jsonb_set(v_data,'{counts}',v_counts,true);
    IF v_unposted=0 THEN
      SELECT COALESCE(jsonb_agg(value),'[]'::jsonb) INTO v_gaps
        FROM jsonb_array_elements_text(v_data->'manager_review_gaps') AS gap(value)
       WHERE value<>'pos_journal_entries_missing';
      IF v_uncosted_comp_count>0 THEN
        v_gaps:=v_gaps||jsonb_build_array('comp_stock_cost_evidence_unavailable');
      END IF;
      v_data:=jsonb_set(v_data,'{manager_review_gaps}',v_gaps,true);
      v_external_only:=NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(v_gaps) AS gap(value)
         WHERE value<>'external_card_mobile_settlement_unverified'
      );
      IF v_external_only AND v_data->>'report_state'='pending_review_or_reconciliation' THEN
        v_data:=jsonb_set(v_data,'{report_state}',to_jsonb('manager_reviews_complete'::text),true);
      ELSIF NOT v_external_only AND v_data->>'report_state'='manager_reviews_complete' THEN
        v_data:=jsonb_set(v_data,'{report_state}',to_jsonb('pending_review_or_reconciliation'::text),true);
      END IF;
    ELSIF v_uncosted_comp_count>0 THEN
      v_data:=jsonb_set(v_data,'{manager_review_gaps}',
        (v_data->'manager_review_gaps')||jsonb_build_array('comp_stock_cost_evidence_unavailable'),true);
    END IF;
  END IF;

  v_data:=v_data-'content_sha256'-'report_approval';
  v_hash:=bar_local.close_report_content_sha256(v_data);
  v_report_id:=v_data->>'report_id';
  SELECT * INTO v_approval_row FROM bar_local.close_report_approvals approval
   WHERE approval.business_id=(v_data->>'business_id')::uuid
     AND approval.outlet_id=(v_data->>'outlet_id')::uuid
     AND approval.business_date=(v_data->>'business_date')::date
     AND approval.report_id=v_report_id
   ORDER BY approval.commit_sequence DESC,approval.id DESC LIMIT 1;
  v_approval:=COALESCE(v_result->'data'->'report_approval','{}'::jsonb);
  IF FOUND THEN
    v_approval_status:=CASE WHEN v_approval_row.content_sha256=v_hash
       AND v_approval_row.commit_sequence=(v_data->>'snapshot_watermark')::bigint
      THEN 'manager_approved' ELSE 'stale' END;
    v_approval:=v_approval||jsonb_build_object(
      'status',v_approval_status,'report_id',v_report_id,
      'business_id',v_data->>'business_id','outlet_id',v_data->>'outlet_id',
      'business_date',v_data->>'business_date','snapshot_watermark',v_approval_row.snapshot_watermark,
      'content_sha256',v_approval_row.content_sha256,
      'approval_id',v_approval_row.approval_id,'actor_staff_id',v_approval_row.actor_staff_id,
      'approved_by_staff_id',v_approval_row.approved_by_staff_id,
      'approved_at',v_approval_row.approved_at,'operation_id',v_approval_row.operation_id,
      'commit_sequence',v_approval_row.commit_sequence,'cryptographic_signature',false,
      'mobile_money_count_evidence_status',CASE
        WHEN v_approval_row.operator_counted_mobile_money IS NULL THEN 'not_recorded'
        WHEN v_approval_status='manager_approved' THEN 'manager_approved_operator_count' ELSE 'stale_approval' END,
      'card_count_evidence_status',CASE
        WHEN v_approval_row.operator_counted_card IS NULL THEN 'not_recorded'
        WHEN v_approval_status='manager_approved' THEN 'manager_approved_operator_count' ELSE 'stale_approval' END
    );
  ELSE
    v_approval:=v_approval||jsonb_build_object(
      'status','unsigned','report_id',v_report_id,
      'business_id',v_data->>'business_id','outlet_id',v_data->>'outlet_id',
      'business_date',v_data->>'business_date','snapshot_watermark',(v_data->>'snapshot_watermark')::bigint,
      'content_sha256',v_hash,'cryptographic_signature',false
    );
  END IF;
  v_data:=v_data||jsonb_build_object('content_sha256',v_hash,'report_approval',v_approval);
  RETURN jsonb_set(v_result,'{data}',v_data,true);
END;
$$;
ALTER FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) TO bar_local_runtime;
