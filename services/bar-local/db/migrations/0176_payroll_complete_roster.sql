-- Require an explicit, independently approved payroll disposition for every
-- active employee in the selected outlet and period. This migration does not
-- supply legal eligibility, wages, hours, or statutory rates.

CREATE TABLE bar_local.payroll_roster_dispositions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  staff_id uuid NOT NULL REFERENCES bar_local.staff(id),
  period_start date NOT NULL,
  period_end date NOT NULL,
  version integer NOT NULL CHECK(version >= 1),
  disposition text NOT NULL CHECK(disposition IN ('included','excluded')),
  reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 500),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','superseded')),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  approved_by uuid REFERENCES bar_local.staff(id),
  approved_at timestamptz,
  create_operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  approval_operation_id uuid UNIQUE REFERENCES bar_local.operations(operation_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(period_end >= period_start),
  CHECK(disposition <> 'excluded' OR length(btrim(reason)) >= 8),
  CHECK(status NOT IN ('approved','superseded') OR
    (approved_by IS NOT NULL AND approved_at IS NOT NULL AND approval_operation_id IS NOT NULL
      AND approved_by <> created_by)),
  UNIQUE(business_id,outlet_id,staff_id,period_start,period_end,version)
);
ALTER TABLE bar_local.payroll_roster_dispositions OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.payroll_roster_dispositions FROM PUBLIC,bar_local_runtime;
CREATE UNIQUE INDEX payroll_roster_one_approved_period ON bar_local.payroll_roster_dispositions
  (business_id,outlet_id,staff_id,period_start,period_end) WHERE status='approved';
CREATE INDEX payroll_roster_scope_period ON bar_local.payroll_roster_dispositions
  (business_id,outlet_id,period_start,period_end,status);

CREATE FUNCTION bar_local.guard_payroll_roster_disposition()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,bar_local AS $$
DECLARE v_old jsonb; v_new jsonb;
BEGIN
  IF TG_OP='DELETE' THEN
    PERFORM bar_local.raise_business('PAYROLL_ROSTER_IMMUTABLE','Payroll roster evidence cannot be deleted.');
    RETURN NULL;
  END IF;
  v_old:=to_jsonb(OLD)-ARRAY['status','approved_by','approved_at','approval_operation_id'];
  v_new:=to_jsonb(NEW)-ARRAY['status','approved_by','approved_at','approval_operation_id'];
  IF v_old IS NOT DISTINCT FROM v_new AND OLD.status='pending' AND NEW.status='approved'
     AND NEW.approved_by IS NOT NULL AND NEW.approved_at IS NOT NULL AND NEW.approval_operation_id IS NOT NULL
     AND NEW.approved_by<>NEW.created_by THEN RETURN NEW; END IF;
  IF v_old IS NOT DISTINCT FROM v_new AND OLD.status='pending' AND NEW.status='superseded' THEN RETURN NEW; END IF;
  IF v_old IS NOT DISTINCT FROM v_new AND OLD.status='approved' AND NEW.status='superseded' THEN RETURN NEW; END IF;
  PERFORM bar_local.raise_business('PAYROLL_ROSTER_IMMUTABLE','Payroll roster versions may only be approved or superseded.');
  RETURN NULL;
END;
$$;
ALTER FUNCTION bar_local.guard_payroll_roster_disposition() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_payroll_roster_disposition() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER payroll_roster_disposition_immutable BEFORE UPDATE OR DELETE ON bar_local.payroll_roster_dispositions
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_payroll_roster_disposition();

CREATE FUNCTION bar_local.cmd_accounting_payroll_roster(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context; v_claim record; v_seq record; v_command text:=COALESCE(p_envelope->>'command','');
  v_payload jsonb:=COALESCE(p_envelope->'payload','{}'::jsonb); v_staff_id uuid; v_row_id uuid; v_approval_id uuid;
  v_checker uuid; v_version integer; v_start date; v_end date; v_disposition text; v_reason text;
  v_roster_row bar_local.payroll_roster_dispositions%ROWTYPE;
  v_result jsonb; v_before jsonb; v_error jsonb; v_code text; v_message text;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'accounting.manage');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  IF v_command NOT IN ('accounting.payroll.roster.upsert','accounting.payroll.roster.approve') THEN
    PERFORM bar_local.raise_business('COMMAND_NOT_REGISTERED','This local payroll roster action is not registered.');
  END IF;
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result); END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  BEGIN
    SELECT * INTO v_seq FROM bar_local.allocate_sequence();
    IF v_command='accounting.payroll.roster.upsert' THEN
      IF COALESCE(v_payload->>'staff_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         OR COALESCE(v_payload->>'period_start','') !~ '^\d{4}-\d{2}-\d{2}$'
         OR COALESCE(v_payload->>'period_end','') !~ '^\d{4}-\d{2}-\d{2}$'
         OR v_payload->>'disposition' NOT IN ('included','excluded') THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose an employee, payroll period and included or excluded disposition.');
      END IF;
      v_staff_id:=(v_payload->>'staff_id')::uuid; v_start:=(v_payload->>'period_start')::date;
      v_end:=(v_payload->>'period_end')::date; v_disposition:=v_payload->>'disposition';
      v_reason:=btrim(COALESCE(v_payload->>'reason',''));
      IF v_end<v_start OR length(v_reason)<(CASE WHEN v_disposition='excluded' THEN 8 ELSE 3 END) THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter valid dates and a source reference; an exclusion needs a reason of at least eight characters.');
      END IF;
      PERFORM 1 FROM bar_local.staff WHERE id=v_staff_id AND business_id=v_ctx.business_id AND status='active' FOR UPDATE;
      IF NOT FOUND THEN PERFORM bar_local.raise_business('PAYROLL_STAFF_NOT_FOUND','Choose an active employee in this local business.'); END IF;
      IF EXISTS(SELECT 1 FROM bar_local.payroll_runs WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
        AND period_start=v_start AND period_end=v_end) THEN
        PERFORM bar_local.raise_business('PAYROLL_PERIOD_EXISTS','A payroll snapshot already exists for this outlet and period. Review it rather than changing its roster.');
      END IF;
      SELECT COALESCE(max(version),0)+1 INTO v_version FROM bar_local.payroll_roster_dispositions
        WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND staff_id=v_staff_id
          AND period_start=v_start AND period_end=v_end;
      SELECT COALESCE(jsonb_agg(to_jsonb(d) ORDER BY d.version),'[]'::jsonb) INTO v_before
        FROM bar_local.payroll_roster_dispositions d WHERE d.business_id=v_ctx.business_id AND d.outlet_id=v_ctx.outlet_id
          AND d.staff_id=v_staff_id AND d.period_start=v_start AND d.period_end=v_end AND d.status='pending';
      UPDATE bar_local.payroll_roster_dispositions SET status='superseded'
        WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND staff_id=v_staff_id
          AND period_start=v_start AND period_end=v_end AND status='pending';
      INSERT INTO bar_local.payroll_roster_dispositions(business_id,outlet_id,staff_id,period_start,period_end,version,
        disposition,reason,created_by,create_operation_id)
      VALUES(v_ctx.business_id,v_ctx.outlet_id,v_staff_id,v_start,v_end,v_version,v_disposition,v_reason,
        v_ctx.staff_id,(p_envelope->>'operation_id')::uuid) RETURNING id INTO v_row_id;
      v_result:=jsonb_build_object('id',v_row_id,'staff_id',v_staff_id,'version',v_version,'status','pending',
        'disposition',v_disposition,'period_start',v_start,'period_end',v_end);
    ELSE
      IF COALESCE(v_payload->>'record_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         OR COALESCE(v_payload->>'approval_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
        PERFORM bar_local.raise_business('APPROVAL_REQUIRED','Select a pending payroll roster disposition and provide its manager approval.');
      END IF;
      v_row_id:=(v_payload->>'record_id')::uuid; v_approval_id:=(v_payload->>'approval_id')::uuid;
      SELECT staff_id INTO v_staff_id FROM bar_local.payroll_roster_dispositions WHERE id=v_row_id
        AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id;
      IF v_staff_id IS NULL THEN PERFORM bar_local.raise_business('PAYROLL_VERSION_NOT_FOUND','The payroll roster disposition is outside this outlet.'); END IF;
      PERFORM 1 FROM bar_local.staff WHERE id=v_staff_id AND business_id=v_ctx.business_id FOR UPDATE;
      SELECT * INTO v_roster_row FROM bar_local.payroll_roster_dispositions WHERE id=v_row_id AND business_id=v_ctx.business_id
        AND outlet_id=v_ctx.outlet_id AND status='pending' FOR UPDATE;
      IF NOT FOUND THEN PERFORM bar_local.raise_business('PAYROLL_VERSION_NOT_FOUND','The payroll roster disposition is missing or already approved.'); END IF;
      v_before:=to_jsonb(v_roster_row);
      IF EXISTS(SELECT 1 FROM bar_local.payroll_runs WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
        AND period_start=v_roster_row.period_start AND period_end=v_roster_row.period_end) THEN
        PERFORM bar_local.raise_business('PAYROLL_PERIOD_EXISTS','A payroll snapshot already exists for this period; its roster cannot be changed.');
      END IF;
      SELECT approved_by INTO v_checker FROM bar_local.approvals WHERE id=v_approval_id
        AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id;
      IF v_checker IS NULL OR v_checker=v_roster_row.created_by THEN
        PERFORM bar_local.raise_business('MAKER_CHECKER_VIOLATION','A different authorized manager must approve this roster disposition.');
      END IF;
      IF v_roster_row.disposition='included' THEN
        IF (SELECT count(*) FROM bar_local.payroll_terms_versions t WHERE t.business_id=v_ctx.business_id AND t.outlet_id=v_ctx.outlet_id
          AND t.staff_id=v_staff_id AND t.status='approved' AND t.effective_from<=v_roster_row.period_start
          AND (t.effective_to IS NULL OR t.effective_to>=v_roster_row.period_end))<>1 THEN
          PERFORM bar_local.raise_business('PAYROLL_TERMS_COVERAGE_INCOMPLETE','An included employee needs exactly one approved pay-terms version covering the full period.');
        END IF;
        IF NOT EXISTS(SELECT 1 FROM bar_local.payroll_time_inputs ti WHERE ti.business_id=v_ctx.business_id AND ti.outlet_id=v_ctx.outlet_id
          AND ti.staff_id=v_staff_id AND ti.period_start=v_roster_row.period_start AND ti.period_end=v_roster_row.period_end AND ti.status='approved') THEN
          PERFORM bar_local.raise_business('PAYROLL_TIME_INPUT_MISSING','An included employee needs independently approved regular and overtime hours for the exact period.');
        END IF;
      END IF;
      PERFORM bar_local.consume_approval(v_approval_id,p_approval_hash,'accounting.approve',v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id);
      UPDATE bar_local.payroll_roster_dispositions SET status='superseded'
        WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND staff_id=v_staff_id
          AND period_start=v_roster_row.period_start AND period_end=v_roster_row.period_end AND status='approved';
      UPDATE bar_local.payroll_roster_dispositions SET status='approved',approved_by=v_checker,approved_at=now(),
        approval_operation_id=(p_envelope->>'operation_id')::uuid WHERE id=v_row_id;
      v_result:=jsonb_build_object('id',v_row_id,'staff_id',v_staff_id,'period_start',v_roster_row.period_start,
        'period_end',v_roster_row.period_end,'status','approved','disposition',v_roster_row.disposition,'approved_by',v_checker);
    END IF;
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'accounting.payroll.roster.'||CASE WHEN v_command LIKE '%.approve' THEN 'approved' ELSE 'created' END,
      (p_envelope->>'operation_id')::uuid,v_before,v_result);
    v_result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','accounting.payroll.roster.changed','payload',v_result)),
      COALESCE(v_end,(v_result->>'period_end')::date,bar_local.current_business_date()));
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_result,'result',v_result);
  EXCEPTION
    WHEN unique_violation THEN
      v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'DUPLICATE_RECORD','A payroll roster version conflicts with an existing record.');
      RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
      v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
      RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_payroll_roster(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_payroll_roster(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_payroll_roster(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES('cmd_accounting_payroll_roster') ON CONFLICT DO NOTHING;

CREATE FUNCTION bar_local.payroll_roster_snapshot(p_business_id uuid,p_outlet_id uuid,p_period_start date,p_period_end date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('staff_id',s.id,'staff_name',s.display_name,
    'disposition_id',d.id,'disposition_version',d.version,'disposition',d.disposition,'reason',d.reason,
    'approved_by',d.approved_by,'approved_at',d.approved_at,
    'terms_id',terms.id,'terms_version',terms.version,'time_input_id',ti.id,'time_input_version',ti.version)
    ORDER BY s.id),'[]'::jsonb)
  FROM bar_local.staff s
  JOIN bar_local.payroll_roster_dispositions d ON d.business_id=s.business_id AND d.outlet_id=p_outlet_id
    AND d.staff_id=s.id AND d.period_start=p_period_start AND d.period_end=p_period_end AND d.status='approved'
  LEFT JOIN bar_local.payroll_terms_versions terms ON d.disposition='included' AND terms.business_id=d.business_id AND terms.outlet_id=d.outlet_id
    AND terms.staff_id=d.staff_id AND terms.status='approved' AND terms.effective_from<=p_period_start
    AND (terms.effective_to IS NULL OR terms.effective_to>=p_period_end)
  LEFT JOIN bar_local.payroll_time_inputs ti ON d.disposition='included' AND ti.business_id=d.business_id AND ti.outlet_id=d.outlet_id
    AND ti.staff_id=d.staff_id AND ti.period_start=p_period_start AND ti.period_end=p_period_end AND ti.status='approved'
  WHERE s.business_id=p_business_id AND s.status='active'
$$;
ALTER FUNCTION bar_local.payroll_roster_snapshot(uuid,uuid,date,date) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.payroll_roster_snapshot(uuid,uuid,date,date) FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.guard_payroll_roster_run_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE v_active integer; v_approved integer; v_pending integer; v_roster jsonb;
BEGIN
  IF TG_OP='INSERT' AND NEW.calculation_version='local-payroll-v1' THEN
    SELECT count(*) INTO v_active FROM bar_local.staff WHERE business_id=NEW.business_id AND status='active';
    SELECT count(*) INTO v_approved FROM bar_local.payroll_roster_dispositions d JOIN bar_local.staff s ON s.id=d.staff_id
      WHERE d.business_id=NEW.business_id AND d.outlet_id=NEW.outlet_id AND d.period_start=NEW.period_start
        AND d.period_end=NEW.period_end AND d.status='approved' AND s.status='active';
    SELECT count(*) INTO v_pending FROM bar_local.payroll_roster_dispositions d JOIN bar_local.staff s ON s.id=d.staff_id
      WHERE d.business_id=NEW.business_id AND d.outlet_id=NEW.outlet_id AND d.period_start=NEW.period_start
        AND d.period_end=NEW.period_end AND d.status='pending' AND s.status='active';
    IF v_pending>0 THEN PERFORM bar_local.raise_business('PAYROLL_ROSTER_PENDING','Resolve pending roster approvals before calculating payroll.'); END IF;
    IF v_active=0 OR v_approved<>v_active THEN
      PERFORM bar_local.raise_business('PAYROLL_ROSTER_INCOMPLETE','Every active employee needs an approved included or excluded disposition for this outlet and period.');
    END IF;
    IF EXISTS(SELECT 1 FROM bar_local.payroll_roster_dispositions d JOIN bar_local.staff s ON s.id=d.staff_id
      WHERE d.business_id=NEW.business_id AND d.outlet_id=NEW.outlet_id AND d.period_start=NEW.period_start
        AND d.period_end=NEW.period_end AND d.status='approved' AND s.status='active'
        AND d.disposition='included' AND (
          (SELECT count(*) FROM bar_local.payroll_terms_versions t WHERE t.business_id=d.business_id AND t.outlet_id=d.outlet_id
            AND t.staff_id=d.staff_id AND t.status='approved' AND t.effective_from<=NEW.period_start
            AND (t.effective_to IS NULL OR t.effective_to>=NEW.period_end))<>1
          OR NOT EXISTS(SELECT 1 FROM bar_local.payroll_time_inputs ti WHERE ti.business_id=d.business_id AND ti.outlet_id=d.outlet_id
            AND ti.staff_id=d.staff_id AND ti.period_start=NEW.period_start AND ti.period_end=NEW.period_end AND ti.status='approved')
          OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.calculation_snapshot->'lines') x WHERE x.value->>'staff_id'=d.staff_id::text))) THEN
      PERFORM bar_local.raise_business('PAYROLL_ROSTER_INCOMPLETE','An included employee is missing approved terms, approved hours or a calculated line.');
    END IF;
    IF EXISTS(SELECT 1 FROM bar_local.payroll_roster_dispositions d JOIN bar_local.staff s ON s.id=d.staff_id
      WHERE d.business_id=NEW.business_id AND d.outlet_id=NEW.outlet_id AND d.period_start=NEW.period_start
        AND d.period_end=NEW.period_end AND d.status='approved' AND s.status='active' AND d.disposition='excluded'
        AND EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.calculation_snapshot->'lines') x WHERE x.value->>'staff_id'=d.staff_id::text)) THEN
      PERFORM bar_local.raise_business('PAYROLL_ROSTER_CONFLICT','An excluded employee appears in the calculation. Review approved time and pay inputs before retrying.');
    END IF;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.calculation_snapshot->'lines') x
      WHERE NOT EXISTS(SELECT 1 FROM bar_local.payroll_roster_dispositions d WHERE d.business_id=NEW.business_id
        AND d.outlet_id=NEW.outlet_id AND d.staff_id=(x.value->>'staff_id')::uuid AND d.period_start=NEW.period_start
        AND d.period_end=NEW.period_end AND d.status='approved' AND d.disposition='included')) THEN
      PERFORM bar_local.raise_business('PAYROLL_ROSTER_CONFLICT','A calculated line has no matching approved included disposition.');
    END IF;
    v_roster:=bar_local.payroll_roster_snapshot(NEW.business_id,NEW.outlet_id,NEW.period_start,NEW.period_end);
    IF jsonb_typeof(NEW.calculation_snapshot->'roster')<>'array' OR NEW.calculation_snapshot->'roster' IS DISTINCT FROM v_roster THEN
      PERFORM bar_local.raise_business('PAYROLL_ROSTER_SNAPSHOT_INVALID','The calculation does not match the approved employee roster. Refresh and calculate again.');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.guard_payroll_roster_run_insert() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_payroll_roster_run_insert() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER payroll_roster_complete_before_run BEFORE INSERT ON bar_local.payroll_runs
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_payroll_roster_run_insert();

CREATE FUNCTION bar_local.guard_payroll_roster_finalise()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF OLD.status='prepared' AND NEW.status='finalised' THEN
    IF jsonb_typeof(OLD.calculation_snapshot->'roster')<>'array'
       OR COALESCE(CASE WHEN jsonb_typeof(OLD.calculation_snapshot->'roster')='array'
            THEN jsonb_array_length(OLD.calculation_snapshot->'roster') END,0)=0
       OR OLD.snapshot_hash<>bar_local.sha256_hex(bar_local.canonical_jsonb_text(OLD.calculation_snapshot)) THEN
      PERFORM bar_local.raise_business('PAYROLL_ROSTER_INCOMPLETE','This payroll run has no complete verified roster snapshot. It cannot be posted.');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.guard_payroll_roster_finalise() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_payroll_roster_finalise() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER payroll_roster_finalise_guard BEFORE UPDATE OF status ON bar_local.payroll_runs
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_payroll_roster_finalise();

CREATE FUNCTION bar_local.guard_payroll_roster_export()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE v_run bar_local.payroll_runs%ROWTYPE;
BEGIN
  SELECT * INTO v_run FROM bar_local.payroll_runs WHERE id=NEW.payroll_run_id
    AND business_id=NEW.business_id AND outlet_id=NEW.outlet_id;
  IF NOT FOUND OR jsonb_typeof(v_run.calculation_snapshot->'roster')<>'array'
     OR COALESCE(CASE WHEN jsonb_typeof(v_run.calculation_snapshot->'roster')='array'
          THEN jsonb_array_length(v_run.calculation_snapshot->'roster') END,0)=0
     OR v_run.snapshot_hash<>bar_local.sha256_hex(bar_local.canonical_jsonb_text(v_run.calculation_snapshot)) THEN
    PERFORM bar_local.raise_business('PAYROLL_ROSTER_INCOMPLETE','This payroll run has no complete verified roster snapshot. It cannot be exported.');
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.guard_payroll_roster_export() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_payroll_roster_export() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER payroll_roster_export_guard BEFORE INSERT ON bar_local.payroll_export_batches
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_payroll_roster_export();

-- A dedicated calculate function reuses the original versioned calculation,
-- but only includes employees explicitly approved as included. The complete
-- inclusion/exclusion roster is frozen inside the same hashed snapshot.
CREATE FUNCTION bar_local.cmd_accounting_payroll_run_calculate(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context; v_claim record; v_seq record;
  v_payload jsonb:=p_envelope->'payload'; v_run bar_local.payroll_runs%ROWTYPE;
  v_config bar_local.payroll_config_versions%ROWTYPE; v_terms bar_local.payroll_terms_versions%ROWTYPE;
  v_input bar_local.payroll_time_inputs%ROWTYPE; v_account bar_local.accounting_accounts%ROWTYPE;
  v_start date; v_end date; v_pay_date date; v_roster jsonb; v_line jsonb; v_lines jsonb:='[]'::jsonb;
  v_line_no integer:=0; v_gross numeric(14,2); v_tax numeric(14,2); v_social numeric(14,2);
  v_pension numeric(14,2); v_health numeric(14,2); v_deductions numeric(14,2); v_net numeric(14,2);
  v_gross_total numeric(14,2):=0; v_deductions_total numeric(14,2):=0; v_snapshot jsonb; v_hash text;
  v_run_id uuid; v_month date; v_result jsonb; v_error jsonb; v_code text; v_message text;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'accounting.manage');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result); END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  BEGIN
    SELECT * INTO v_seq FROM bar_local.allocate_sequence();
    IF COALESCE(v_payload->>'period_start','') !~ '^\d{4}-\d{2}-\d{2}$'
       OR COALESCE(v_payload->>'period_end','') !~ '^\d{4}-\d{2}-\d{2}$'
       OR COALESCE(v_payload->>'pay_date','') !~ '^\d{4}-\d{2}-\d{2}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Payroll start, end and pay dates are required.');
    END IF;
    v_start:=(v_payload->>'period_start')::date; v_end:=(v_payload->>'period_end')::date; v_pay_date:=(v_payload->>'pay_date')::date;
    IF v_end<v_start OR v_pay_date<v_end THEN PERFORM bar_local.raise_business('VALIDATION_FAILED','Payroll dates must be in start, end and pay-date order.'); END IF;
    IF COALESCE(v_payload->>'expense_account_code','')='' OR COALESCE(v_payload->>'payable_account_code','')=''
       OR v_payload->>'expense_account_code'=v_payload->>'payable_account_code' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose separate active payroll expense and payable accounts.');
    END IF;
    SELECT * INTO v_account FROM bar_local.accounting_accounts WHERE code=v_payload->>'expense_account_code' AND active AND type='expense';
    IF NOT FOUND THEN PERFORM bar_local.raise_business('ACCOUNT_NOT_FOUND','Choose an active payroll expense account.'); END IF;
    SELECT * INTO v_account FROM bar_local.accounting_accounts WHERE code=v_payload->>'payable_account_code' AND active AND type='liability';
    IF NOT FOUND THEN PERFORM bar_local.raise_business('ACCOUNT_NOT_FOUND','Choose an active payroll payable liability account.'); END IF;
    IF NULLIF(v_payload->>'deductions_account_code','') IS NOT NULL THEN
      SELECT * INTO v_account FROM bar_local.accounting_accounts WHERE code=v_payload->>'deductions_account_code' AND active AND type='liability';
      IF NOT FOUND THEN PERFORM bar_local.raise_business('ACCOUNT_NOT_FOUND','Choose an active deductions payable liability account.'); END IF;
    END IF;
    PERFORM bar_local.assert_period_open(v_pay_date);
    SELECT * INTO v_config FROM bar_local.payroll_config_versions WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
      AND status='approved' AND effective_from<=v_start AND (effective_to IS NULL OR effective_to>=v_end) FOR SHARE;
    IF NOT FOUND THEN PERFORM bar_local.raise_business('PAYROLL_CONFIG_MISSING','No independently approved payroll rules cover the full pay period.'); END IF;
    PERFORM bar_local.payroll_tax_for(v_config.tax_brackets,0);
    IF (SELECT count(*) FROM bar_local.payroll_config_versions WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
      AND status='approved' AND effective_from<=v_start AND (effective_to IS NULL OR effective_to>=v_end))<>1 THEN
      PERFORM bar_local.raise_business('PAYROLL_CONFIG_AMBIGUOUS','More than one approved payroll ruleset covers this period. Resolve its effective dates.');
    END IF;
    IF EXISTS(SELECT 1 FROM bar_local.payroll_runs WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
      AND period_start=v_start AND period_end=v_end) THEN PERFORM bar_local.raise_business('PAYROLL_PERIOD_EXISTS','A payroll snapshot already exists for this outlet and period.'); END IF;
    IF EXISTS(SELECT 1 FROM bar_local.payroll_roster_dispositions d JOIN bar_local.staff s ON s.id=d.staff_id
      WHERE d.business_id=v_ctx.business_id AND d.outlet_id=v_ctx.outlet_id AND d.period_start=v_start AND d.period_end=v_end
        AND d.status='pending' AND s.status='active') THEN
      PERFORM bar_local.raise_business('PAYROLL_ROSTER_PENDING','Resolve pending roster approvals before calculating payroll.');
    END IF;
    IF (SELECT count(*) FROM bar_local.staff WHERE business_id=v_ctx.business_id AND status='active')=0
       OR (SELECT count(*) FROM bar_local.payroll_roster_dispositions d JOIN bar_local.staff s ON s.id=d.staff_id
         WHERE d.business_id=v_ctx.business_id AND d.outlet_id=v_ctx.outlet_id AND d.period_start=v_start AND d.period_end=v_end
           AND d.status='approved' AND s.status='active') <>
          (SELECT count(*) FROM bar_local.staff WHERE business_id=v_ctx.business_id AND status='active') THEN
      PERFORM bar_local.raise_business('PAYROLL_ROSTER_INCOMPLETE','Every active employee needs an approved included or excluded disposition for this outlet and period.');
    END IF;
    IF EXISTS(SELECT 1 FROM bar_local.payroll_roster_dispositions d JOIN bar_local.staff s ON s.id=d.staff_id
      WHERE d.business_id=v_ctx.business_id AND d.outlet_id=v_ctx.outlet_id AND d.period_start=v_start AND d.period_end=v_end
        AND d.status='approved' AND s.status='active' AND d.disposition='included'
        AND ((SELECT count(*) FROM bar_local.payroll_terms_versions t WHERE t.business_id=d.business_id AND t.outlet_id=d.outlet_id
           AND t.staff_id=d.staff_id AND t.status='approved' AND t.effective_from<=v_start
           AND (t.effective_to IS NULL OR t.effective_to>=v_end))<>1
         OR EXISTS(SELECT 1 FROM bar_local.payroll_terms_versions t WHERE t.business_id=d.business_id AND t.outlet_id=d.outlet_id
           AND t.staff_id=d.staff_id AND t.status='approved' AND t.effective_from<=v_end
           AND (t.effective_to IS NULL OR t.effective_to>=v_start)
           AND NOT (t.effective_from<=v_start AND (t.effective_to IS NULL OR t.effective_to>=v_end)))
         OR NOT EXISTS(SELECT 1 FROM bar_local.payroll_time_inputs ti WHERE ti.business_id=d.business_id AND ti.outlet_id=d.outlet_id
           AND ti.staff_id=d.staff_id AND ti.period_start=v_start AND ti.period_end=v_end AND ti.status='approved'))) THEN
      PERFORM bar_local.raise_business('PAYROLL_ROSTER_INCOMPLETE','An included employee needs exactly one full-period approved pay-terms version and independently approved hours.');
    END IF;
    IF v_start<>date_trunc('month',v_start)::date OR v_end<>(date_trunc('month',v_start)+interval '1 month - 1 day')::date THEN
      IF EXISTS(SELECT 1 FROM bar_local.payroll_roster_dispositions d JOIN bar_local.payroll_terms_versions t
        ON t.business_id=d.business_id AND t.outlet_id=d.outlet_id AND t.staff_id=d.staff_id AND t.status='approved'
        JOIN bar_local.staff s ON s.id=d.staff_id WHERE d.business_id=v_ctx.business_id AND d.outlet_id=v_ctx.outlet_id
          AND d.period_start=v_start AND d.period_end=v_end AND d.status='approved' AND d.disposition='included'
          AND s.status='active' AND t.effective_from<=v_start AND (t.effective_to IS NULL OR t.effective_to>=v_end)
          AND t.pay_type='monthly_salary') THEN
        PERFORM bar_local.raise_business('PAYROLL_SALARY_PERIOD_UNSUPPORTED','Monthly salary can only be calculated for a complete calendar month.');
      END IF;
    END IF;
    v_roster:=bar_local.payroll_roster_snapshot(v_ctx.business_id,v_ctx.outlet_id,v_start,v_end);
    IF jsonb_array_length(v_roster)<>(SELECT count(*) FROM bar_local.staff WHERE business_id=v_ctx.business_id AND status='active') THEN
      PERFORM bar_local.raise_business('PAYROLL_ROSTER_INCOMPLETE','The approved employee roster changed while payroll was loading. Refresh it before calculating.');
    END IF;
    FOR v_terms IN SELECT t.* FROM bar_local.payroll_terms_versions t
      JOIN bar_local.payroll_roster_dispositions d ON d.business_id=t.business_id AND d.outlet_id=t.outlet_id AND d.staff_id=t.staff_id
        AND d.period_start=v_start AND d.period_end=v_end AND d.status='approved' AND d.disposition='included'
      JOIN bar_local.staff s ON s.id=t.staff_id
      WHERE t.business_id=v_ctx.business_id AND t.outlet_id=v_ctx.outlet_id AND t.status='approved' AND s.status='active'
        AND t.effective_from<=v_start AND (t.effective_to IS NULL OR t.effective_to>=v_end)
      ORDER BY t.staff_id FOR SHARE OF t,d,s
    LOOP
      SELECT * INTO v_input FROM bar_local.payroll_time_inputs WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
        AND staff_id=v_terms.staff_id AND period_start=v_start AND period_end=v_end AND status='approved' FOR SHARE;
      IF NOT FOUND THEN PERFORM bar_local.raise_business('PAYROLL_TIME_INPUT_MISSING','An included employee is missing approved time. Refresh and retry.'); END IF;
      IF v_terms.pay_type='hourly' THEN
        v_gross:=round(v_terms.hourly_rate*(v_input.regular_hours+v_input.overtime_hours*v_terms.overtime_multiplier),2);
      ELSE
        v_gross:=round(v_terms.monthly_salary+(v_terms.monthly_salary/v_terms.standard_monthly_hours)*v_input.overtime_hours*v_terms.overtime_multiplier,2);
      END IF;
      v_tax:=bar_local.payroll_tax_for(v_config.tax_brackets,v_gross);
      v_social:=round(v_gross*v_config.social_security_rate_percent/100,2);
      v_pension:=round(v_gross*v_config.pension_rate_percent/100,2); v_health:=v_config.health_fixed_amount;
      v_deductions:=v_tax+v_social+v_pension+v_health;
      IF v_deductions>v_gross THEN PERFORM bar_local.raise_business('PAYROLL_DEDUCTIONS_EXCEED_GROSS','Configured deductions exceed gross pay. Review approved configuration; no run was created.'); END IF;
      v_net:=v_gross-v_deductions; v_line_no:=v_line_no+1;
      v_line:=jsonb_build_object('employee_ref',v_terms.staff_id::text,'staff_id',v_terms.staff_id,
        'staff_name',(SELECT display_name FROM bar_local.staff WHERE id=v_terms.staff_id),'terms_id',v_terms.id,
        'terms_version',v_terms.version,'pay_type',v_terms.pay_type,'hourly_rate',v_terms.hourly_rate,
        'monthly_salary',v_terms.monthly_salary,'overtime_multiplier',v_terms.overtime_multiplier,
        'standard_monthly_hours',v_terms.standard_monthly_hours,'terms_approved_by',v_terms.approved_by,
        'time_input_id',v_input.id,'time_input_version',v_input.version,'regular_hours',v_input.regular_hours,
        'overtime_hours',v_input.overtime_hours,'time_source_reference',v_input.source_reference,'time_approved_by',v_input.approved_by,
        'gross',v_gross,'tax',v_tax,'social_security',v_social,'pension',v_pension,'health_fixed',v_health,
        'deductions',v_deductions,'net',v_net,'currency',v_config.currency,
        'payment',jsonb_build_object('payment_reference',v_terms.payment_reference,'bank_account_name',v_terms.bank_account_name,
          'bank_account_number',v_terms.bank_account_number,'bank_branch_code',v_terms.bank_branch_code));
      v_lines:=v_lines||jsonb_build_array(v_line); v_gross_total:=v_gross_total+v_gross; v_deductions_total:=v_deductions_total+v_deductions;
    END LOOP;
    IF v_line_no=0 THEN PERFORM bar_local.raise_business('PAYROLL_EMPTY','No employee is explicitly included with approved terms and hours for this period.'); END IF;
    v_snapshot:=jsonb_build_object('calculation_version','local-payroll-v1','calculation_config_id',v_config.id,
      'rule_version',v_config.rule_version,'jurisdiction_code',v_config.jurisdiction_code,
      'source_reference',v_config.source_reference,'source_document_hash',v_config.source_document_hash,
      'config_effective_from',v_config.effective_from,'config_effective_to',v_config.effective_to,
      'tax_brackets',v_config.tax_brackets,'social_security_rate_percent',v_config.social_security_rate_percent,
      'pension_rate_percent',v_config.pension_rate_percent,'health_fixed_amount',v_config.health_fixed_amount,
      'config_approved_by',v_config.approved_by,'currency',v_config.currency,'period_start',v_start,
      'period_end',v_end,'pay_date',v_pay_date,
      'calculation_method','Business-configured progressive bands and contribution percentages; hourly or monthly salary plus approved overtime.',
      'statutory_compliance_claim',false,'line_count',v_line_no,'gross_total',v_gross_total,
      'deductions_total',v_deductions_total,'net_total',v_gross_total-v_deductions_total,'lines',v_lines,'roster',v_roster);
    v_hash:=bar_local.sha256_hex(bar_local.canonical_jsonb_text(v_snapshot));
    INSERT INTO bar_local.payroll_runs(business_id,outlet_id,period_start,period_end,pay_date,status,gross_total,
      deductions_total,net_total,expense_account_code,payable_account_code,deductions_account_code,snapshot_hash,
      calculation_config_id,calculation_version,calculation_snapshot,created_by,prepared_by,prepared_at,operation_id)
    VALUES(v_ctx.business_id,v_ctx.outlet_id,v_start,v_end,v_pay_date,'prepared',v_gross_total,v_deductions_total,
      v_gross_total-v_deductions_total,v_payload->>'expense_account_code',v_payload->>'payable_account_code',
      NULLIF(v_payload->>'deductions_account_code',''),v_hash,v_config.id,'local-payroll-v1',v_snapshot,
      v_ctx.staff_id,v_ctx.staff_id,now(),(p_envelope->>'operation_id')::uuid) RETURNING id INTO v_run_id;
    v_line_no:=0;
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines) LOOP
      v_line_no:=v_line_no+1;
      INSERT INTO bar_local.payroll_lines(payroll_run_id,line_number,employee_ref,gross,deductions,net,staff_id,calculation_detail)
      VALUES(v_run_id,v_line_no,v_line->>'employee_ref',(v_line->>'gross')::numeric,(v_line->>'deductions')::numeric,
        (v_line->>'net')::numeric,(v_line->>'staff_id')::uuid,v_line);
    END LOOP;
    v_result:=jsonb_build_object('payroll_run_id',v_run_id,'status','prepared','version',1,'line_count',v_line_no,
      'roster_count',jsonb_array_length(v_roster),'included_count',v_line_no,'excluded_count',jsonb_array_length(v_roster)-v_line_no,
      'gross_total',v_gross_total,'deductions_total',v_deductions_total,'net_total',v_gross_total-v_deductions_total,
      'snapshot_hash',v_hash,'calculation_version','local-payroll-v1','payment_status','external_required','filing_status','external_required');
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'accounting.payroll.run.calculated',(p_envelope->>'operation_id')::uuid,NULL,v_result);
    v_result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','accounting.payroll.run.calculated','payload',v_result)),v_pay_date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_result,'result',v_result);
  EXCEPTION
    WHEN unique_violation THEN
      v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'DUPLICATE_RECORD','A payroll run conflicts with an existing outlet period.');
      RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
      v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
      RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_payroll_run_calculate(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_payroll_run_calculate(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_payroll_run_calculate(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES('cmd_accounting_payroll_run_calculate') ON CONFLICT DO NOTHING;

-- Add roster reads without changing the original Payroll summary/detail query.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_payroll_roster;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_payroll_roster(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context; v_outlet uuid; v_scope jsonb; v_watermark bigint; v_data jsonb;
  v_start date; v_end date; v_run bar_local.payroll_runs%ROWTYPE; v_record_id uuid;
  v_limit integer:=200; v_count integer:=0; v_has_more boolean:=false; v_cursor text; v_next_cursor text;
  v_parts text[]; v_cursor_staff uuid; v_cursor_version integer; v_cursor_id uuid; v_last jsonb;
BEGIN
  IF p_query NOT IN ('accounting.payroll.roster','accounting.payroll.roster.snapshot') THEN
    RETURN bar_local.query_dispatch_before_payroll_roster(p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  v_ctx:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'accounting.manage');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  v_outlet:=bar_local.query_outlet(v_ctx,COALESCE(p_filters,'{}'::jsonb));
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_scope:=jsonb_build_object('business_id',v_ctx.business_id,'outlet_id',v_outlet,'actor_staff_id',v_ctx.staff_id,
    'role',v_ctx.role,'device_id',v_ctx.device_id);
  IF p_query='accounting.payroll.roster' THEN
    IF COALESCE(p_filters->>'period_start','') !~ '^\d{4}-\d{2}-\d{2}$'
       OR COALESCE(p_filters->>'period_end','') !~ '^\d{4}-\d{2}-\d{2}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Select the exact payroll period before reviewing its employee roster.');
    END IF;
    v_start:=(p_filters->>'period_start')::date; v_end:=(p_filters->>'period_end')::date;
    IF v_end<v_start THEN PERFORM bar_local.raise_business('VALIDATION_FAILED','Payroll period end must not be before its start.'); END IF;
    IF p_filters ? 'limit' THEN
      IF COALESCE(p_filters->>'limit','') !~ '^[1-9][0-9]{0,2}$' OR (p_filters->>'limit')::integer>200 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Payroll roster pages must request between one and two hundred rows.');
      END IF;
      v_limit:=(p_filters->>'limit')::integer;
    END IF;
    v_cursor:=NULLIF(p_filters->>'cursor','');
    IF v_cursor IS NOT NULL THEN
      v_parts:=string_to_array(v_cursor,':');
      IF cardinality(v_parts)<>3 OR v_parts[1] !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         OR v_parts[2] !~ '^[1-9][0-9]{0,8}$'
         OR v_parts[3] !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','The payroll roster page cursor is invalid. Refresh the selected period.');
      END IF;
      v_cursor_staff:=v_parts[1]::uuid; v_cursor_version:=v_parts[2]::integer; v_cursor_id:=v_parts[3]::uuid;
    END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id',r.id,'staff_id',r.staff_id,'period_start',r.period_start,
      'period_end',r.period_end,'version',r.version,'disposition',r.disposition,'reason',r.reason,'status',r.status,
      'created_by',r.created_by,'approved_by',r.approved_by,'approved_at',r.approved_at)
      ORDER BY r.staff_id,r.version DESC,r.id),'[]'::jsonb),count(*) INTO v_data,v_count
    FROM (SELECT d.* FROM bar_local.payroll_roster_dispositions d
      WHERE d.business_id=v_ctx.business_id AND d.outlet_id=v_outlet AND d.period_start=v_start AND d.period_end=v_end
        AND (v_cursor_staff IS NULL OR d.staff_id>v_cursor_staff OR (d.staff_id=v_cursor_staff
          AND (d.version<v_cursor_version OR (d.version=v_cursor_version AND d.id>v_cursor_id))))
      ORDER BY d.staff_id,d.version DESC,d.id LIMIT v_limit+1) r;
    IF v_count>v_limit THEN
      v_data:=(SELECT COALESCE(jsonb_agg(page.value ORDER BY page.ordinality),'[]'::jsonb)
        FROM jsonb_array_elements(v_data) WITH ORDINALITY page(value,ordinality) WHERE page.ordinality<=v_limit);
      v_last:=v_data->(v_limit-1); v_has_more:=true;
      v_next_cursor:=(v_last->>'staff_id')||':'||(v_last->>'version')||':'||(v_last->>'id');
    END IF;
  ELSE
    IF COALESCE(p_filters->>'record_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Select one payroll snapshot to review.');
    END IF;
    v_record_id:=(p_filters->>'record_id')::uuid;
    SELECT * INTO v_run FROM bar_local.payroll_runs WHERE id=v_record_id AND business_id=v_ctx.business_id AND outlet_id=v_outlet;
    IF NOT FOUND THEN PERFORM bar_local.raise_business('PAYROLL_RUN_NOT_FOUND','The payroll snapshot is not in this outlet.'); END IF;
    IF v_run.calculation_snapshot IS NULL THEN
      v_data:=jsonb_build_array(jsonb_build_object('payroll_run_id',v_run.id,'snapshot_hash',v_run.snapshot_hash,
        'period_start',v_run.period_start,'period_end',v_run.period_end,'roster',NULL));
    ELSE
      IF v_run.snapshot_hash IS NULL OR v_run.snapshot_hash<>bar_local.sha256_hex(bar_local.canonical_jsonb_text(v_run.calculation_snapshot)) THEN
        PERFORM bar_local.raise_business('PAYROLL_SNAPSHOT_INVALID','The payroll snapshot failed its integrity check.');
      END IF;
      v_data:=jsonb_build_array(jsonb_build_object('payroll_run_id',v_run.id,'snapshot_hash',v_run.snapshot_hash,
        'period_start',v_run.period_start,'period_end',v_run.period_end,'roster',v_run.calculation_snapshot->'roster'));
    END IF;
  END IF;
  RETURN jsonb_build_object('data',v_data,'complete',true,'unavailable','[]'::jsonb,
    'pagination',jsonb_build_object('has_more',v_has_more,'next_cursor',v_next_cursor),'snapshot_watermark',v_watermark,
    'scope',v_scope,'as_of',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;

