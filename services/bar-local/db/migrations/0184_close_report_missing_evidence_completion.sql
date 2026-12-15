-- Preserve every previous close-report approval while allowing an append-only
-- supplemental approval when an older snapshot lacks a required manual
-- statement count or the explicit external-settlement acknowledgement.
-- Provider settlement remains unverified; no payment provider is queried here.

ALTER TABLE bar_local.close_report_approvals
  DROP CONSTRAINT close_report_approval_one_per_snapshot,
  ADD COLUMN supersedes_id uuid REFERENCES bar_local.close_report_approvals(id),
  ADD CONSTRAINT close_report_approval_sequence_per_snapshot
    UNIQUE (business_id, outlet_id, business_date, report_id, snapshot_watermark, commit_sequence),
  ADD CONSTRAINT close_report_approval_not_self_superseding
    CHECK (supersedes_id IS NULL OR supersedes_id IS DISTINCT FROM id);

DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  v_definition:=pg_get_functiondef(
    'bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text)'::regprocedure);

  v_old:=$old$    SELECT * INTO v_existing
      FROM bar_local.close_report_approvals a
     WHERE a.business_id=v_ctx.business_id AND a.outlet_id=v_outlet
       AND a.business_date=v_business_date AND a.report_id=v_report_id
       AND a.snapshot_watermark=v_snapshot_watermark
     FOR UPDATE;
    IF FOUND THEN
      PERFORM bar_local.raise_business('REPORT_ALREADY_APPROVED',
        'This exact report snapshot already has manager approval. Refresh to view its recorded approval.');
    END IF;$old$;
  v_new:=$new$    SELECT * INTO v_existing
      FROM bar_local.close_report_approvals a
     WHERE a.business_id=v_ctx.business_id AND a.outlet_id=v_outlet
       AND a.business_date=v_business_date AND a.report_id=v_report_id
       AND a.commit_sequence=v_snapshot_watermark
       AND a.content_sha256=v_content_hash
     ORDER BY a.commit_sequence DESC,a.id DESC
     LIMIT 1 FOR UPDATE;
    IF FOUND THEN
      -- Existing statement amounts are immutable. A second approval may only
      -- complete evidence that the old record omitted, or add the missing
      -- acknowledgement. Every prior approval remains in the audit table.
      IF (v_existing.operator_counted_card IS NOT NULL
            AND v_existing.operator_counted_card IS DISTINCT FROM v_operator_counted_card)
         OR (v_existing.operator_counted_mobile_money IS NOT NULL
            AND v_existing.operator_counted_mobile_money IS DISTINCT FROM v_operator_counted_mobile_money) THEN
        PERFORM bar_local.raise_business('REPORT_ALREADY_APPROVED',
          'A previously recorded statement comparison cannot be edited. Refresh the statement evidence and use the original approval record.');
      END IF;
      IF (v_card_tender_count=0 OR v_existing.operator_counted_card IS NOT NULL)
         AND ((v_report->'external_settlement'->>'mobile_money_tender_entry_count')::numeric=0
              OR v_existing.operator_counted_mobile_money IS NOT NULL)
         AND v_existing.external_settlement_acknowledged IS NOT DISTINCT FROM v_ack_external THEN
        PERFORM bar_local.raise_business('REPORT_ALREADY_APPROVED',
          'This exact report snapshot already has complete independent approval evidence. Refresh to view its recorded approval.');
      END IF;
    END IF;$new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report approval selection changed'; END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$      'approved_by_staff_id',v_approver,
      'approved_at',now(),$old$;
  v_new:=$new$      'approved_by_staff_id',v_approver,
      'approval_id',v_approval_id,
      'approved_at',now(),$new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report approval identity projection changed'; END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$      'cryptographic_signature',false
    );
    INSERT INTO bar_local.close_report_approvals($old$;
  v_new:=$new$      'cryptographic_signature',false,
      'supersedes_approval_id',CASE WHEN v_existing.id IS NULL THEN NULL ELSE v_existing.approval_id END
    );
    INSERT INTO bar_local.close_report_approvals($new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report approval result construction changed'; END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$      operator_counted_mobile_money,mobile_money_difference,
      expected_card_at_count,operator_counted_card,card_difference
    ) VALUES ($old$;
  v_new:=$new$      operator_counted_mobile_money,mobile_money_difference,
      expected_card_at_count,operator_counted_card,card_difference,supersedes_id
    ) VALUES ($new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report approval insert columns changed'; END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$      CASE WHEN v_operator_counted_card IS NULL THEN NULL ELSE v_expected_card END,
      v_operator_counted_card,v_card_difference
    );$old$;
  v_new:=$new$      CASE WHEN v_operator_counted_card IS NULL THEN NULL ELSE v_expected_card END,
      v_operator_counted_card,v_card_difference,CASE WHEN v_existing.id IS NULL THEN NULL ELSE v_existing.id END
    );$new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report approval insert values changed'; END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$    PERFORM bar_local.audit_row(v_ctx.business_id,v_outlet,v_ctx.staff_id,v_ctx.device_id,
      'close_report.manager_approved',(p_envelope->>'operation_id')::uuid,$old$;
  v_new:=$new$    PERFORM bar_local.audit_row(v_ctx.business_id,v_outlet,v_ctx.staff_id,v_ctx.device_id,
      CASE WHEN v_existing.id IS NULL THEN 'close_report.manager_approved' ELSE 'close_report.approval_evidence_completed' END,
      (p_envelope->>'operation_id')::uuid,$new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report approval audit event changed'; END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$      jsonb_build_array(jsonb_build_object('event_type','close_report.manager_approved','payload',v_result)),$old$;
  v_new:=$new$      jsonb_build_array(jsonb_build_object('event_type',
        CASE WHEN v_existing.id IS NULL THEN 'close_report.manager_approved' ELSE 'close_report.approval_evidence_completed' END,
        'payload',v_result)),$new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report approval operation event changed'; END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  EXECUTE v_definition;
END;
$migration$;

ALTER FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text) TO bar_local_runtime;

-- Expose the predecessor identity only for an appended evidence-completion
-- approval. The prior immutable approval remains queryable in the audit rows.
ALTER FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb)
  RENAME TO close_of_night_report_before_evidence_completion;
REVOKE ALL ON FUNCTION bar_local.close_of_night_report_before_evidence_completion(text,uuid,uuid,bigint,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.close_of_night_report(
  p_token_hash text,
  p_device_id uuid,
  p_authority_id uuid,
  p_authority_epoch bigint,
  p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_result jsonb;
  v_data jsonb;
  v_approval jsonb;
  v_supersedes_approval_id uuid;
BEGIN
  v_result:=bar_local.close_of_night_report_before_evidence_completion(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_filters);
  v_data:=v_result->'data';
  v_approval:=v_data->'report_approval';
  IF jsonb_typeof(v_data) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_approval) IS DISTINCT FROM 'object' THEN
    PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
      'The close report approval evidence is incomplete. Refresh before relying on this report.');
  END IF;
  SELECT prior.approval_id INTO v_supersedes_approval_id
    FROM bar_local.close_report_approvals latest
    JOIN bar_local.close_report_approvals prior ON prior.id=latest.supersedes_id
   WHERE latest.business_id=(v_data->>'business_id')::uuid
     AND latest.outlet_id=(v_data->>'outlet_id')::uuid
     AND latest.business_date=(v_data->>'business_date')::date
     AND latest.report_id=v_data->>'report_id'
     AND latest.approval_id=(v_approval->>'approval_id')::uuid
     AND latest.supersedes_id IS NOT NULL;
  v_approval:=v_approval||jsonb_build_object('supersedes_approval_id',v_supersedes_approval_id);
  v_data:=jsonb_set(v_data,'{report_approval}',v_approval,true);
  RETURN jsonb_set(v_result,'{data}',v_data,true);
END;
$$;
ALTER FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) TO bar_local_runtime;
