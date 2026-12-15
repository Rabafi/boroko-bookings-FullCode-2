-- Keep card terminal statement comparison in the exact close-report approval.
-- This is operator-entered reconciliation evidence only; it never changes
-- Till cash-ups and never asserts provider settlement.
ALTER TABLE bar_local.close_report_approvals
  ADD COLUMN expected_card_at_count numeric(14,2),
  ADD COLUMN operator_counted_card numeric(14,2),
  ADD COLUMN card_difference numeric,
  ADD CONSTRAINT close_report_card_evidence_complete CHECK (
    (expected_card_at_count IS NULL AND operator_counted_card IS NULL AND card_difference IS NULL)
    OR (
      expected_card_at_count IS NOT NULL
      AND operator_counted_card IS NOT NULL
      AND card_difference IS NOT NULL
      AND expected_card_at_count BETWEEN -999999999999.99 AND 999999999999.99
      AND operator_counted_card BETWEEN -999999999999.99 AND 999999999999.99
      AND card_difference BETWEEN -999999999999.99 AND 999999999999.99
      AND card_difference = operator_counted_card - expected_card_at_count
    )
  );

-- Add the card comparison to the existing approval projection. The underlying
-- report and its content hash are untouched; prior approvals remain immutable.
ALTER FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb)
  RENAME TO close_of_night_report_before_card_statement;
REVOKE ALL ON FUNCTION bar_local.close_of_night_report_before_card_statement(text,uuid,uuid,bigint,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.close_of_night_report(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_filters jsonb
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_result jsonb;
  v_data jsonb;
  v_approval jsonb;
  v_approval_id uuid;
  v_approval_row bar_local.close_report_approvals%ROWTYPE;
  v_status text;
  v_has_approval boolean:=false;
BEGIN
  v_result:=bar_local.close_of_night_report_before_card_statement(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_filters);
  v_data:=v_result->'data';
  IF jsonb_typeof(v_data) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_data->'report_approval') IS DISTINCT FROM 'object' THEN
    RETURN v_result;
  END IF;
  v_approval:=v_data->'report_approval';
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
       AND a.report_id=v_data->>'report_id';
    v_has_approval:=FOUND;
  END IF;
  v_status:=v_approval->>'status';
  IF v_has_approval THEN
    v_approval:=v_approval||jsonb_build_object(
      'expected_card_at_count',CASE WHEN v_approval_row.expected_card_at_count IS NULL THEN NULL ELSE v_approval_row.expected_card_at_count::text END,
      'operator_counted_card',CASE WHEN v_approval_row.operator_counted_card IS NULL THEN NULL ELSE v_approval_row.operator_counted_card::text END,
      'card_difference',CASE WHEN v_approval_row.card_difference IS NULL THEN NULL ELSE v_approval_row.card_difference::text END,
      'card_count_evidence_status',CASE
        WHEN v_approval_row.operator_counted_card IS NULL THEN 'not_recorded'
        WHEN v_status='manager_approved' THEN 'manager_approved_operator_count'
        ELSE 'stale_approval' END,
      'card_provider_acknowledged',NULL,
      'card_count_basis','Operator-entered card-terminal statement net; this is not provider confirmation.'
    );
  ELSE
    v_approval:=v_approval||jsonb_build_object(
      'expected_card_at_count',NULL,
      'operator_counted_card',NULL,
      'card_difference',NULL,
      'card_count_evidence_status','not_recorded',
      'card_provider_acknowledged',NULL,
      'card_count_basis','Operator-entered card-terminal statement net; this is not provider confirmation.'
    );
  END IF;
  RETURN jsonb_set(v_result,'{data,report_approval}',v_approval,true);
END;
$$;
ALTER FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) TO bar_local_runtime;

-- Extend the current exact-operation command in place. Abort migration if the
-- expected 0175 command contract has drifted instead of weakening validation.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  v_definition:=pg_get_functiondef(
    'bar_local.cmd_close_report_approve(text,uuid,jsonb,text,text)'::regprocedure);

  v_old:=$old$  v_operator_counted_mobile_money numeric(14,2);
  v_expected_mobile_money numeric(14,2);
  v_mobile_money_difference numeric;
  v_external_unverified boolean;$old$;
  v_new:=$new$  v_operator_counted_mobile_money numeric(14,2);
  v_expected_mobile_money numeric(14,2);
  v_mobile_money_difference numeric;
  v_operator_counted_card numeric(14,2);
  v_expected_card numeric(14,2);
  v_card_difference numeric;
  v_card_tender_count integer;
  v_external_unverified boolean;$new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report approval variable block changed'; END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$'content_sha256','note','acknowledge_external_unverified','approval_id','operator_counted_mobile_money'))$old$;
  v_new:=$new$'content_sha256','note','acknowledge_external_unverified','approval_id','operator_counted_mobile_money','operator_counted_card'))$new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report approval payload allowlist changed'; END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$OR (v_payload->>'operator_counted_mobile_money' IS NOT NULL
         AND COALESCE(v_payload->>'operator_counted_mobile_money','') !~ '^-?(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$') THEN$old$;
  v_new:=$new$OR (v_payload->>'operator_counted_mobile_money' IS NOT NULL
         AND COALESCE(v_payload->>'operator_counted_mobile_money','') !~ '^-?(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$')
       OR (v_payload ? 'operator_counted_card'
         AND jsonb_typeof(v_payload->'operator_counted_card') NOT IN ('string','null'))
       OR (v_payload->>'operator_counted_card' IS NOT NULL
         AND COALESCE(v_payload->>'operator_counted_card','') !~ '^-?(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$') THEN$new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report approval amount validation changed'; END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$v_operator_counted_mobile_money := NULLIF(v_payload->>'operator_counted_mobile_money','')::numeric(14,2);$old$;
  v_new:=$new$v_operator_counted_mobile_money := NULLIF(v_payload->>'operator_counted_mobile_money','')::numeric(14,2);
    v_operator_counted_card := NULLIF(v_payload->>'operator_counted_card','')::numeric(14,2);$new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report approval amount assignment changed'; END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$v_expected_mobile_money := (v_report->'external_settlement'->>'expected_mobile_money')::numeric(14,2);$old$;
  v_new:=$new$v_expected_mobile_money := (v_report->'external_settlement'->>'expected_mobile_money')::numeric(14,2);
    IF COALESCE(v_report->'external_settlement'->>'expected_card','') !~ '^-?(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$'
       OR COALESCE(v_report->'external_settlement'->>'external_tender_entry_count','') !~ '^(0|[1-9][0-9]{0,9})$'
       OR COALESCE(v_report->'external_settlement'->>'mobile_money_tender_entry_count','') !~ '^(0|[1-9][0-9]{0,9})$'
       OR (v_report->'external_settlement'->>'mobile_money_tender_entry_count')::numeric
          > (v_report->'external_settlement'->>'external_tender_entry_count')::numeric THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'The card or mobile-money tender counts are unavailable. Refresh the report before requesting approval.');
    END IF;
    v_expected_card := (v_report->'external_settlement'->>'expected_card')::numeric(14,2);
    v_card_tender_count := (v_report->'external_settlement'->>'external_tender_entry_count')::integer
      - (v_report->'external_settlement'->>'mobile_money_tender_entry_count')::integer;
    IF v_operator_counted_card IS NOT NULL THEN
      v_card_difference := v_operator_counted_card-v_expected_card;
      IF v_card_difference NOT BETWEEN -999999999999.99 AND 999999999999.99 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED',
          'The signed card statement difference is outside the supported local money range. Reconcile the statement and refresh the report.');
      END IF;
    END IF;$new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report expected mobile-money assignment changed'; END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$IF v_external_unverified
       AND (v_report->'external_settlement'->>'mobile_money_tender_entry_count')::numeric > 0
       AND v_operator_counted_mobile_money IS NULL THEN$old$;
  v_new:=$new$IF v_external_unverified AND v_card_tender_count > 0 AND v_operator_counted_card IS NULL THEN
      PERFORM bar_local.raise_business('REPORT_RECONCILIATION_REQUIRED',
        'Enter the operator-counted card terminal statement total for this report before independent manager approval. This is manual evidence, not provider confirmation.');
    END IF;
    IF v_card_tender_count=0 AND v_operator_counted_card IS NOT NULL THEN
      PERFORM bar_local.raise_business('REPORT_RECONCILIATION_REQUIRED',
        'A card statement count cannot be attached when this report has no local card tenders. Refresh and review the report.');
    END IF;
    IF v_external_unverified
       AND (v_report->'external_settlement'->>'mobile_money_tender_entry_count')::numeric > 0
       AND v_operator_counted_mobile_money IS NULL THEN$new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report external settlement count guard changed'; END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$'mobile_money_count_evidence_status',CASE WHEN v_operator_counted_mobile_money IS NULL THEN 'not_recorded' ELSE 'operator_counted_unverified' END,
      'note',v_note,$old$;
  v_new:=$new$'mobile_money_count_evidence_status',CASE WHEN v_operator_counted_mobile_money IS NULL THEN 'not_recorded' ELSE 'operator_counted_unverified' END,
      'expected_card_at_count',CASE WHEN v_operator_counted_card IS NULL THEN NULL ELSE v_expected_card::text END,
      'operator_counted_card',CASE WHEN v_operator_counted_card IS NULL THEN NULL ELSE v_operator_counted_card::text END,
      'card_difference',CASE WHEN v_card_difference IS NULL THEN NULL ELSE v_card_difference::text END,
      'card_count_evidence_status',CASE WHEN v_operator_counted_card IS NULL THEN 'not_recorded' ELSE 'operator_counted_unverified' END,
      'card_provider_acknowledged',NULL,
      'card_count_basis','Operator-entered card-terminal statement net; this is not provider confirmation.',
      'note',v_note,$new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report approval result construction changed'; END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$operator_counted_mobile_money,mobile_money_difference
    ) VALUES ($old$;
  v_new:=$new$operator_counted_mobile_money,mobile_money_difference,
      expected_card_at_count,operator_counted_card,card_difference
    ) VALUES ($new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report approval insert columns changed'; END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$v_operator_counted_mobile_money,v_mobile_money_difference
    );$old$;
  v_new:=$new$v_operator_counted_mobile_money,v_mobile_money_difference,
      CASE WHEN v_operator_counted_card IS NULL THEN NULL ELSE v_expected_card END,
      v_operator_counted_card,v_card_difference
    );$new$;
  IF strpos(v_definition,v_old)=0 THEN RAISE EXCEPTION 'Close report approval insert values changed'; END IF;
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
