-- Local Payroll parity for the original Accounting Pro page. Rates and tax
-- rules are supplied by the business, independently approved, versioned and
-- frozen into each run. This software does not supply statutory rules or
-- perform bank settlement or government filing.

CREATE TABLE bar_local.payroll_terms_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  staff_id uuid NOT NULL REFERENCES bar_local.staff(id),
  version integer NOT NULL CHECK (version >= 1),
  effective_from date NOT NULL,
  effective_to date,
  pay_type text NOT NULL CHECK (pay_type IN ('hourly','monthly_salary')),
  hourly_rate numeric(14,4) NOT NULL,
  monthly_salary numeric(14,2) NOT NULL,
  overtime_multiplier numeric(8,4) NOT NULL CHECK (overtime_multiplier > 0 AND overtime_multiplier <= 5),
  standard_monthly_hours numeric(8,2) NOT NULL CHECK (standard_monthly_hours > 0 AND standard_monthly_hours <= 744),
  payment_reference text,
  bank_account_name text,
  bank_account_number text,
  bank_branch_code text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved')),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  approved_by uuid REFERENCES bar_local.staff(id),
  approved_at timestamptz,
  create_operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  approval_operation_id uuid UNIQUE REFERENCES bar_local.operations(operation_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CHECK ((pay_type = 'hourly' AND hourly_rate > 0 AND monthly_salary = 0)
      OR (pay_type = 'monthly_salary' AND monthly_salary > 0 AND hourly_rate = 0)),
  CHECK (status <> 'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL
      AND approval_operation_id IS NOT NULL AND approved_by <> created_by)),
  UNIQUE (business_id, outlet_id, staff_id, version)
);
ALTER TABLE bar_local.payroll_terms_versions OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.payroll_terms_versions FROM PUBLIC, bar_local_runtime;
CREATE INDEX payroll_terms_scope_effective ON bar_local.payroll_terms_versions
  (business_id, outlet_id, staff_id, effective_from, effective_to, status);

CREATE TABLE bar_local.payroll_config_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  version integer NOT NULL CHECK (version >= 1),
  jurisdiction_code text NOT NULL CHECK (length(btrim(jurisdiction_code)) BETWEEN 2 AND 16),
  rule_version text NOT NULL CHECK (length(btrim(rule_version)) BETWEEN 1 AND 80),
  effective_from date NOT NULL,
  effective_to date,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  tax_brackets jsonb NOT NULL CHECK (jsonb_typeof(tax_brackets) = 'array'),
  social_security_rate_percent numeric(8,4) NOT NULL CHECK (social_security_rate_percent >= 0 AND social_security_rate_percent <= 100),
  pension_rate_percent numeric(8,4) NOT NULL CHECK (pension_rate_percent >= 0 AND pension_rate_percent <= 100),
  health_fixed_amount numeric(14,2) NOT NULL CHECK (health_fixed_amount >= 0),
  source_reference text NOT NULL CHECK (length(btrim(source_reference)) BETWEEN 3 AND 240),
  source_document_hash text NOT NULL CHECK (source_document_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved')),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  approved_by uuid REFERENCES bar_local.staff(id),
  approved_at timestamptz,
  create_operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  approval_operation_id uuid UNIQUE REFERENCES bar_local.operations(operation_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CHECK (status <> 'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL
      AND approval_operation_id IS NOT NULL AND approved_by <> created_by)),
  UNIQUE (business_id, outlet_id, version)
);
ALTER TABLE bar_local.payroll_config_versions OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.payroll_config_versions FROM PUBLIC, bar_local_runtime;
CREATE INDEX payroll_config_scope_effective ON bar_local.payroll_config_versions
  (business_id, outlet_id, effective_from, effective_to, status);

CREATE TABLE bar_local.payroll_time_inputs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  staff_id uuid NOT NULL REFERENCES bar_local.staff(id),
  period_start date NOT NULL,
  period_end date NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  regular_hours numeric(9,2) NOT NULL CHECK (regular_hours >= 0 AND regular_hours <= 744),
  overtime_hours numeric(9,2) NOT NULL CHECK (overtime_hours >= 0 AND overtime_hours <= 744),
  source_reference text NOT NULL CHECK (length(btrim(source_reference)) BETWEEN 3 AND 240),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','superseded')),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  approved_by uuid REFERENCES bar_local.staff(id),
  approved_at timestamptz,
  create_operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  approval_operation_id uuid UNIQUE REFERENCES bar_local.operations(operation_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start),
  CHECK (status NOT IN ('approved','superseded') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL
      AND approval_operation_id IS NOT NULL AND approved_by <> created_by)),
  UNIQUE (business_id, outlet_id, staff_id, period_start, period_end, version)
);
ALTER TABLE bar_local.payroll_time_inputs OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.payroll_time_inputs FROM PUBLIC, bar_local_runtime;
CREATE UNIQUE INDEX payroll_time_one_approved_period ON bar_local.payroll_time_inputs
  (business_id, outlet_id, staff_id, period_start, period_end) WHERE status = 'approved';
CREATE INDEX payroll_time_scope_period ON bar_local.payroll_time_inputs
  (business_id, outlet_id, period_start, period_end, status);

ALTER TABLE bar_local.payroll_runs
  ADD COLUMN calculation_config_id uuid REFERENCES bar_local.payroll_config_versions(id),
  ADD COLUMN calculation_version text,
  ADD COLUMN calculation_snapshot jsonb;
ALTER TABLE bar_local.payroll_lines
  ADD COLUMN staff_id uuid REFERENCES bar_local.staff(id),
  ADD COLUMN calculation_detail jsonb;
CREATE UNIQUE INDEX payroll_runs_one_local_snapshot_per_period
  ON bar_local.payroll_runs(business_id,outlet_id,period_start,period_end)
  WHERE calculation_snapshot IS NOT NULL;

CREATE TABLE bar_local.payroll_export_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  payroll_run_id uuid NOT NULL REFERENCES bar_local.payroll_runs(id),
  export_kind text NOT NULL CHECK (export_kind IN ('payment','register')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 8 AND 500),
  snapshot jsonb NOT NULL,
  snapshot_hash text NOT NULL CHECK (snapshot_hash ~ '^[0-9a-f]{64}$'),
  exported_by uuid NOT NULL REFERENCES bar_local.staff(id),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE bar_local.payroll_export_batches OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.payroll_export_batches FROM PUBLIC, bar_local_runtime;
CREATE INDEX payroll_export_batches_scope ON bar_local.payroll_export_batches
  (business_id, outlet_id, payroll_run_id, created_at DESC);

CREATE FUNCTION bar_local.guard_payroll_snapshot()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IN ('prepared','finalised') AND (NEW.calculation_config_id IS NULL
        OR NEW.calculation_snapshot IS NULL OR NEW.calculation_version IS NULL
        OR NEW.snapshot_hash IS NULL) THEN
      PERFORM bar_local.raise_business('PAYROLL_CALCULATION_REQUIRED',
        'This payroll run has no approved local calculation snapshot. Calculate it from approved terms, rules and time inputs first.');
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.calculation_snapshot IS NOT NULL AND
     (NEW.calculation_snapshot IS DISTINCT FROM OLD.calculation_snapshot
      OR NEW.calculation_config_id IS DISTINCT FROM OLD.calculation_config_id
      OR NEW.calculation_version IS DISTINCT FROM OLD.calculation_version
      OR NEW.snapshot_hash IS DISTINCT FROM OLD.snapshot_hash
      OR NEW.period_start IS DISTINCT FROM OLD.period_start
      OR NEW.period_end IS DISTINCT FROM OLD.period_end
      OR NEW.pay_date IS DISTINCT FROM OLD.pay_date
      OR NEW.gross_total IS DISTINCT FROM OLD.gross_total
      OR NEW.deductions_total IS DISTINCT FROM OLD.deductions_total
      OR NEW.net_total IS DISTINCT FROM OLD.net_total
      OR NEW.expense_account_code IS DISTINCT FROM OLD.expense_account_code
      OR NEW.payable_account_code IS DISTINCT FROM OLD.payable_account_code
      OR NEW.deductions_account_code IS DISTINCT FROM OLD.deductions_account_code
      OR NEW.prepared_by IS DISTINCT FROM OLD.prepared_by
      OR NEW.prepared_at IS DISTINCT FROM OLD.prepared_at) THEN
    PERFORM bar_local.raise_business('PAYROLL_SNAPSHOT_IMMUTABLE',
      'A saved payroll calculation snapshot cannot be changed.');
  END IF;
  IF NEW.status IN ('prepared','finalised') AND (NEW.calculation_config_id IS NULL
      OR NEW.calculation_snapshot IS NULL OR NEW.calculation_version IS NULL
      OR NEW.snapshot_hash IS NULL) THEN
    PERFORM bar_local.raise_business('PAYROLL_CALCULATION_REQUIRED',
      'Legacy manually entered payroll amounts cannot be prepared or posted. Calculate from approved local inputs first.');
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.guard_payroll_snapshot() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_payroll_snapshot() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER payroll_runs_snapshot_guard BEFORE INSERT OR UPDATE ON bar_local.payroll_runs
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_payroll_snapshot();

CREATE FUNCTION bar_local.guard_payroll_line_snapshot()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,bar_local AS $$
DECLARE v_snapshot jsonb;
BEGIN
  SELECT calculation_snapshot INTO v_snapshot FROM bar_local.payroll_runs WHERE id=COALESCE(OLD.payroll_run_id,NEW.payroll_run_id);
  IF v_snapshot IS NOT NULL AND TG_OP <> 'INSERT' THEN
    PERFORM bar_local.raise_business('PAYROLL_SNAPSHOT_IMMUTABLE','A saved payroll line cannot be changed or removed.');
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.guard_payroll_line_snapshot() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_payroll_line_snapshot() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER payroll_lines_snapshot_guard BEFORE UPDATE OR DELETE ON bar_local.payroll_lines
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_payroll_line_snapshot();

CREATE FUNCTION bar_local.guard_payroll_version_approval()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,bar_local AS $$
DECLARE v_old jsonb; v_new jsonb;
BEGIN
  IF TG_OP='DELETE' THEN
    PERFORM bar_local.raise_business('PAYROLL_VERSION_IMMUTABLE','Payroll source versions cannot be deleted.');
    RETURN NULL;
  END IF;
  v_old := to_jsonb(OLD) - ARRAY['status','approved_by','approved_at','approval_operation_id'];
  v_new := to_jsonb(NEW) - ARRAY['status','approved_by','approved_at','approval_operation_id'];
  IF v_old IS DISTINCT FROM v_new OR OLD.status <> 'pending' OR NEW.status <> 'approved' THEN
    IF TG_TABLE_NAME='payroll_time_inputs' AND v_old IS NOT DISTINCT FROM v_new
       AND OLD.status='approved' AND NEW.status='superseded' THEN
      RETURN NEW;
    END IF;
    PERFORM bar_local.raise_business('PAYROLL_VERSION_IMMUTABLE','Payroll source versions may only move from pending to approved.');
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.guard_payroll_version_approval() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_payroll_version_approval() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER payroll_terms_immutable BEFORE UPDATE OR DELETE ON bar_local.payroll_terms_versions
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_payroll_version_approval();
CREATE TRIGGER payroll_config_immutable BEFORE UPDATE OR DELETE ON bar_local.payroll_config_versions
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_payroll_version_approval();
CREATE TRIGGER payroll_time_immutable BEFORE UPDATE OR DELETE ON bar_local.payroll_time_inputs
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_payroll_version_approval();

CREATE FUNCTION bar_local.guard_payroll_export_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,bar_local AS $$
BEGIN
  PERFORM bar_local.raise_business('PAYROLL_EXPORT_IMMUTABLE','An exported payroll file record cannot be changed or deleted.');
  RETURN NULL;
END;
$$;
ALTER FUNCTION bar_local.guard_payroll_export_immutable() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_payroll_export_immutable() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER payroll_export_immutable BEFORE UPDATE OR DELETE ON bar_local.payroll_export_batches
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_payroll_export_immutable();

CREATE FUNCTION bar_local.payroll_tax_for(p_brackets jsonb,p_gross numeric)
RETURNS numeric LANGUAGE plpgsql SET search_path=pg_catalog,bar_local AS $$
DECLARE v_item jsonb; v_index integer:=0; v_count integer; v_from numeric; v_to numeric;
        v_rate numeric; v_previous numeric:=0; v_tax numeric:=0; v_gross numeric:=p_gross;
BEGIN
  IF jsonb_typeof(p_brackets)<>'array' OR jsonb_array_length(p_brackets)=0 THEN
    PERFORM bar_local.raise_business('PAYROLL_RULES_INVALID','Add a complete, explicitly approved set of tax bands before calculating payroll.');
  END IF;
  v_count:=jsonb_array_length(p_brackets);
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_brackets)
  LOOP
    v_index:=v_index+1;
    IF jsonb_typeof(v_item)<>'object' OR COALESCE(v_item->>'from','') !~ '^(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$'
       OR COALESCE(v_item->>'rate_percent','') !~ '^(0|[1-9][0-9]{0,2})(\.[0-9]{1,4})?$' THEN
      PERFORM bar_local.raise_business('PAYROLL_RULES_INVALID','Tax bands must contain numeric from and rate_percent values.');
    END IF;
    v_from:=(v_item->>'from')::numeric;
    v_rate:=(v_item->>'rate_percent')::numeric;
    IF v_from<>v_previous OR v_rate<0 OR v_rate>100 THEN
      PERFORM bar_local.raise_business('PAYROLL_RULES_INVALID','Tax bands must start at zero, be contiguous, and use rates from zero to one hundred percent.');
    END IF;
    IF v_index=v_count THEN
      IF v_item ? 'to' AND v_item->'to' <> 'null'::jsonb AND NULLIF(v_item->>'to','') IS NOT NULL THEN
        PERFORM bar_local.raise_business('PAYROLL_RULES_INVALID','The final tax band must have no upper limit.');
      END IF;
      v_tax:=v_tax + greatest(0,v_gross-v_from)*v_rate/100;
    ELSE
      IF COALESCE(v_item->>'to','') !~ '^(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$' THEN
        PERFORM bar_local.raise_business('PAYROLL_RULES_INVALID','Every non-final tax band needs an upper limit.');
      END IF;
      v_to:=(v_item->>'to')::numeric;
      IF v_to<=v_from THEN
        PERFORM bar_local.raise_business('PAYROLL_RULES_INVALID','Every tax band upper limit must exceed its lower limit.');
      END IF;
      v_tax:=v_tax + greatest(0,least(v_gross,v_to)-v_from)*v_rate/100;
      v_previous:=v_to;
    END IF;
  END LOOP;
  RETURN round(v_tax,2);
END;
$$;
ALTER FUNCTION bar_local.payroll_tax_for(jsonb,numeric) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.payroll_tax_for(jsonb,numeric) FROM PUBLIC,bar_local_runtime;

INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_accounting_payroll_parity') ON CONFLICT DO NOTHING;

CREATE FUNCTION bar_local.cmd_accounting_payroll_parity(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_command text:=COALESCE(p_envelope->>'command','');
  v_payload jsonb:=COALESCE(p_envelope->'payload','{}'::jsonb);
  v_result jsonb;
  v_audit jsonb;
  v_event jsonb;
  v_error jsonb;
  v_code text;
  v_message text;
  v_staff_id uuid;
  v_row_id uuid;
  v_approval_id uuid;
  v_checker uuid;
  v_version integer;
  v_start date;
  v_end date;
  v_pay_date date;
  v_period_start date;
  v_period_end date;
  v_config bar_local.payroll_config_versions%ROWTYPE;
  v_terms bar_local.payroll_terms_versions%ROWTYPE;
  v_input bar_local.payroll_time_inputs%ROWTYPE;
  v_run bar_local.payroll_runs%ROWTYPE;
  v_account bar_local.accounting_accounts%ROWTYPE;
  v_line jsonb;
  v_lines jsonb:='[]'::jsonb;
  v_line_no integer:=0;
  v_gross numeric(14,2);
  v_tax numeric(14,2);
  v_social numeric(14,2);
  v_pension numeric(14,2);
  v_health numeric(14,2);
  v_deductions numeric(14,2);
  v_net numeric(14,2);
  v_gross_total numeric(14,2):=0;
  v_deductions_total numeric(14,2):=0;
  v_snapshot jsonb;
  v_hash text;
  v_run_id uuid;
  v_kind text;
  v_reason text;
  v_export_id uuid;
  v_export jsonb;
  v_tax_rate numeric;
  v_month_hours numeric;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,
    (p_envelope->>'authority_id')::uuid,(p_envelope->>'authority_epoch')::bigint,
    (p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  IF v_command IN ('accounting.payroll.terms.upsert','accounting.payroll.config.upsert',
       'accounting.payroll.time.upsert','accounting.payroll.run.calculate',
       'accounting.payroll.terms.approve','accounting.payroll.config.approve',
       'accounting.payroll.time.approve') THEN
    PERFORM bar_local.assert_capability(v_ctx.capabilities,'accounting.manage');
  ELSIF v_command='accounting.payroll.export' THEN
    PERFORM bar_local.assert_capability(v_ctx.capabilities,'export.manage');
    PERFORM bar_local.assert_capability(v_ctx.capabilities,'accounting.read');
  ELSE
    PERFORM bar_local.raise_business('COMMAND_NOT_REGISTERED','This local payroll action is not registered.');
  END IF;
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  BEGIN
    SELECT * INTO v_seq FROM bar_local.allocate_sequence();
    IF v_command='accounting.payroll.terms.upsert' THEN
      IF COALESCE(v_payload->>'staff_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         OR COALESCE(v_payload->>'effective_from','') !~ '^\d{4}-\d{2}-\d{2}$'
         OR (NULLIF(v_payload->>'effective_to','') IS NOT NULL AND (v_payload->>'effective_to') !~ '^\d{4}-\d{2}-\d{2}$')
         OR v_payload->>'pay_type' NOT IN ('hourly','monthly_salary') THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose a staff member, effective dates and a supported pay type.');
      END IF;
      v_staff_id:=(v_payload->>'staff_id')::uuid;
      v_start:=(v_payload->>'effective_from')::date;
      v_end:=NULLIF(v_payload->>'effective_to','')::date;
      IF v_end IS NOT NULL AND v_end<v_start THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Pay terms end date cannot be before the effective date.');
      END IF;
      IF NOT EXISTS(SELECT 1 FROM bar_local.staff WHERE id=v_staff_id AND business_id=v_ctx.business_id AND status='active') THEN
        PERFORM bar_local.raise_business('PAYROLL_STAFF_NOT_FOUND','Choose an active employee in this local business.');
      END IF;
      PERFORM 1 FROM bar_local.staff WHERE id=v_staff_id AND business_id=v_ctx.business_id FOR UPDATE;
      IF COALESCE(v_payload->>'hourly_rate','') !~ '^(0|[1-9][0-9]{0,9})(\.[0-9]{1,4})?$'
         OR COALESCE(v_payload->>'monthly_salary','') !~ '^(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$'
         OR COALESCE(v_payload->>'overtime_multiplier','') !~ '^(0|[1-9][0-9]?)(\.[0-9]{1,4})?$'
         OR COALESCE(v_payload->>'standard_monthly_hours','') !~ '^(0|[1-9][0-9]{0,2})(\.[0-9]{1,2})?$' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter explicit pay amounts, overtime multiplier and standard monthly hours.');
      END IF;
      IF EXISTS(SELECT 1 FROM bar_local.payroll_terms_versions t
        WHERE t.business_id=v_ctx.business_id AND t.outlet_id=v_ctx.outlet_id AND t.staff_id=v_staff_id
          AND t.status='approved' AND daterange(t.effective_from,COALESCE(t.effective_to+1,'infinity'::date),'[)')
              && daterange(v_start,COALESCE(v_end+1,'infinity'::date),'[)')) THEN
        PERFORM bar_local.raise_business('PAYROLL_TERMS_OVERLAP','Approved pay terms already cover part of these dates. Use a non-overlapping effective range.');
      END IF;
      SELECT COALESCE(max(version),0)+1 INTO v_version FROM bar_local.payroll_terms_versions
       WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND staff_id=v_staff_id;
      INSERT INTO bar_local.payroll_terms_versions(business_id,outlet_id,staff_id,version,effective_from,effective_to,
        pay_type,hourly_rate,monthly_salary,overtime_multiplier,standard_monthly_hours,payment_reference,
        bank_account_name,bank_account_number,bank_branch_code,created_by,create_operation_id)
      VALUES(v_ctx.business_id,v_ctx.outlet_id,v_staff_id,v_version,v_start,v_end,v_payload->>'pay_type',
        (v_payload->>'hourly_rate')::numeric,(v_payload->>'monthly_salary')::numeric,
        (v_payload->>'overtime_multiplier')::numeric,(v_payload->>'standard_monthly_hours')::numeric,
        NULLIF(btrim(v_payload->>'payment_reference'),''),NULLIF(btrim(v_payload->>'bank_account_name'),''),
        NULLIF(btrim(v_payload->>'bank_account_number'),''),NULLIF(btrim(v_payload->>'bank_branch_code'),''),
        v_ctx.staff_id,(p_envelope->>'operation_id')::uuid) RETURNING id INTO v_row_id;
      v_result:=jsonb_build_object('id',v_row_id,'version',v_version,'status','pending');
    ELSIF v_command='accounting.payroll.config.upsert' THEN
      IF COALESCE(v_payload->>'effective_from','') !~ '^\d{4}-\d{2}-\d{2}$'
         OR (NULLIF(v_payload->>'effective_to','') IS NOT NULL AND (v_payload->>'effective_to') !~ '^\d{4}-\d{2}-\d{2}$')
         OR COALESCE(v_payload->>'source_document_hash','') !~ '^[0-9a-f]{64}$'
         OR COALESCE(v_payload->>'currency','') !~ '^[A-Za-z]{3}$'
         OR jsonb_typeof(v_payload->'tax_brackets')<>'array' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Payroll rules need effective dates, a source document hash and tax band details.');
      END IF;
      IF upper(v_payload->>'currency')<>(SELECT upper(b.currency) FROM bar_local.business b WHERE b.id=v_ctx.business_id) THEN
        PERFORM bar_local.raise_business('PAYROLL_CURRENCY_MISMATCH','Payroll rules must use this local business currency.');
      END IF;
      PERFORM 1 FROM bar_local.outlets WHERE id=v_ctx.outlet_id AND business_id=v_ctx.business_id FOR UPDATE;
      PERFORM bar_local.payroll_tax_for(v_payload->'tax_brackets',0);
      v_start:=(v_payload->>'effective_from')::date; v_end:=NULLIF(v_payload->>'effective_to','')::date;
      IF v_end IS NOT NULL AND v_end<v_start THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Rule end date cannot be before its effective date.');
      END IF;
      IF COALESCE(v_payload->>'social_security_rate_percent','') !~ '^(0|[1-9][0-9]?|100)(\.[0-9]{1,4})?$'
         OR COALESCE(v_payload->>'pension_rate_percent','') !~ '^(0|[1-9][0-9]?|100)(\.[0-9]{1,4})?$'
         OR COALESCE(v_payload->>'health_fixed_amount','') !~ '^(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter explicit contribution rates and fixed amount; zero is a valid explicit value.');
      END IF;
      IF EXISTS(SELECT 1 FROM bar_local.payroll_config_versions c
        WHERE c.business_id=v_ctx.business_id AND c.outlet_id=v_ctx.outlet_id AND c.status='approved'
          AND daterange(c.effective_from,COALESCE(c.effective_to+1,'infinity'::date),'[)')
              && daterange(v_start,COALESCE(v_end+1,'infinity'::date),'[)')) THEN
        PERFORM bar_local.raise_business('PAYROLL_CONFIG_OVERLAP','Approved payroll rules already cover part of these dates. Use a non-overlapping effective range.');
      END IF;
      SELECT COALESCE(max(version),0)+1 INTO v_version FROM bar_local.payroll_config_versions
       WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id;
      INSERT INTO bar_local.payroll_config_versions(business_id,outlet_id,version,jurisdiction_code,rule_version,
        effective_from,effective_to,currency,tax_brackets,social_security_rate_percent,pension_rate_percent,
        health_fixed_amount,source_reference,source_document_hash,created_by,create_operation_id)
      VALUES(v_ctx.business_id,v_ctx.outlet_id,v_version,upper(btrim(v_payload->>'jurisdiction_code')),
        btrim(v_payload->>'rule_version'),v_start,v_end,upper(v_payload->>'currency'),v_payload->'tax_brackets',
        (v_payload->>'social_security_rate_percent')::numeric,(v_payload->>'pension_rate_percent')::numeric,
        (v_payload->>'health_fixed_amount')::numeric,btrim(v_payload->>'source_reference'),
        v_payload->>'source_document_hash',v_ctx.staff_id,(p_envelope->>'operation_id')::uuid) RETURNING id INTO v_row_id;
      v_result:=jsonb_build_object('id',v_row_id,'version',v_version,'status','pending');
    ELSIF v_command='accounting.payroll.time.upsert' THEN
      IF COALESCE(v_payload->>'staff_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         OR COALESCE(v_payload->>'period_start','') !~ '^\d{4}-\d{2}-\d{2}$'
         OR COALESCE(v_payload->>'period_end','') !~ '^\d{4}-\d{2}-\d{2}$'
         OR COALESCE(v_payload->>'regular_hours','') !~ '^(0|[1-9][0-9]{0,2})(\.[0-9]{1,2})?$'
         OR COALESCE(v_payload->>'overtime_hours','') !~ '^(0|[1-9][0-9]{0,2})(\.[0-9]{1,2})?$' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Approved regular and overtime inputs need an employee, period and non-negative hours.');
      END IF;
      v_staff_id:=(v_payload->>'staff_id')::uuid; v_start:=(v_payload->>'period_start')::date; v_end:=(v_payload->>'period_end')::date;
      IF v_end<v_start OR NOT EXISTS(SELECT 1 FROM bar_local.staff WHERE id=v_staff_id AND business_id=v_ctx.business_id AND status='active') THEN
        PERFORM bar_local.raise_business('PAYROLL_STAFF_NOT_FOUND','Choose an active employee and a valid input period in this local business.');
      END IF;
      PERFORM 1 FROM bar_local.staff WHERE id=v_staff_id AND business_id=v_ctx.business_id FOR UPDATE;
      IF length(btrim(COALESCE(v_payload->>'source_reference','')))<3 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Time inputs need a source reference such as an approved rota or timesheet.');
      END IF;
      SELECT COALESCE(max(version),0)+1 INTO v_version FROM bar_local.payroll_time_inputs
       WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND staff_id=v_staff_id
         AND period_start=v_start AND period_end=v_end;
      INSERT INTO bar_local.payroll_time_inputs(business_id,outlet_id,staff_id,period_start,period_end,version,
        regular_hours,overtime_hours,source_reference,created_by,create_operation_id)
      VALUES(v_ctx.business_id,v_ctx.outlet_id,v_staff_id,v_start,v_end,v_version,
        (v_payload->>'regular_hours')::numeric,(v_payload->>'overtime_hours')::numeric,
        btrim(v_payload->>'source_reference'),v_ctx.staff_id,(p_envelope->>'operation_id')::uuid)
      RETURNING id INTO v_row_id;
      v_result:=jsonb_build_object('id',v_row_id,'version',v_version,'status','pending');
    ELSIF v_command IN ('accounting.payroll.terms.approve','accounting.payroll.config.approve','accounting.payroll.time.approve') THEN
      IF COALESCE(v_payload->>'record_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         OR COALESCE(v_payload->>'approval_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
        PERFORM bar_local.raise_business('APPROVAL_REQUIRED','Select a pending payroll version and provide an approval bound to this exact operation.');
      END IF;
      v_row_id:=(v_payload->>'record_id')::uuid; v_approval_id:=(v_payload->>'approval_id')::uuid;
      IF v_command='accounting.payroll.terms.approve' THEN
        PERFORM 1 FROM bar_local.staff WHERE id=(SELECT staff_id FROM bar_local.payroll_terms_versions WHERE id=v_row_id)
          AND business_id=v_ctx.business_id FOR UPDATE;
        SELECT created_by INTO v_staff_id FROM bar_local.payroll_terms_versions
         WHERE id=v_row_id AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND status='pending' FOR UPDATE;
      ELSIF v_command='accounting.payroll.config.approve' THEN
        PERFORM 1 FROM bar_local.outlets WHERE id=v_ctx.outlet_id AND business_id=v_ctx.business_id FOR UPDATE;
        SELECT created_by INTO v_staff_id FROM bar_local.payroll_config_versions
         WHERE id=v_row_id AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND status='pending' FOR UPDATE;
      ELSE
        PERFORM 1 FROM bar_local.staff WHERE id=(SELECT staff_id FROM bar_local.payroll_time_inputs WHERE id=v_row_id)
          AND business_id=v_ctx.business_id FOR UPDATE;
        SELECT created_by INTO v_staff_id FROM bar_local.payroll_time_inputs
         WHERE id=v_row_id AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND status='pending' FOR UPDATE;
      END IF;
      IF v_staff_id IS NULL THEN
        PERFORM bar_local.raise_business('PAYROLL_VERSION_NOT_FOUND','The pending payroll version is missing, already approved or outside this outlet.');
      END IF;
      SELECT approved_by INTO v_checker FROM bar_local.approvals WHERE id=v_approval_id
        AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id;
      IF v_checker IS NULL OR v_checker=v_staff_id THEN
        PERFORM bar_local.raise_business('MAKER_CHECKER_VIOLATION','A different authorized manager must approve this payroll version.');
      END IF;
      PERFORM bar_local.consume_approval(v_approval_id,p_approval_hash,'accounting.approve',
        v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id);
      IF v_command='accounting.payroll.terms.approve' THEN
        IF EXISTS(SELECT 1 FROM bar_local.payroll_terms_versions x JOIN bar_local.payroll_terms_versions target
          ON target.id=v_row_id WHERE x.business_id=target.business_id AND x.outlet_id=target.outlet_id
            AND x.staff_id=target.staff_id AND x.status='approved'
            AND daterange(x.effective_from,COALESCE(x.effective_to+1,'infinity'::date),'[)')
                && daterange(target.effective_from,COALESCE(target.effective_to+1,'infinity'::date),'[)')) THEN
          PERFORM bar_local.raise_business('PAYROLL_TERMS_OVERLAP','Another approved set of pay terms overlaps these dates.');
        END IF;
        UPDATE bar_local.payroll_terms_versions SET status='approved',approved_by=v_checker,approved_at=now(),
          approval_operation_id=(p_envelope->>'operation_id')::uuid WHERE id=v_row_id;
      ELSIF v_command='accounting.payroll.config.approve' THEN
        IF EXISTS(SELECT 1 FROM bar_local.payroll_config_versions x JOIN bar_local.payroll_config_versions target
          ON target.id=v_row_id WHERE x.business_id=target.business_id AND x.outlet_id=target.outlet_id
            AND x.status='approved' AND daterange(x.effective_from,COALESCE(x.effective_to+1,'infinity'::date),'[)')
                && daterange(target.effective_from,COALESCE(target.effective_to+1,'infinity'::date),'[)')) THEN
          PERFORM bar_local.raise_business('PAYROLL_CONFIG_OVERLAP','Another approved ruleset overlaps these dates.');
        END IF;
        UPDATE bar_local.payroll_config_versions SET status='approved',approved_by=v_checker,approved_at=now(),
          approval_operation_id=(p_envelope->>'operation_id')::uuid WHERE id=v_row_id;
      ELSE
        UPDATE bar_local.payroll_time_inputs SET status='superseded'
          WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND staff_id=(SELECT staff_id FROM bar_local.payroll_time_inputs WHERE id=v_row_id)
            AND period_start=(SELECT period_start FROM bar_local.payroll_time_inputs WHERE id=v_row_id)
            AND period_end=(SELECT period_end FROM bar_local.payroll_time_inputs WHERE id=v_row_id) AND status='approved';
        UPDATE bar_local.payroll_time_inputs SET status='approved',approved_by=v_checker,approved_at=now(),
          approval_operation_id=(p_envelope->>'operation_id')::uuid WHERE id=v_row_id;
      END IF;
      v_result:=jsonb_build_object('id',v_row_id,'status','approved','approved_by',v_checker);
    ELSIF v_command='accounting.payroll.run.calculate' THEN
      IF COALESCE(v_payload->>'period_start','') !~ '^\d{4}-\d{2}-\d{2}$'
         OR COALESCE(v_payload->>'period_end','') !~ '^\d{4}-\d{2}-\d{2}$'
         OR COALESCE(v_payload->>'pay_date','') !~ '^\d{4}-\d{2}-\d{2}$' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Payroll start, end and pay dates are required.');
      END IF;
      v_period_start:=(v_payload->>'period_start')::date; v_period_end:=(v_payload->>'period_end')::date;
      v_pay_date:=(v_payload->>'pay_date')::date;
      IF v_period_end<v_period_start OR v_pay_date<v_period_end THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Payroll dates must be in start, end and pay-date order.');
      END IF;
      IF COALESCE(v_payload->>'expense_account_code','')=COALESCE(v_payload->>'payable_account_code','')
         OR COALESCE(v_payload->>'expense_account_code','')='' OR COALESCE(v_payload->>'payable_account_code','')='' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose separate active payroll expense and payable accounts.');
      END IF;
      SELECT * INTO v_account FROM bar_local.accounting_accounts WHERE code=v_payload->>'expense_account_code' AND active;
      IF NOT FOUND OR v_account.type<>'expense' THEN PERFORM bar_local.raise_business('ACCOUNT_NOT_FOUND','Choose an active payroll expense account.'); END IF;
      SELECT * INTO v_account FROM bar_local.accounting_accounts WHERE code=v_payload->>'payable_account_code' AND active;
      IF NOT FOUND OR v_account.type<>'liability' THEN PERFORM bar_local.raise_business('ACCOUNT_NOT_FOUND','Choose an active payroll payable liability account.'); END IF;
      IF NULLIF(v_payload->>'deductions_account_code','') IS NOT NULL THEN
        SELECT * INTO v_account FROM bar_local.accounting_accounts WHERE code=v_payload->>'deductions_account_code' AND active;
        IF NOT FOUND OR v_account.type<>'liability' THEN PERFORM bar_local.raise_business('ACCOUNT_NOT_FOUND','Choose an active deductions payable liability account.'); END IF;
      END IF;
      PERFORM bar_local.assert_period_open(v_pay_date);
      SELECT * INTO v_config FROM bar_local.payroll_config_versions WHERE business_id=v_ctx.business_id
        AND outlet_id=v_ctx.outlet_id AND status='approved' AND effective_from<=v_period_start
        AND (effective_to IS NULL OR effective_to>=v_period_end) FOR SHARE;
      IF NOT FOUND THEN PERFORM bar_local.raise_business('PAYROLL_CONFIG_MISSING','No independently approved payroll rules cover the full pay period.'); END IF;
      PERFORM bar_local.payroll_tax_for(v_config.tax_brackets,0);
      IF (SELECT count(*) FROM bar_local.payroll_config_versions WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
        AND status='approved' AND effective_from<=v_period_start AND (effective_to IS NULL OR effective_to>=v_period_end))<>1 THEN
        PERFORM bar_local.raise_business('PAYROLL_CONFIG_AMBIGUOUS','More than one approved payroll ruleset covers this period. Resolve the effective dates before calculating.');
      END IF;
      IF v_period_start<>date_trunc('month',v_period_start)::date
         OR v_period_end<>(date_trunc('month',v_period_start)+interval '1 month - 1 day')::date THEN
        IF EXISTS(SELECT 1 FROM bar_local.payroll_terms_versions t JOIN bar_local.staff s ON s.id=t.staff_id
          WHERE t.business_id=v_ctx.business_id AND t.outlet_id=v_ctx.outlet_id AND t.status='approved' AND s.status='active'
            AND t.effective_from<=v_period_end AND (t.effective_to IS NULL OR t.effective_to>=v_period_start) AND t.pay_type='monthly_salary') THEN
          PERFORM bar_local.raise_business('PAYROLL_SALARY_PERIOD_UNSUPPORTED','Monthly salary can only be calculated for a complete calendar month.');
        END IF;
      END IF;
      IF EXISTS(SELECT 1 FROM bar_local.payroll_runs WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
        AND period_start=v_period_start AND period_end=v_period_end AND status IN ('prepared','finalised')) THEN
        PERFORM bar_local.raise_business('PAYROLL_PERIOD_EXISTS','A saved payroll snapshot already exists for this outlet and period.');
      END IF;
      IF EXISTS(SELECT 1 FROM bar_local.payroll_terms_versions t JOIN bar_local.staff s ON s.id=t.staff_id
        WHERE t.business_id=v_ctx.business_id AND t.outlet_id=v_ctx.outlet_id AND t.status='approved' AND s.status='active'
          AND t.effective_from<=v_period_start AND (t.effective_to IS NULL OR t.effective_to>=v_period_end)
          AND (SELECT count(*) FROM bar_local.payroll_terms_versions tx WHERE tx.business_id=t.business_id AND tx.outlet_id=t.outlet_id
            AND tx.staff_id=t.staff_id AND tx.status='approved' AND tx.effective_from<=v_period_start
            AND (tx.effective_to IS NULL OR tx.effective_to>=v_period_end))<>1) THEN
        PERFORM bar_local.raise_business('PAYROLL_TERMS_AMBIGUOUS','More than one approved set of pay terms covers an employee for this period.');
      END IF;
      IF EXISTS(SELECT 1 FROM bar_local.payroll_terms_versions t JOIN bar_local.staff s ON s.id=t.staff_id
        WHERE t.business_id=v_ctx.business_id AND t.outlet_id=v_ctx.outlet_id AND t.status='approved' AND s.status='active'
          AND t.effective_from<=v_period_end AND (t.effective_to IS NULL OR t.effective_to>=v_period_start)
          AND NOT (t.effective_from<=v_period_start AND (t.effective_to IS NULL OR t.effective_to>=v_period_end))) THEN
        PERFORM bar_local.raise_business('PAYROLL_TERMS_COVERAGE_INCOMPLETE','An employee has pay terms covering only part of this payroll period. Resolve the effective dates before calculating.');
      END IF;
      IF EXISTS(SELECT 1 FROM bar_local.payroll_terms_versions t JOIN bar_local.staff s ON s.id=t.staff_id
        WHERE t.business_id=v_ctx.business_id AND t.outlet_id=v_ctx.outlet_id AND t.status='approved' AND s.status='active'
          AND t.effective_from<=v_period_start AND (t.effective_to IS NULL OR t.effective_to>=v_period_end)
          AND NOT EXISTS(SELECT 1 FROM bar_local.payroll_time_inputs ti WHERE ti.business_id=t.business_id AND ti.outlet_id=t.outlet_id
            AND ti.staff_id=t.staff_id AND ti.period_start=v_period_start AND ti.period_end=v_period_end AND ti.status='approved')) THEN
        PERFORM bar_local.raise_business('PAYROLL_TIME_INPUT_MISSING','Every employee with effective approved pay terms needs independently approved regular and overtime hours for this period.');
      END IF;
      IF NOT EXISTS(SELECT 1 FROM bar_local.payroll_terms_versions t JOIN bar_local.payroll_time_inputs ti
        ON ti.business_id=t.business_id AND ti.outlet_id=t.outlet_id AND ti.staff_id=t.staff_id
          AND ti.period_start=v_period_start AND ti.period_end=v_period_end AND ti.status='approved'
        JOIN bar_local.staff s ON s.id=t.staff_id WHERE t.business_id=v_ctx.business_id AND t.outlet_id=v_ctx.outlet_id
          AND t.status='approved' AND s.status='active' AND t.effective_from<=v_period_start
          AND (t.effective_to IS NULL OR t.effective_to>=v_period_end)) THEN
        PERFORM bar_local.raise_business('PAYROLL_EMPTY','No active employee has approved terms and approved time inputs for this period.');
      END IF;
      IF EXISTS(SELECT 1 FROM bar_local.payroll_time_inputs ti
        WHERE ti.business_id=v_ctx.business_id AND ti.outlet_id=v_ctx.outlet_id
          AND ti.period_start=v_period_start AND ti.period_end=v_period_end AND ti.status='approved'
          AND NOT EXISTS(SELECT 1 FROM bar_local.staff s WHERE s.id=ti.staff_id AND s.status='active')) THEN
        PERFORM bar_local.raise_business('PAYROLL_INACTIVE_STAFF','An approved time input belongs to an inactive employee. Review the source before calculating.');
      END IF;
      IF EXISTS(SELECT 1 FROM bar_local.payroll_time_inputs ti
        WHERE ti.business_id=v_ctx.business_id AND ti.outlet_id=v_ctx.outlet_id
          AND ti.period_start=v_period_start AND ti.period_end=v_period_end AND ti.status='approved'
          AND NOT EXISTS(SELECT 1 FROM bar_local.payroll_terms_versions t JOIN bar_local.staff s ON s.id=t.staff_id
            WHERE t.business_id=ti.business_id AND t.outlet_id=ti.outlet_id AND t.staff_id=ti.staff_id
              AND t.status='approved' AND s.status='active' AND t.effective_from<=v_period_start
              AND (t.effective_to IS NULL OR t.effective_to>=v_period_end))) THEN
        PERFORM bar_local.raise_business('PAYROLL_TERMS_MISSING','An approved time input has no approved pay terms covering this period.');
      END IF;
      v_lines:='[]'::jsonb; v_line_no:=0; v_gross_total:=0; v_deductions_total:=0;
      FOR v_terms IN SELECT t.* FROM bar_local.payroll_terms_versions t JOIN bar_local.staff s ON s.id=t.staff_id
        WHERE t.business_id=v_ctx.business_id AND t.outlet_id=v_ctx.outlet_id AND t.status='approved' AND s.status='active'
          AND t.effective_from<=v_period_start AND (t.effective_to IS NULL OR t.effective_to>=v_period_end)
        ORDER BY t.staff_id
      LOOP
        SELECT * INTO v_input FROM bar_local.payroll_time_inputs WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
          AND staff_id=v_terms.staff_id AND period_start=v_period_start AND period_end=v_period_end AND status='approved' FOR SHARE;
        IF NOT FOUND THEN PERFORM bar_local.raise_business('PAYROLL_TIME_INPUT_MISSING','An approved time input disappeared during calculation. Refresh and retry.'); END IF;
        IF v_terms.pay_type='hourly' THEN
          v_gross:=round(v_terms.hourly_rate*(v_input.regular_hours+v_input.overtime_hours*v_terms.overtime_multiplier),2);
        ELSE
          IF v_period_start<>date_trunc('month',v_period_start)::date
             OR v_period_end<>(date_trunc('month',v_period_start)+interval '1 month - 1 day')::date THEN
            PERFORM bar_local.raise_business('PAYROLL_SALARY_PERIOD_UNSUPPORTED','Monthly salary can only be calculated for a complete calendar month.');
          END IF;
          v_gross:=round(v_terms.monthly_salary+(v_terms.monthly_salary/v_terms.standard_monthly_hours)
            *v_input.overtime_hours*v_terms.overtime_multiplier,2);
        END IF;
        v_tax:=bar_local.payroll_tax_for(v_config.tax_brackets,v_gross);
        v_social:=round(v_gross*v_config.social_security_rate_percent/100,2);
        v_pension:=round(v_gross*v_config.pension_rate_percent/100,2);
        v_health:=v_config.health_fixed_amount;
        v_deductions:=v_tax+v_social+v_pension+v_health;
        IF v_deductions>v_gross THEN PERFORM bar_local.raise_business('PAYROLL_DEDUCTIONS_EXCEED_GROSS','Configured deductions exceed gross pay. Review approved configuration and terms; no run was created.'); END IF;
        v_net:=v_gross-v_deductions; v_line_no:=v_line_no+1;
        SELECT display_name INTO v_reason FROM bar_local.staff WHERE id=v_terms.staff_id;
        v_line:=jsonb_build_object('employee_ref',v_terms.staff_id::text,'staff_id',v_terms.staff_id,
          'staff_name',v_reason,'terms_id',v_terms.id,'terms_version',v_terms.version,'pay_type',v_terms.pay_type,
          'hourly_rate',v_terms.hourly_rate,'monthly_salary',v_terms.monthly_salary,
          'overtime_multiplier',v_terms.overtime_multiplier,'standard_monthly_hours',v_terms.standard_monthly_hours,
          'terms_approved_by',v_terms.approved_by,
          'time_input_id',v_input.id,'time_input_version',v_input.version,'regular_hours',v_input.regular_hours,
          'overtime_hours',v_input.overtime_hours,'time_source_reference',v_input.source_reference,
          'time_approved_by',v_input.approved_by,
          'gross',v_gross,'tax',v_tax,'social_security',v_social,'pension',v_pension,'health_fixed',v_health,
          'deductions',v_deductions,'net',v_net,'currency',v_config.currency,
          'payment',jsonb_build_object('payment_reference',v_terms.payment_reference,
            'bank_account_name',v_terms.bank_account_name,'bank_account_number',v_terms.bank_account_number,
            'bank_branch_code',v_terms.bank_branch_code));
        v_lines:=v_lines||jsonb_build_array(v_line);
        v_gross_total:=v_gross_total+v_gross; v_deductions_total:=v_deductions_total+v_deductions;
      END LOOP;
      v_snapshot:=jsonb_build_object('calculation_version','local-payroll-v1','calculation_config_id',v_config.id,
        'rule_version',v_config.rule_version,'jurisdiction_code',v_config.jurisdiction_code,
        'source_reference',v_config.source_reference,'source_document_hash',v_config.source_document_hash,
        'config_effective_from',v_config.effective_from,'config_effective_to',v_config.effective_to,
        'tax_brackets',v_config.tax_brackets,'social_security_rate_percent',v_config.social_security_rate_percent,
        'pension_rate_percent',v_config.pension_rate_percent,'health_fixed_amount',v_config.health_fixed_amount,
        'config_approved_by',v_config.approved_by,
        'currency',v_config.currency,'period_start',v_period_start,'period_end',v_period_end,'pay_date',v_pay_date,
        'calculation_method','Business-configured progressive bands and contribution percentages; hourly or monthly salary plus approved overtime.',
        'statutory_compliance_claim',false,'line_count',v_line_no,'gross_total',v_gross_total,
        'deductions_total',v_deductions_total,'net_total',v_gross_total-v_deductions_total,'lines',v_lines);
      v_hash:=bar_local.sha256_hex(bar_local.canonical_jsonb_text(v_snapshot));
      INSERT INTO bar_local.payroll_runs(business_id,outlet_id,period_start,period_end,pay_date,status,
        gross_total,deductions_total,net_total,expense_account_code,payable_account_code,deductions_account_code,
        snapshot_hash,calculation_config_id,calculation_version,calculation_snapshot,created_by,prepared_by,prepared_at,operation_id)
      VALUES(v_ctx.business_id,v_ctx.outlet_id,v_period_start,v_period_end,v_pay_date,'prepared',v_gross_total,
        v_deductions_total,v_gross_total-v_deductions_total,v_payload->>'expense_account_code',v_payload->>'payable_account_code',
        NULLIF(v_payload->>'deductions_account_code',''),v_hash,v_config.id,'local-payroll-v1',v_snapshot,
        v_ctx.staff_id,v_ctx.staff_id,now(),(p_envelope->>'operation_id')::uuid) RETURNING id INTO v_run_id;
      v_line_no:=0;
      FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)
      LOOP
        v_line_no:=v_line_no+1;
        INSERT INTO bar_local.payroll_lines(payroll_run_id,line_number,employee_ref,gross,deductions,net,staff_id,calculation_detail)
        VALUES(v_run_id,v_line_no,v_line->>'employee_ref',(v_line->>'gross')::numeric,
          (v_line->>'deductions')::numeric,(v_line->>'net')::numeric,(v_line->>'staff_id')::uuid,v_line);
      END LOOP;
      v_result:=jsonb_build_object('payroll_run_id',v_run_id,'status','prepared','version',1,'line_count',v_line_no,
        'gross_total',v_gross_total,'deductions_total',v_deductions_total,'net_total',v_gross_total-v_deductions_total,
        'snapshot_hash',v_hash,'calculation_version','local-payroll-v1','payment_status','external_required','filing_status','external_required');
    ELSIF v_command='accounting.payroll.export' THEN
      IF COALESCE(v_payload->>'payroll_run_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         OR COALESCE(v_payload->>'export_kind','') NOT IN ('payment','register')
         OR length(btrim(COALESCE(v_payload->>'reason','')))<8 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose a payment or register export and enter an audit reason of at least eight characters.');
      END IF;
      v_run_id:=(v_payload->>'payroll_run_id')::uuid; v_kind:=v_payload->>'export_kind'; v_reason:=btrim(v_payload->>'reason');
      SELECT * INTO v_run FROM bar_local.payroll_runs WHERE id=v_run_id AND business_id=v_ctx.business_id
        AND outlet_id=v_ctx.outlet_id FOR SHARE;
      IF NOT FOUND OR v_run.status NOT IN ('prepared','finalised') OR v_run.calculation_snapshot IS NULL
         OR v_run.snapshot_hash<>bar_local.sha256_hex(bar_local.canonical_jsonb_text(v_run.calculation_snapshot)) THEN
        PERFORM bar_local.raise_business('PAYROLL_SNAPSHOT_INVALID','Select a valid calculated payroll snapshot before exporting.');
      END IF;
      IF v_kind='payment' AND v_run.status<>'finalised' THEN
        PERFORM bar_local.raise_business('PAYROLL_NOT_POSTED','Post the approved payroll journal before exporting payment instructions.');
      END IF;
      IF v_kind='payment' THEN
        IF EXISTS(SELECT 1 FROM jsonb_array_elements(v_run.calculation_snapshot->'lines') x
          WHERE length(btrim(COALESCE(x.value->'payment'->>'bank_account_name','')))=0
             OR length(btrim(COALESCE(x.value->'payment'->>'bank_account_number','')))=0) THEN
          PERFORM bar_local.raise_business('PAYROLL_PAYMENT_DETAILS_MISSING','Approved payment instructions need an account name and account number for every employee.');
        END IF;
        SELECT COALESCE(jsonb_agg(jsonb_build_object('staff_id',x.value->>'staff_id','staff_name',x.value->>'staff_name',
          'amount',x.value->>'net','currency',x.value->>'currency','payment_reference',x.value->'payment'->>'payment_reference',
          'bank_account_name',x.value->'payment'->>'bank_account_name','bank_account_number',x.value->'payment'->>'bank_account_number',
          'bank_branch_code',x.value->'payment'->>'bank_branch_code') ORDER BY x.value->>'staff_name'),'[]'::jsonb)
          INTO v_export FROM jsonb_array_elements(v_run.calculation_snapshot->'lines') x;
      ELSE
        SELECT COALESCE(jsonb_agg(x.value - 'payment' ORDER BY x.value->>'staff_name'),'[]'::jsonb)
          INTO v_export FROM jsonb_array_elements(v_run.calculation_snapshot->'lines') x;
      END IF;
      v_export:=jsonb_build_object('payroll_run_id',v_run.id,'period_start',v_run.period_start,
        'period_end',v_run.period_end,'pay_date',v_run.pay_date,'export_kind',v_kind,
        'calculation_version',v_run.calculation_version,'snapshot_hash',v_run.snapshot_hash,
        'currency',v_run.calculation_snapshot->>'currency','rows',v_export);
      v_hash:=bar_local.sha256_hex(bar_local.canonical_jsonb_text(v_export));
      INSERT INTO bar_local.payroll_export_batches(business_id,outlet_id,payroll_run_id,export_kind,reason,
        snapshot,snapshot_hash,exported_by,operation_id)
      VALUES(v_ctx.business_id,v_ctx.outlet_id,v_run.id,v_kind,v_reason,v_export,v_hash,v_ctx.staff_id,
        (p_envelope->>'operation_id')::uuid) RETURNING id INTO v_export_id;
      v_result:=jsonb_build_object('batch_id',v_export_id,'export_kind',v_kind,'snapshot_hash',v_hash,
        'reason',v_reason,'data',v_export);
    END IF;
    v_audit:=jsonb_build_object('result',v_result,'payload_hash',p_payload_hash);
    v_event:=jsonb_build_object('command',v_command,'result',v_result);
    IF v_command='accounting.payroll.export' THEN
      v_audit:=jsonb_build_object('export_batch_id',v_export_id,'export_kind',v_kind,
        'snapshot_hash',v_hash,'reason',v_reason,'payload_hash',p_payload_hash);
      v_event:=jsonb_build_object('export_batch_id',v_export_id,'export_kind',v_kind,'snapshot_hash',v_hash);
    END IF;
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'accounting.payroll.'||replace(split_part(v_command,'.',3),'_','-'),(p_envelope->>'operation_id')::uuid,
      NULL,v_audit);
    v_result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','accounting.payroll.action.completed','payload',v_event)),
      COALESCE(v_pay_date,v_end,v_start,bar_local.current_business_date()));
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_result,'result',v_result);
  EXCEPTION
    WHEN unique_violation THEN
      v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'DUPLICATE_RECORD','A payroll record conflicts with an existing version or export.');
      RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
      v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
      RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_payroll_parity(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_payroll_parity(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_payroll_parity(text,uuid,jsonb,text,text) TO bar_local_runtime;

-- Keep the existing posting contract, but gate it on the versioned local
-- calculation snapshot and maker-checker approval before its balanced journal.
CREATE OR REPLACE FUNCTION bar_local.cmd_payroll_run_finalise(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context; v_claim record; v_seq record;
  v_payload jsonb:=p_envelope->'payload'; v_run bar_local.payroll_runs%ROWTYPE;
  v_account bar_local.accounting_accounts%ROWTYPE; v_entry_id uuid; v_month date;
  v_before jsonb; v_result jsonb; v_error jsonb; v_code text; v_message text;
  v_approval_id uuid; v_checker uuid;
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
    SELECT * INTO v_run FROM bar_local.payroll_runs WHERE id=(v_payload->>'payroll_run_id')::uuid
      AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND THEN PERFORM bar_local.raise_business('PAYROLL_RUN_NOT_FOUND','The payroll run could not be found in this outlet.'); END IF;
    IF v_run.status<>'prepared' OR v_run.calculation_config_id IS NULL OR v_run.calculation_version IS NULL
       OR v_run.calculation_snapshot IS NULL OR v_run.snapshot_hash IS NULL THEN
      PERFORM bar_local.raise_business('PAYROLL_CALCULATION_REQUIRED','Only a payroll run calculated from approved local terms, rules and time inputs can be posted.');
    END IF;
    IF v_run.snapshot_hash<>bar_local.sha256_hex(bar_local.canonical_jsonb_text(v_run.calculation_snapshot)) THEN
      PERFORM bar_local.raise_business('PAYROLL_SNAPSHOT_INVALID','The payroll calculation snapshot hash does not match. No ledger entry was posted.');
    END IF;
    IF NULLIF(v_payload->>'expected_version','') IS NULL OR v_run.version<>(v_payload->>'expected_version')::integer THEN
      PERFORM bar_local.raise_business('PAYROLL_RUN_VERSION_CONFLICT','The payroll run changed since it was loaded. Refresh and review it again.');
    END IF;
    IF v_run.gross_total<=0 THEN PERFORM bar_local.raise_business('PAYROLL_EMPTY','A payroll run with no gross pay cannot be posted.'); END IF;
    IF COALESCE(v_payload->>'approval_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
      PERFORM bar_local.raise_business('APPROVAL_REQUIRED','A different authorized manager must approve this payroll posting.');
    END IF;
    v_approval_id:=(v_payload->>'approval_id')::uuid;
    SELECT approved_by INTO v_checker FROM bar_local.approvals WHERE id=v_approval_id
      AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id;
    IF v_checker IS NULL OR v_checker=v_run.prepared_by THEN
      PERFORM bar_local.raise_business('MAKER_CHECKER_VIOLATION','The person who approved payroll must be different from the person who calculated it.');
    END IF;
    v_month:=date_trunc('month',v_run.period_start)::date;
    WHILE v_month<=date_trunc('month',v_run.pay_date)::date LOOP
      IF EXISTS(SELECT 1 FROM bar_local.accounting_periods WHERE period=to_char(v_month,'YYYY-MM') AND status='closed') THEN
        PERFORM bar_local.raise_business('PERIOD_LOCKED','A payroll accounting period is closed.');
      END IF;
      v_month:=(v_month+interval '1 month')::date;
    END LOOP;
    SELECT * INTO v_account FROM bar_local.accounting_accounts WHERE code=v_run.expense_account_code AND active;
    IF NOT FOUND OR v_account.type<>'expense' THEN PERFORM bar_local.raise_business('ACCOUNT_NOT_FOUND','The payroll expense account is not active.'); END IF;
    SELECT * INTO v_account FROM bar_local.accounting_accounts WHERE code=v_run.payable_account_code AND active;
    IF NOT FOUND OR v_account.type<>'liability' THEN PERFORM bar_local.raise_business('ACCOUNT_NOT_FOUND','The payroll payable account is not active.'); END IF;
    IF v_run.deductions_total>0 AND v_run.deductions_account_code IS NULL THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','A deductions payable account is required when payroll deductions are withheld.');
    END IF;
    IF v_run.deductions_total>0 THEN
      SELECT * INTO v_account FROM bar_local.accounting_accounts WHERE code=v_run.deductions_account_code AND active;
      IF NOT FOUND OR v_account.type<>'liability' THEN PERFORM bar_local.raise_business('ACCOUNT_NOT_FOUND','The payroll deductions liability account is not active.'); END IF;
    END IF;
    PERFORM bar_local.consume_approval(v_approval_id,p_approval_hash,'accounting.approve',v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id);
    v_before:=to_jsonb(v_run);
    INSERT INTO bar_local.journal_entries(business_id,entry_date,period,memo,source_type,source_id,operation_id)
    VALUES(v_ctx.business_id,v_run.pay_date,to_char(v_run.pay_date,'YYYY-MM'),'Payroll posted for '||to_char(v_run.period_start,'YYYY-MM'),
      'payroll_run',v_run.id,(p_envelope->>'operation_id')::uuid) RETURNING id INTO v_entry_id;
    INSERT INTO bar_local.journal_lines(entry_id,account_code,debit,credit,description)
      VALUES(v_entry_id,v_run.expense_account_code,v_run.gross_total,0,'Payroll gross expense');
    INSERT INTO bar_local.journal_lines(entry_id,account_code,debit,credit,description)
      VALUES(v_entry_id,v_run.payable_account_code,0,v_run.net_total,'Payroll net payable');
    IF v_run.deductions_total>0 THEN
      INSERT INTO bar_local.journal_lines(entry_id,account_code,debit,credit,description)
        VALUES(v_entry_id,v_run.deductions_account_code,0,v_run.deductions_total,'Payroll deductions withheld');
    END IF;
    UPDATE bar_local.payroll_runs SET status='finalised',version=version+1,finalised_by=v_checker,
      finalised_at=now(),journal_entry_id=v_entry_id,finalise_operation_id=(p_envelope->>'operation_id')::uuid,
      payment_status='external_required',filing_status='external_required',updated_at=now() WHERE id=v_run.id;
    v_result:=jsonb_build_object('payroll_run_id',v_run.id,'status','finalised','version',v_run.version+1,
      'gross_total',v_run.gross_total,'deductions_total',v_run.deductions_total,'net_total',v_run.net_total,
      'journal_entry_id',v_entry_id,'snapshot_hash',v_run.snapshot_hash,'approved_by',v_checker,
      'payment_status','external_required','filing_status','external_required');
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'accounting.payroll.run.finalised',(p_envelope->>'operation_id')::uuid,v_before,v_result);
    v_result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','accounting.payroll.run.finalised','payload',v_result)),v_run.pay_date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_result,'result',v_result);
  EXCEPTION
    WHEN unique_violation THEN
      v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'DUPLICATE_RECORD','The payroll posting conflicts with an existing journal entry.');
      RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
      v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
      RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_payroll_run_finalise(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_payroll_run_finalise(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_payroll_run_finalise(text,uuid,jsonb,text,text) TO bar_local_runtime;

-- Two scoped payroll read models. Sensitive bank instructions never appear in
-- workspace or run-detail queries; they are returned only by the audited
-- payment export command.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_payroll_parity;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_payroll_parity(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context; v_outlet uuid; v_scope jsonb; v_watermark bigint;
  v_data jsonb; v_run_id uuid; v_run bar_local.payroll_runs%ROWTYPE; v_lines jsonb;
BEGIN
  IF p_query NOT IN ('accounting.payroll.workspace','accounting.payroll.detail') THEN
    RETURN bar_local.query_dispatch_before_payroll_parity(p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  v_ctx:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'accounting.manage');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  v_outlet:=bar_local.query_outlet(v_ctx,COALESCE(p_filters,'{}'::jsonb));
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_scope:=jsonb_build_object('business_id',v_ctx.business_id,'outlet_id',v_outlet,'actor_staff_id',v_ctx.staff_id,
    'role',v_ctx.role,'device_id',v_ctx.device_id);
  IF p_query='accounting.payroll.workspace' THEN
    v_data:=jsonb_build_array(jsonb_build_object(
      'business_currency',(SELECT b.currency FROM bar_local.business b WHERE b.id=v_ctx.business_id),
      'employees',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'name',s.display_name,'status',s.status) ORDER BY s.display_name)
        FROM bar_local.staff s WHERE s.business_id=v_ctx.business_id AND s.status='active'),'[]'::jsonb),
      'terms',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'staff_id',t.staff_id,'version',t.version,
        'effective_from',t.effective_from,'effective_to',t.effective_to,'pay_type',t.pay_type,'hourly_rate',t.hourly_rate::text,
        'monthly_salary',t.monthly_salary::text,'overtime_multiplier',t.overtime_multiplier::text,
        'standard_monthly_hours',t.standard_monthly_hours::text,'status',t.status,'has_payment_details',
        (t.payment_reference IS NOT NULL OR t.bank_account_name IS NOT NULL OR t.bank_account_number IS NOT NULL))
        ORDER BY t.effective_from DESC,t.staff_id) FROM bar_local.payroll_terms_versions t
        WHERE t.business_id=v_ctx.business_id AND t.outlet_id=v_outlet),'[]'::jsonb),
      'configurations',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',c.id,'version',c.version,
        'jurisdiction_code',c.jurisdiction_code,'rule_version',c.rule_version,'effective_from',c.effective_from,
        'effective_to',c.effective_to,'currency',c.currency,'tax_brackets',c.tax_brackets,
        'social_security_rate_percent',c.social_security_rate_percent::text,'pension_rate_percent',c.pension_rate_percent::text,
        'health_fixed_amount',c.health_fixed_amount::text,'source_reference',c.source_reference,
        'source_document_hash',c.source_document_hash,'status',c.status)
        ORDER BY c.effective_from DESC,c.version DESC) FROM bar_local.payroll_config_versions c
        WHERE c.business_id=v_ctx.business_id AND c.outlet_id=v_outlet),'[]'::jsonb),
      'time_inputs',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',ti.id,'staff_id',ti.staff_id,
        'period_start',ti.period_start,'period_end',ti.period_end,'version',ti.version,'regular_hours',ti.regular_hours::text,
        'overtime_hours',ti.overtime_hours::text,'source_reference',ti.source_reference,'status',ti.status)
        ORDER BY ti.period_start DESC,ti.created_at DESC) FROM bar_local.payroll_time_inputs ti
        WHERE ti.business_id=v_ctx.business_id AND ti.outlet_id=v_outlet),'[]'::jsonb),
       'runs',COALESCE((SELECT jsonb_agg((to_jsonb(r)-'calculation_snapshot')||jsonb_build_object(
         'gross_total',r.gross_total::text,'deductions_total',r.deductions_total::text,'net_total',r.net_total::text)
         ORDER BY r.period_start DESC,r.created_at DESC)
        FROM bar_local.payroll_runs r WHERE r.business_id=v_ctx.business_id AND r.outlet_id=v_outlet),'[]'::jsonb)
    ));
  ELSE
    IF COALESCE(p_filters->>'record_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Select one payroll run to review.');
    END IF;
    v_run_id:=(p_filters->>'record_id')::uuid;
    SELECT * INTO v_run FROM bar_local.payroll_runs WHERE id=v_run_id AND business_id=v_ctx.business_id AND outlet_id=v_outlet;
    IF NOT FOUND THEN PERFORM bar_local.raise_business('PAYROLL_RUN_NOT_FOUND','The payroll run is not in this outlet.'); END IF;
    IF v_run.calculation_snapshot IS NULL THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object('employee_ref',line.employee_ref,'staff_id',line.staff_id,
        'staff_name',COALESCE(staff.display_name,line.employee_ref),'gross',line.gross::text,
        'deductions',line.deductions::text,'net',line.net::text) ORDER BY line.line_number),'[]'::jsonb)
        INTO v_lines FROM bar_local.payroll_lines line LEFT JOIN bar_local.staff staff ON staff.id=line.staff_id
       WHERE line.payroll_run_id=v_run.id;
       v_data:=jsonb_build_array((to_jsonb(v_run)-'calculation_snapshot')||jsonb_build_object(
         'gross_total',v_run.gross_total::text,'deductions_total',v_run.deductions_total::text,'net_total',v_run.net_total::text,
         'lines',v_lines));
    ELSE
      IF v_run.snapshot_hash IS NULL OR v_run.snapshot_hash<>bar_local.sha256_hex(bar_local.canonical_jsonb_text(v_run.calculation_snapshot)) THEN
        PERFORM bar_local.raise_business('PAYROLL_SNAPSHOT_INVALID','The payroll calculation snapshot failed its integrity check.');
      END IF;
      SELECT COALESCE(jsonb_agg(jsonb_build_object('employee_ref',x.value->>'employee_ref',
        'staff_id',x.value->>'staff_id','staff_name',x.value->>'staff_name','regular_hours',x.value->>'regular_hours',
        'overtime_hours',x.value->>'overtime_hours','gross',x.value->>'gross','tax',x.value->>'tax',
        'social_security',x.value->>'social_security','pension',x.value->>'pension',
        'health_fixed',x.value->>'health_fixed','deductions',x.value->>'deductions','net',x.value->>'net',
        'currency',x.value->>'currency') ORDER BY x.value->>'staff_name'),'[]'::jsonb)
        INTO v_lines FROM jsonb_array_elements(v_run.calculation_snapshot->'lines') x;
      v_data:=jsonb_build_array((to_jsonb(v_run)-'calculation_snapshot')||jsonb_build_object(
        'gross_total',v_run.gross_total::text,'deductions_total',v_run.deductions_total::text,'net_total',v_run.net_total::text,
        'lines',v_lines,
        'calculation_method',v_run.calculation_snapshot->>'calculation_method',
        'currency',v_run.calculation_snapshot->>'currency','rule_version',v_run.calculation_snapshot->>'rule_version',
        'source_reference',v_run.calculation_snapshot->>'source_reference',
        'source_document_hash',v_run.calculation_snapshot->>'source_document_hash',
        'tax_brackets',v_run.calculation_snapshot->'tax_brackets',
        'social_security_rate_percent',v_run.calculation_snapshot->'social_security_rate_percent',
        'pension_rate_percent',v_run.calculation_snapshot->'pension_rate_percent'));
    END IF;
  END IF;
  RETURN jsonb_build_object('data',v_data,'complete',true,'unavailable','[]'::jsonb,
    'pagination',jsonb_build_object('has_more',false,'next_cursor',NULL),'snapshot_watermark',v_watermark,
    'scope',v_scope,'as_of',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
