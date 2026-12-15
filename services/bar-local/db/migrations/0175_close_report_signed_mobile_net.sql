-- Represent mobile-money reconciliation as a signed net. Refunds, returns and
-- void corrections use negative tender rows, so their net can be negative.
-- Operator statement comparison remains manual evidence; provider confirmation
-- stays unavailable and is never inferred from this count.

ALTER TABLE bar_local.close_report_approvals
  DROP CONSTRAINT close_report_mobile_money_evidence_complete,
  ADD CONSTRAINT close_report_mobile_money_evidence_complete CHECK (
    (expected_mobile_money_at_count IS NULL
      AND operator_counted_mobile_money IS NULL
      AND mobile_money_difference IS NULL)
    OR (expected_mobile_money_at_count IS NOT NULL
      AND operator_counted_mobile_money IS NOT NULL
      AND mobile_money_difference IS NOT NULL
      AND expected_mobile_money_at_count BETWEEN -999999999999.99 AND 999999999999.99
      AND operator_counted_mobile_money BETWEEN -999999999999.99 AND 999999999999.99
      AND mobile_money_difference BETWEEN -999999999999.99 AND 999999999999.99
      AND mobile_money_difference = operator_counted_mobile_money - expected_mobile_money_at_count)
  );

-- Version the projection identity because its signed-net explanation changes
-- the report content hash. Existing v2 reports and approvals remain immutable.
ALTER FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb)
  RENAME TO close_of_night_report_before_signed_mobile_net;
REVOKE ALL ON FUNCTION bar_local.close_of_night_report_before_signed_mobile_net(text,uuid,uuid,bigint,jsonb)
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
  v_external jsonb;
  v_mobile_money_tender_count integer;
  v_sale jsonb;
  v_sales jsonb:='[]'::jsonb;
  v_sale_tenders jsonb;
  v_report_id text;
  v_hash text;
  v_approval_row bar_local.close_report_approvals%ROWTYPE;
  v_approval jsonb;
  v_approval_status text;
BEGIN
  v_result:=bar_local.close_of_night_report_before_signed_mobile_net(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_filters);
  v_data:=v_result->'data';
  IF jsonb_typeof(v_data) IS DISTINCT FROM 'object'
     OR v_data->>'projection_complete' IS DISTINCT FROM 'true'
     OR v_data->>'business_id' IS NULL OR v_data->>'outlet_id' IS NULL
     OR v_data->>'business_date' IS NULL
     OR jsonb_typeof(v_data->'external_settlement') IS DISTINCT FROM 'object' THEN
    PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
      'The local close report is incomplete. Refresh the authenticated report before reviewing it.');
  END IF;

  v_report_id:=md5((v_data->>'business_id')||':'||(v_data->>'outlet_id')||':'||(v_data->>'business_date')||':close-v3');
  v_data:=jsonb_set(v_data,'{report_id}',to_jsonb(v_report_id),true);
  v_data:=jsonb_set(v_data,'{report_schema_version}',to_jsonb(3),true);
  SELECT count(*)::integer INTO v_mobile_money_tender_count
    FROM bar_local.sale_tenders t
    JOIN bar_local.sales s ON s.id=t.sale_id
   WHERE s.business_id=(v_data->>'business_id')::uuid
     AND s.outlet_id=(v_data->>'outlet_id')::uuid
     AND s.business_date=(v_data->>'business_date')::date
     AND t.method='mobile_money';
  v_external:=(v_data->'external_settlement')
    || jsonb_build_object(
      'expected_mobile_money_basis','net_local_tender_entries_including_returns_and_voids',
      'mobile_money_tender_entry_count',v_mobile_money_tender_count
    );
  v_data:=jsonb_set(v_data,'{external_settlement}',v_external,true);

  -- Include each durable tender row ID so the report export links its method,
  -- amount, operation, receipt, drawer period and journal evidence precisely.
  FOR v_sale IN SELECT value FROM jsonb_array_elements(COALESCE(v_data->'sales','[]'::jsonb))
  LOOP
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'tender_id',t.id,'method',t.method,'amount',t.amount::text,
        'drawer_period_id',t.drawer_period_id,'operation_id',t.operation_id
      ) ORDER BY t.id),'[]'::jsonb)
      INTO v_sale_tenders
      FROM bar_local.sale_tenders t
      JOIN bar_local.sales s ON s.id=t.sale_id
     WHERE s.id=(v_sale->>'sale_id')::uuid
       AND s.business_id=(v_data->>'business_id')::uuid
       AND s.outlet_id=(v_data->>'outlet_id')::uuid
       AND s.business_date=(v_data->>'business_date')::date;
    IF jsonb_array_length(v_sale_tenders) IS DISTINCT FROM
       jsonb_array_length(COALESCE(v_sale->'tenders','[]'::jsonb)) THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'A sale tender changed while the close report was being linked. Refresh the authenticated report.');
    END IF;
    v_sale:=jsonb_set(v_sale,'{tenders}',v_sale_tenders,true);
    v_sales:=v_sales||jsonb_build_array(v_sale);
  END LOOP;
  v_data:=jsonb_set(v_data,'{sales}',v_sales,true);
  v_data:=v_data-'content_sha256'-'report_approval';
  v_hash:=bar_local.close_report_content_sha256(v_data);

  SELECT * INTO v_approval_row
    FROM bar_local.close_report_approvals a
   WHERE a.business_id=(v_data->>'business_id')::uuid
     AND a.outlet_id=(v_data->>'outlet_id')::uuid
     AND a.business_date=(v_data->>'business_date')::date
     AND a.report_id=v_report_id
   ORDER BY a.commit_sequence DESC,a.id DESC
   LIMIT 1;

  IF NOT FOUND THEN
    v_approval_status:='unsigned';
    v_approval:=jsonb_build_object(
      'status',v_approval_status,'report_id',v_report_id,
      'business_id',v_data->>'business_id','outlet_id',v_data->>'outlet_id',
      'business_date',v_data->>'business_date',
      'snapshot_watermark',(v_data->>'snapshot_watermark')::bigint,
      'content_sha256',v_hash,'actor_staff_id',NULL,'approved_by_staff_id',NULL,
      'approved_at',NULL,'operation_id',NULL,'commit_sequence',NULL,
      'external_settlement_acknowledged',false,
      'expected_mobile_money_at_count',NULL,'operator_counted_mobile_money',NULL,
      'mobile_money_difference',NULL,'mobile_money_count_evidence_status','not_recorded',
      'operator_count_basis','A future count is operator-entered statement evidence only; it is not provider confirmation.',
      'note',NULL,'cryptographic_signature',false
    );
  ELSE
    v_approval_status:=CASE
      WHEN v_approval_row.content_sha256=v_hash
       AND v_approval_row.commit_sequence=(v_data->>'snapshot_watermark')::bigint
        THEN 'manager_approved' ELSE 'stale' END;
    v_approval:=jsonb_build_object(
      'status',v_approval_status,'report_id',v_report_id,
      'business_id',v_data->>'business_id','outlet_id',v_data->>'outlet_id',
      'business_date',v_data->>'business_date',
      'snapshot_watermark',v_approval_row.snapshot_watermark,
      'content_sha256',v_approval_row.content_sha256,
      'actor_staff_id',v_approval_row.actor_staff_id,
      'approved_by_staff_id',v_approval_row.approved_by_staff_id,
      'approval_id',v_approval_row.approval_id,'approved_at',v_approval_row.approved_at,
      'operation_id',v_approval_row.operation_id,'commit_sequence',v_approval_row.commit_sequence,
      'external_settlement_acknowledged',v_approval_row.external_settlement_acknowledged,
      'expected_mobile_money_at_count',CASE WHEN v_approval_row.expected_mobile_money_at_count IS NULL THEN NULL ELSE v_approval_row.expected_mobile_money_at_count::text END,
      'operator_counted_mobile_money',CASE WHEN v_approval_row.operator_counted_mobile_money IS NULL THEN NULL ELSE v_approval_row.operator_counted_mobile_money::text END,
      'mobile_money_difference',CASE WHEN v_approval_row.mobile_money_difference IS NULL THEN NULL ELSE v_approval_row.mobile_money_difference::text END,
      'mobile_money_count_evidence_status',CASE
        WHEN v_approval_row.operator_counted_mobile_money IS NULL THEN 'not_recorded'
        WHEN v_approval_status='manager_approved' THEN 'manager_approved_operator_count'
        ELSE 'stale_approval' END,
      'operator_count_basis','Signed provider-statement net entered by an operator; this is not provider confirmation.',
      'note',v_approval_row.note,'cryptographic_signature',false
    );
  END IF;

  v_data:=v_data||jsonb_build_object('content_sha256',v_hash,'report_approval',v_approval);
  RETURN jsonb_set(v_result,'{data}',v_data,true);
END;
$$;
ALTER FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) TO bar_local_runtime;

-- Preserve the exact operation, approval hash, refusal and saved-receipt path.
-- Rebuild the existing command from its installed source and make only the
-- signed amount validation/range changes; abort if the expected source differs.
ALTER FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text)
  RENAME TO cmd_close_report_approve_before_signed_mobile_net;
REVOKE ALL ON FUNCTION bar_local.cmd_close_report_approve_before_signed_mobile_net(text,uuid,jsonb,text,text)
  FROM PUBLIC,bar_local_runtime;

DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  v_definition:=pg_get_functiondef(
    'bar_local.cmd_close_report_approve_before_signed_mobile_net(text,uuid,jsonb,text,text)'::regprocedure);
  v_definition:=replace(v_definition,
    'FUNCTION bar_local.cmd_close_report_approve_before_signed_mobile_net(',
    'FUNCTION bar_local.cmd_close_report_approve(');

  v_old:=$old$v_mobile_money_difference numeric(14,2);$old$;
  v_new:=$new$v_mobile_money_difference numeric;$new$;
  IF strpos(v_definition,v_old)=0 THEN
    RAISE EXCEPTION 'Expected signed mobile-money difference declaration was not found';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$COALESCE(v_payload->>'operator_counted_mobile_money','') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'$old$;
  v_new:=$new$COALESCE(v_payload->>'operator_counted_mobile_money','') !~ '^-?(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$'$new$;
  IF strpos(v_definition,v_old)=0 THEN
    RAISE EXCEPTION 'Expected mobile-money amount validator was not found';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$COALESCE(v_report->'external_settlement'->>'expected_mobile_money','') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'$old$;
  v_new:=$new$COALESCE(v_report->'external_settlement'->>'expected_mobile_money','') !~ '^-?(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$'$new$;
  IF strpos(v_definition,v_old)=0 THEN
    RAISE EXCEPTION 'Expected mobile-money signed-net validator was not found';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$v_expected_mobile_money := (v_report->'external_settlement'->>'expected_mobile_money')::numeric(14,2);$old$;
  v_new:=$new$IF COALESCE(v_report->'external_settlement'->>'mobile_money_tender_entry_count','') !~ '^(0|[1-9][0-9]{0,9})$' THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'The mobile-money tender count is unavailable. Refresh the report before requesting approval.');
    END IF;
    v_expected_mobile_money := (v_report->'external_settlement'->>'expected_mobile_money')::numeric(14,2);$new$;
  IF strpos(v_definition,v_old)=0 THEN
    RAISE EXCEPTION 'Expected mobile-money amount assignment was not found';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:='IF v_external_unverified AND v_expected_mobile_money > 0' || chr(13) || chr(10) || '       AND v_operator_counted_mobile_money IS NULL THEN';
  v_new:=$new$IF v_external_unverified
       AND (v_report->'external_settlement'->>'mobile_money_tender_entry_count')::numeric > 0
       AND v_operator_counted_mobile_money IS NULL THEN$new$;
  IF strpos(v_definition,v_old)=0 THEN
    RAISE EXCEPTION 'Expected mobile-money tender-count evidence guard was not found';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:='IF v_operator_counted_mobile_money IS NOT NULL THEN' || chr(13) || chr(10)
    || '      v_mobile_money_difference := v_operator_counted_mobile_money - v_expected_mobile_money;' || chr(13) || chr(10)
    || '    END IF;';
  v_new:=$new$IF v_operator_counted_mobile_money IS NOT NULL THEN
      v_mobile_money_difference := v_operator_counted_mobile_money - v_expected_mobile_money;
      IF v_mobile_money_difference NOT BETWEEN -999999999999.99 AND 999999999999.99 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED',
          'The signed difference is outside the supported local money range. Reconcile the statement and refresh the report.');
      END IF;
    END IF;$new$;
  IF strpos(v_definition,v_old)=0 THEN
    RAISE EXCEPTION 'Expected mobile-money difference calculation was not found';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  EXECUTE v_definition;
END;
$migration$;

ALTER FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES('cmd_close_report_approve') ON CONFLICT DO NOTHING;
