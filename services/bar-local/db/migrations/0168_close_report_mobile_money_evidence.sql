-- Preserve mobile-money statement-count evidence as part of the exact close
-- report manager approval. This remains operator evidence; provider settlement
-- stays unverified and no provider acknowledgement is fabricated.

ALTER TABLE bar_local.close_report_approvals
  ADD COLUMN expected_mobile_money_at_count numeric(14,2),
  ADD COLUMN operator_counted_mobile_money numeric(14,2),
  ADD COLUMN mobile_money_difference numeric(14,2),
  ADD CONSTRAINT close_report_mobile_money_evidence_complete CHECK (
    (expected_mobile_money_at_count IS NULL
      AND operator_counted_mobile_money IS NULL
      AND mobile_money_difference IS NULL)
    OR (expected_mobile_money_at_count IS NOT NULL
      AND operator_counted_mobile_money IS NOT NULL
      AND mobile_money_difference IS NOT NULL
      AND expected_mobile_money_at_count >= 0
      AND operator_counted_mobile_money >= 0
      AND mobile_money_difference = operator_counted_mobile_money - expected_mobile_money_at_count)
  );
-- Extend the existing report approval object, which is excluded from the
-- underlying report content hash, with immutable operator-count evidence.
ALTER FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb)
  RENAME TO close_of_night_report_before_mobile_money;
REVOKE ALL ON FUNCTION bar_local.close_of_night_report_before_mobile_money(text,uuid,uuid,bigint,jsonb)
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
  v_approval jsonb;
  v_approval_row bar_local.close_report_approvals%ROWTYPE;
  v_approval_id uuid;
  v_approval_status text;
  v_has_approval boolean:=false;
BEGIN
  v_result:=bar_local.close_of_night_report_before_mobile_money(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_filters);
  v_data:=v_result->'data';
  v_approval:=v_data->'report_approval';
  IF jsonb_typeof(v_data) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_approval) IS DISTINCT FROM 'object' THEN
    RETURN v_result;
  END IF;
  v_approval_status:=v_approval->>'status';
  BEGIN
    v_approval_id:=NULLIF(v_approval->>'approval_id','')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    v_approval_id:=NULL;
  END;
  IF v_approval_id IS NOT NULL THEN
    SELECT * INTO v_approval_row
      FROM bar_local.close_report_approvals a
     WHERE a.approval_id=v_approval_id
       AND a.business_id=(v_data->>'business_id')::uuid
       AND a.outlet_id=(v_data->>'outlet_id')::uuid
       AND a.business_date=(v_data->>'business_date')::date
       AND a.report_id=v_data->>'report_id'
       AND a.content_sha256=v_data->>'content_sha256';
    v_has_approval:=FOUND;
  END IF;
  IF v_has_approval THEN
    v_approval:=v_approval||jsonb_build_object(
      'expected_mobile_money_at_count',CASE WHEN v_approval_row.expected_mobile_money_at_count IS NULL THEN NULL ELSE v_approval_row.expected_mobile_money_at_count::text END,
      'operator_counted_mobile_money',CASE WHEN v_approval_row.operator_counted_mobile_money IS NULL THEN NULL ELSE v_approval_row.operator_counted_mobile_money::text END,
      'mobile_money_difference',CASE WHEN v_approval_row.mobile_money_difference IS NULL THEN NULL ELSE v_approval_row.mobile_money_difference::text END,
      'mobile_money_count_evidence_status',CASE
        WHEN v_approval_row.operator_counted_mobile_money IS NULL THEN 'not_recorded'
        WHEN v_approval_status='manager_approved' THEN 'manager_approved_operator_count'
        ELSE 'stale_approval' END
    );
  ELSE
    v_approval:=v_approval||jsonb_build_object(
      'expected_mobile_money_at_count',NULL,
      'operator_counted_mobile_money',NULL,
      'mobile_money_difference',NULL,
      'mobile_money_count_evidence_status','not_recorded'
    );
  END IF;
  v_data:=jsonb_set(v_data,'{report_approval}',v_approval,true);
  RETURN jsonb_set(v_result,'{data}',v_data,true);
END;
$$;
ALTER FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb)
  FROM PUBLIC,bar_local_runtime;
ALTER FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text)
  RENAME TO cmd_close_report_approve_before_mobile_money;
REVOKE ALL ON FUNCTION bar_local.cmd_close_report_approve_before_mobile_money(text,uuid,jsonb,text,text)
  FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.cmd_close_report_approve(
  p_token_hash text,
  p_device_id uuid,
  p_envelope jsonb,
  p_payload_hash text,
  p_approval_hash text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_outlet uuid;
  v_business_date date;
  v_report_id text;
  v_snapshot_watermark bigint;
  v_current_watermark bigint;
  v_content_hash text;
  v_note text;
  v_ack_external boolean;
  v_operator_counted_mobile_money numeric(14,2);
  v_expected_mobile_money numeric(14,2);
  v_mobile_money_difference numeric(14,2);
  v_external_unverified boolean;
  v_report_result jsonb;
  v_report jsonb;
  v_existing bar_local.close_report_approvals%ROWTYPE;
  v_approval_id uuid;
  v_approver uuid;
  v_approver_staff bar_local.staff%ROWTYPE;
  v_result jsonb;
  v_receipt jsonb;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(
    p_token_hash, p_device_id,
    (p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,
    (p_envelope->>'business_id')::uuid,
    (p_envelope->>'outlet_id')::uuid
  );
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'pos.cashup');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx, p_envelope, p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,
        'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;

  BEGIN
    IF p_envelope->>'command' IS DISTINCT FROM 'reports.close.approve'
       OR jsonb_typeof(v_payload) IS DISTINCT FROM 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_payload) AS k(key)
                   WHERE k.key NOT IN ('outlet_id','business_date','report_id','snapshot_watermark',
                     'content_sha256','note','acknowledge_external_unverified','approval_id','operator_counted_mobile_money'))
       OR COALESCE(v_payload->>'outlet_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR COALESCE(v_payload->>'business_date','') !~ '^\d{4}-\d{2}-\d{2}$'
       OR COALESCE(v_payload->>'report_id','') !~ '^[0-9a-f]{32}$'
       OR COALESCE(v_payload->>'snapshot_watermark','') !~ '^(0|[1-9][0-9]{0,18})$'
       OR COALESCE(v_payload->>'content_sha256','') !~ '^[0-9a-f]{64}$'
       OR (v_payload ? 'note' AND jsonb_typeof(v_payload->'note') NOT IN ('string','null'))
       OR length(COALESCE(v_payload->>'note','')) > 500
       OR COALESCE(v_payload->>'approval_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR jsonb_typeof(v_payload->'acknowledge_external_unverified') IS DISTINCT FROM 'boolean'
       OR (v_payload ? 'operator_counted_mobile_money'
         AND jsonb_typeof(v_payload->'operator_counted_mobile_money') NOT IN ('string','null'))
       OR (v_payload->>'operator_counted_mobile_money' IS NOT NULL
         AND COALESCE(v_payload->>'operator_counted_mobile_money','') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED',
        'Refresh the exact close-report snapshot and provide its valid approval details.');
    END IF;
    v_outlet := (v_payload->>'outlet_id')::uuid;
    IF (v_payload->>'snapshot_watermark')::numeric > 9223372036854775807::numeric THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','The report snapshot watermark is outside the local sequence range. Refresh the report.');
    END IF;
    BEGIN
      v_business_date := (v_payload->>'business_date')::date;
    EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose a real calendar business date before requesting approval.');
    END;
    v_report_id := v_payload->>'report_id';
    v_snapshot_watermark := (v_payload->>'snapshot_watermark')::bigint;
    v_content_hash := v_payload->>'content_sha256';
    v_note := NULLIF(btrim(v_payload->>'note'),'');
    v_ack_external := (v_payload->>'acknowledge_external_unverified')::boolean;
    v_operator_counted_mobile_money := NULLIF(v_payload->>'operator_counted_mobile_money','')::numeric(14,2);

    IF v_business_date > bar_local.current_business_date() THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','A future business-date report cannot be approved.');
    END IF;

    -- Match the report dispatcher’s authority-counter-first order. Holding
    -- this row freezes all sequenced business writes while we recompute and
    -- validate the exact snapshot, then allocate this approval’s next commit.
    SELECT c.commit_sequence INTO v_current_watermark
      FROM bar_local.authority_counter c WHERE c.singleton FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('AUTHORITY_NOT_COMMISSIONED','The local authority counter is missing.');
    END IF;
    IF v_current_watermark <> v_snapshot_watermark THEN
      PERFORM bar_local.raise_business('REPORT_SNAPSHOT_STALE',
        'The local business changed after this report was loaded. Refresh the report and request approval for its current snapshot.');
    END IF;

    v_report_result := bar_local.close_of_night_report(
      p_token_hash, p_device_id,
      (p_envelope->>'authority_id')::uuid,
      (p_envelope->>'authority_epoch')::bigint,
      jsonb_build_object('outlet_id',v_outlet,'from',v_business_date::text,'to',v_business_date::text)
    );
    v_report := v_report_result->'data';
    IF jsonb_typeof(v_report) IS DISTINCT FROM 'object'
       OR v_report->>'business_id' IS DISTINCT FROM v_ctx.business_id::text
       OR v_report->>'outlet_id' IS DISTINCT FROM v_outlet::text
       OR v_report->>'business_date' IS DISTINCT FROM v_business_date::text
       OR v_report->>'report_id' IS DISTINCT FROM v_report_id
       OR (v_report->>'snapshot_watermark')::bigint IS DISTINCT FROM v_snapshot_watermark
       OR v_report->>'content_sha256' IS DISTINCT FROM v_content_hash THEN
      PERFORM bar_local.raise_business('REPORT_SNAPSHOT_STALE',
        'This report no longer matches the authenticated local snapshot. Refresh before requesting manager approval.');
    END IF;
    IF COALESCE(v_report->'external_settlement'->>'expected_mobile_money','') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$' THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'The mobile-money expected total is unavailable. Refresh the report before requesting approval.');
    END IF;
    v_expected_mobile_money := (v_report->'external_settlement'->>'expected_mobile_money')::numeric(14,2);
    IF v_operator_counted_mobile_money IS NOT NULL THEN
      v_mobile_money_difference := v_operator_counted_mobile_money - v_expected_mobile_money;
    END IF;

    IF v_report->>'report_state'='no_close_evidence' THEN
      PERFORM bar_local.raise_business('REPORT_NO_CLOSE_EVIDENCE',
        'There is no recorded close-of-night activity to approve for this business date.');
    END IF;
    IF COALESCE(v_report->'external_settlement'->>'status','') NOT IN ('no_external_tenders','unverified_external') THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'The report does not have a recognized external-settlement status. Refresh and reconcile its evidence before approval.');
    END IF;
    IF v_report->>'projection_complete' IS DISTINCT FROM 'true'
       OR v_report->>'report_state' IS DISTINCT FROM 'manager_reviews_complete' THEN
      PERFORM bar_local.raise_business('REPORT_RECONCILIATION_REQUIRED',
        'The close report still has unresolved Till, drawer, tab, journal or cash-reconciliation work. Resolve the listed gaps before manager approval.');
    END IF;
    IF jsonb_typeof(v_report->'manager_review_gaps') IS DISTINCT FROM 'array'
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements_text(v_report->'manager_review_gaps') AS gap(value)
          WHERE gap.value <> 'external_card_mobile_settlement_unverified'
       ) THEN
      PERFORM bar_local.raise_business('REPORT_RECONCILIATION_REQUIRED',
        'This close report has unresolved local safety gaps. Resolve them before manager approval.');
    END IF;
    v_external_unverified := COALESCE(v_report->'external_settlement'->>'status'='unverified_external',false);
    IF v_external_unverified AND v_expected_mobile_money > 0
       AND v_operator_counted_mobile_money IS NULL THEN
      PERFORM bar_local.raise_business('REPORT_MOBILE_MONEY_COUNT_REQUIRED',
        'Enter the operator-counted mobile-money statement total for this report before its independent manager approval. This count will remain separate from provider confirmation.');
    END IF;
    IF v_external_unverified IS DISTINCT FROM v_ack_external THEN
      PERFORM bar_local.raise_business('REPORT_EXTERNAL_SETTLEMENT_ACK_REQUIRED',
        'Confirm that the report shows card or mobile-provider settlement as unverified; approval does not settle those providers.');
    END IF;
    SELECT * INTO v_existing
      FROM bar_local.close_report_approvals a
     WHERE a.business_id=v_ctx.business_id AND a.outlet_id=v_outlet
       AND a.business_date=v_business_date AND a.report_id=v_report_id
       AND a.snapshot_watermark=v_snapshot_watermark
     FOR UPDATE;
    IF FOUND THEN
      PERFORM bar_local.raise_business('REPORT_ALREADY_APPROVED',
        'This exact report snapshot already has manager approval. Refresh to view its recorded approval.');
    END IF;

    v_approval_id := NULLIF(v_payload->>'approval_id','')::uuid;
    v_approver := bar_local.consume_drawer_approval(v_approval_id,p_approval_hash,'pos.cashup',
      v_ctx.business_id,v_outlet,NULL);
    IF v_approver=v_ctx.staff_id THEN
      PERFORM bar_local.raise_business('MAKER_CHECKER_VIOLATION',
        'A different authorized manager must enter their PIN to approve this report.');
    END IF;
    SELECT * INTO v_approver_staff FROM bar_local.staff s
     WHERE s.id=v_approver AND s.business_id=v_ctx.business_id FOR SHARE;
    IF NOT FOUND OR v_approver_staff.status<>'active'
       OR v_approver_staff.role IS NULL OR v_approver_staff.role NOT IN ('owner','manager')
       OR NOT COALESCE(v_approver_staff.capabilities @> ARRAY['pos.cashup'],false) THEN
      PERFORM bar_local.raise_business('APPROVAL_INVALID',
        'The approving identity is not an active owner or manager with Cash & close access. Obtain a fresh manager approval.');
    END IF;

    SELECT * INTO v_seq FROM bar_local.allocate_sequence();
    v_result := jsonb_build_object(
      'status','manager_approved',
      'report_id',v_report_id,
      'business_id',v_ctx.business_id,
      'outlet_id',v_outlet,
      'business_date',v_business_date,
      'snapshot_watermark',v_snapshot_watermark,
      'content_sha256',v_content_hash,
      'actor_staff_id',v_ctx.staff_id,
      'approved_by_staff_id',v_approver,
      'approved_at',now(),
      'operation_id',(p_envelope->>'operation_id')::uuid,
      'commit_sequence',v_seq.commit_sequence,
      'external_settlement_acknowledged',v_ack_external,
      'expected_mobile_money_at_count',CASE WHEN v_operator_counted_mobile_money IS NULL THEN NULL ELSE v_expected_mobile_money::text END,
      'operator_counted_mobile_money',CASE WHEN v_operator_counted_mobile_money IS NULL THEN NULL ELSE v_operator_counted_mobile_money::text END,
      'mobile_money_difference',CASE WHEN v_mobile_money_difference IS NULL THEN NULL ELSE v_mobile_money_difference::text END,
      'mobile_money_count_evidence_status',CASE WHEN v_operator_counted_mobile_money IS NULL THEN 'not_recorded' ELSE 'operator_counted_unverified' END,
      'note',v_note,
      'cryptographic_signature',false
    );
    INSERT INTO bar_local.close_report_approvals(
      business_id,outlet_id,business_date,report_id,snapshot_watermark,content_sha256,
      actor_staff_id,approved_by_staff_id,approval_id,operation_id,commit_sequence,
      external_settlement_acknowledged,note,expected_mobile_money_at_count,
      operator_counted_mobile_money,mobile_money_difference
    ) VALUES (
      v_ctx.business_id,v_outlet,v_business_date,v_report_id,v_snapshot_watermark,v_content_hash,
      v_ctx.staff_id,v_approver,v_approval_id,(p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,
      v_ack_external,v_note,CASE WHEN v_operator_counted_mobile_money IS NULL THEN NULL ELSE v_expected_mobile_money END,
      v_operator_counted_mobile_money,v_mobile_money_difference
    );
    PERFORM bar_local.audit_row(v_ctx.business_id,v_outlet,v_ctx.staff_id,v_ctx.device_id,
      'close_report.manager_approved',(p_envelope->>'operation_id')::uuid,
      jsonb_build_object('report_id',v_report_id,'snapshot_watermark',v_snapshot_watermark,'content_sha256',v_content_hash),
      v_result);
    v_receipt := bar_local.finish_committed(
      (p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','close_report.manager_approved','payload',v_result)),
      v_business_date
    );
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','result',v_result,'receipt',v_receipt);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN unique_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'REPORT_ALREADY_APPROVED',
      'This exact report snapshot already has a manager approval. Refresh to view its recorded approval.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES('cmd_close_report_approve') ON CONFLICT DO NOTHING;

-- Ensure every reports.cashup wrapper routes exact one-day requests through
-- the mobile-money evidence projection, while retaining all prior query paths.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_mobile_money_evidence;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_mobile_money_evidence(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_result jsonb;
  v_close jsonb;
  v_filters jsonb:=COALESCE(p_filters,'{}'::jsonb);
BEGIN
  v_result:=bar_local.query_dispatch_before_mobile_money_evidence(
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

