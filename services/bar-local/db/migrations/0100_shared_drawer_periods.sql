-- One physical shared drawer per outlet/business date. Opening, movements,
-- handover counts, the closing count and its review are each one operation in
-- one transaction. A shift handover closes the staff Till shift and records the
-- drawer count together, or refuses both. No personal cash-up is invented for a
-- shared drawer.

-- The Bar's single physical drawer is shared by default. Existing businesses
-- keep whatever value they already stored.
INSERT INTO bar_local.settings (key, value, version)
VALUES ('cash_model', '"shared_drawer"'::jsonb, 1)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION bar_local.validate_setting_value(p_key text, p_value jsonb)
RETURNS void LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_text text;
  v_numeric numeric;
BEGIN
  IF p_key IN ('business_name', 'receipt_footer') THEN
    IF jsonb_typeof(p_value) <> 'string' OR length(btrim(p_value #>> '{}')) = 0 OR length(p_value #>> '{}') > 500 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This setting must be a non-empty string of at most 500 characters.');
    END IF;
  ELSIF p_key = 'receipt_series' THEN
    v_text := p_value #>> '{}';
    IF jsonb_typeof(p_value) <> 'string' OR v_text !~ '^[A-Za-z0-9_-]{1,8}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The receipt series must be 1 to 8 letters, digits, hyphens or underscores.');
    END IF;
  ELSIF p_key = 'currency' THEN
    v_text := p_value #>> '{}';
    IF jsonb_typeof(p_value) <> 'string' OR v_text !~ '^[A-Z]{3}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Currency must be a three-letter uppercase ISO code.');
    END IF;
  ELSIF p_key = 'timezone' THEN
    v_text := p_value #>> '{}';
    IF jsonb_typeof(p_value) <> 'string' OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = v_text) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The timezone must be a valid IANA timezone name.');
    END IF;
  ELSIF p_key = 'cash_model' THEN
    v_text := p_value #>> '{}';
    IF jsonb_typeof(p_value) <> 'string' OR v_text NOT IN ('shared_drawer', 'personal') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The cash model must be shared_drawer or personal.');
    END IF;
  ELSIF p_key IN ('tax_inclusive', 'allow_negative_stock') THEN
    IF jsonb_typeof(p_value) <> 'boolean' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This setting must be a boolean value.');
    END IF;
  ELSIF p_key IN ('discount_approval_threshold_percent', 'discount_max_percent') THEN
    IF jsonb_typeof(p_value) NOT IN ('number', 'string') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This discount policy setting must be a number between 0 and 100.');
    END IF;
    IF jsonb_typeof(p_value) = 'string' AND (p_value #>> '{}') !~ '^[0-9]+(\.[0-9]+)?$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This discount policy setting must be a number between 0 and 100.');
    END IF;
    v_numeric := (p_value #>> '{}')::numeric;
    IF v_numeric < 0 OR v_numeric > 100 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This discount policy setting must be between 0 and 100 percent.');
    END IF;
  ELSIF p_key = 'default_tax_rate' THEN
    IF jsonb_typeof(p_value) <> 'number' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The default tax rate must be a number.');
    END IF;
    v_numeric := (p_value #>> '{}')::numeric;
    IF v_numeric < 0 OR v_numeric > 1 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The default tax rate must be between 0 and 1.');
    END IF;
  ELSE
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The setting is not recognised.');
  END IF;
END;
$$;

CREATE TABLE bar_local.drawer_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  business_date date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','submitted','approved','rejected')),
  opening_float numeric(14,2) NOT NULL CHECK (opening_float >= 0),
  counted_cash numeric(14,2) CHECK (counted_cash IS NULL OR counted_cash >= 0),
  expected_cash numeric(14,2) CHECK (expected_cash IS NULL OR expected_cash >= 0),
  variance numeric(14,2),
  notes text,
  submit_notes text,
  review_notes text,
  opened_by uuid NOT NULL REFERENCES bar_local.staff(id),
  opened_at timestamptz NOT NULL DEFAULT now(),
  submitted_by uuid REFERENCES bar_local.staff(id),
  submitted_at timestamptz,
  reviewed_by uuid REFERENCES bar_local.staff(id),
  reviewed_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  open_operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  submit_operation_id uuid UNIQUE REFERENCES bar_local.operations(operation_id),
  review_operation_id uuid UNIQUE REFERENCES bar_local.operations(operation_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE bar_local.drawer_periods OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.drawer_periods FROM PUBLIC,bar_local_runtime;
CREATE INDEX drawer_periods_outlet_idx ON bar_local.drawer_periods (business_id, outlet_id, opened_at DESC, id DESC);
CREATE UNIQUE INDEX drawer_periods_one_active ON bar_local.drawer_periods (business_id, outlet_id)
  WHERE status IN ('open','submitted','rejected');

CREATE TABLE bar_local.drawer_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  period_id uuid NOT NULL REFERENCES bar_local.drawer_periods(id),
  movement_type text NOT NULL CHECK (movement_type IN ('drop_to_safe','paid_out','float_topup','pouch_to_drawer','drawer_to_pouch')),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  reason text,
  operator_staff_id uuid NOT NULL REFERENCES bar_local.staff(id),
  actor_staff_id uuid NOT NULL REFERENCES bar_local.staff(id),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE bar_local.drawer_movements OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.drawer_movements FROM PUBLIC,bar_local_runtime;
CREATE INDEX drawer_movements_period_idx ON bar_local.drawer_movements (period_id, created_at, id);

CREATE TABLE bar_local.drawer_counts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  period_id uuid NOT NULL REFERENCES bar_local.drawer_periods(id),
  count_type text NOT NULL CHECK (count_type IN ('handover','closing')),
  counted_cash numeric(14,2) NOT NULL CHECK (counted_cash >= 0),
  notes text,
  operator_staff_id uuid NOT NULL REFERENCES bar_local.staff(id),
  actor_staff_id uuid NOT NULL REFERENCES bar_local.staff(id),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE bar_local.drawer_counts OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.drawer_counts FROM PUBLIC,bar_local_runtime;
CREATE INDEX drawer_counts_period_idx ON bar_local.drawer_counts (period_id, created_at, id);

CREATE OR REPLACE FUNCTION bar_local.drawer_expected_cash(p_period_id uuid)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE((
    SELECT p.opening_float
      + COALESCE((SELECT sum(st.amount) FROM bar_local.sale_tenders st
                    JOIN bar_local.sales sa ON sa.id=st.sale_id
                   WHERE sa.business_id=p.business_id AND sa.outlet_id=p.outlet_id
                     AND sa.business_date=p.business_date AND st.method='cash'
                     AND sa.status IN ('completed','returned') AND sa.created_at>=p.opened_at), 0)
      + COALESCE((SELECT sum(m.amount) FROM bar_local.drawer_movements m
                   WHERE m.period_id=p.id AND m.movement_type IN ('float_topup','pouch_to_drawer')), 0)
      - COALESCE((SELECT sum(m.amount) FROM bar_local.drawer_movements m
                   WHERE m.period_id=p.id AND m.movement_type IN ('drop_to_safe','paid_out','drawer_to_pouch')), 0)
      FROM bar_local.drawer_periods p WHERE p.id=p_period_id
  ), 0)::numeric(14,2);
$$;

-- Operator PIN approvals prove identity for drawer moves and handovers. The
-- approval still has to exist, be unconsumed/unexpired, match this exact
-- operation hash and carry the expected capability; only the required operator
-- may differ from the ordinary maker/checker split.
CREATE OR REPLACE FUNCTION bar_local.consume_drawer_approval(
  p_approval_id uuid,p_operation_hash text,p_capability text,
  p_business_id uuid,p_outlet_id uuid,p_required_staff uuid
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE a bar_local.approvals%ROWTYPE;
BEGIN
  IF p_approval_id IS NULL THEN
    PERFORM bar_local.raise_business('APPROVAL_REQUIRED','This drawer action requires the operator PIN approval.');
  END IF;
  SELECT * INTO a FROM bar_local.approvals WHERE id=p_approval_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('APPROVAL_INVALID','The operator approval could not be found.');
  END IF;
  IF a.business_id<>p_business_id OR a.outlet_id<>p_outlet_id THEN
    PERFORM bar_local.raise_business('APPROVAL_SCOPE_MISMATCH','The operator approval belongs to another business or outlet.');
  END IF;
  IF a.consumed_at IS NOT NULL THEN
    PERFORM bar_local.raise_business('APPROVAL_CONSUMED','This operator approval has already been used.');
  END IF;
  IF a.expires_at<=now() THEN
    PERFORM bar_local.raise_business('APPROVAL_EXPIRED','This operator approval has expired. Enter the PIN again.');
  END IF;
  IF a.capability<>p_capability OR a.operation_hash<>p_operation_hash THEN
    PERFORM bar_local.raise_business('APPROVAL_SCOPE_MISMATCH','This approval is bound to a different action.');
  END IF;
  IF p_required_staff IS NOT NULL AND a.approved_by<>p_required_staff THEN
    PERFORM bar_local.raise_business('APPROVAL_INVALID','The selected operator must enter their own PIN for this exact drawer action.');
  END IF;
  UPDATE bar_local.approvals SET consumed_at=now() WHERE id=p_approval_id;
  RETURN a.approved_by;
END;
$$;

-- ---------------------------------------------------------------------------
-- Commands
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION bar_local.cmd_drawer_period_open(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context; v_claim record; v_seq record;
  v_payload jsonb:=p_envelope->'payload'; v_float numeric(14,2);
  v_period bar_local.drawer_periods%ROWTYPE; v_result jsonb; v_receipt jsonb;
  v_code text; v_message text; v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF COALESCE(v_payload->>'opening_float','') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
       OR length(COALESCE(v_payload->>'notes',''))>2000 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Count the starting change and enter a non-negative amount with up to two decimal places.');
    END IF;
    v_float:=(v_payload->>'opening_float')::numeric;
    IF EXISTS(SELECT 1 FROM bar_local.drawer_periods
      WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
        AND status IN ('open','submitted','rejected')) THEN
      PERFORM bar_local.raise_business('DRAWER_ALREADY_OPEN','A drawer period is already open or awaiting review for this outlet. Refresh the drawer before opening another.');
    END IF;
    INSERT INTO bar_local.drawer_periods(business_id,outlet_id,business_date,status,opening_float,notes,
      opened_by,open_operation_id)
    VALUES(v_ctx.business_id,v_ctx.outlet_id,bar_local.current_business_date(),'open',v_float,
      NULLIF(v_payload->>'notes',''),v_ctx.staff_id,(p_envelope->>'operation_id')::uuid)
    RETURNING * INTO v_period;
    v_result:=jsonb_build_object('period_id',v_period.id,'status',v_period.status,'business_date',v_period.business_date,
      'opening_float',v_period.opening_float::text,'version',v_period.version);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,'drawer.period.opened',
      (p_envelope->>'operation_id')::uuid,NULL,v_result);
    v_receipt:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','drawer.period.opened','payload',v_result)),v_period.business_date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','result',v_result,'receipt',v_receipt);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN unique_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'DRAWER_ALREADY_OPEN','Another till opened this drawer period. Refresh the drawer.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cmd_drawer_period_movement(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context; v_claim record; v_seq record;
  v_payload jsonb:=p_envelope->'payload'; v_period bar_local.drawer_periods%ROWTYPE;
  v_type text:=v_payload->>'movement_type'; v_amount numeric(14,2); v_movement bar_local.drawer_movements%ROWTYPE;
  v_result jsonb; v_receipt jsonb; v_code text; v_message text; v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.cashup');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF v_type NOT IN ('drop_to_safe','paid_out','float_topup','pouch_to_drawer','drawer_to_pouch')
       OR COALESCE(v_payload->>'amount','') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
       OR (v_payload->>'amount')::numeric<=0
       OR length(COALESCE(v_payload->>'notes',''))>500 THEN
      PERFORM bar_local.raise_business('DRAWER_AMOUNT_INVALID','Choose a drawer movement and enter the cash amount with up to two decimal places.');
    END IF;
    IF v_type='paid_out' AND COALESCE(btrim(v_payload->>'notes'),'')='' THEN
      PERFORM bar_local.raise_business('DRAWER_REASON_REQUIRED','Say what the paid-out cash was for.');
    END IF;
    v_amount:=(v_payload->>'amount')::numeric;
    SELECT * INTO v_period FROM bar_local.drawer_periods
      WHERE id=(v_payload->>'period_id')::uuid AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('DRAWER_NOT_OPEN','Open the drawer period for this outlet before recording a movement.');
    END IF;
    IF v_period.status<>'open' THEN
      PERFORM bar_local.raise_business('DRAWER_NOT_OPEN','This drawer period is submitted or closed. Refresh the drawer.');
    END IF;
    PERFORM bar_local.consume_drawer_approval((v_payload->>'approval_id')::uuid,p_approval_hash,'pos.view',
      v_ctx.business_id,v_ctx.outlet_id,(v_payload->>'operator_staff_id')::uuid);
    INSERT INTO bar_local.drawer_movements(business_id,outlet_id,period_id,movement_type,amount,reason,
      operator_staff_id,actor_staff_id,operation_id)
    VALUES(v_ctx.business_id,v_ctx.outlet_id,v_period.id,v_type,v_amount,NULLIF(v_payload->>'notes',''),
      (v_payload->>'operator_staff_id')::uuid,v_ctx.staff_id,(p_envelope->>'operation_id')::uuid)
    RETURNING * INTO v_movement;
    v_result:=jsonb_build_object('movement_id',v_movement.id,'period_id',v_period.id,'movement_type',v_type,
      'amount',v_amount::text,'operator_staff_id',v_movement.operator_staff_id);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,'drawer.movement',
      (p_envelope->>'operation_id')::uuid,NULL,v_result);
    v_receipt:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','drawer.movement','payload',v_result)),v_period.business_date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','result',v_result,'receipt',v_receipt);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cmd_drawer_period_count(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context; v_claim record; v_seq record;
  v_payload jsonb:=p_envelope->'payload'; v_period bar_local.drawer_periods%ROWTYPE;
  v_count bar_local.drawer_counts%ROWTYPE; v_result jsonb; v_receipt jsonb;
  v_code text; v_message text; v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.cashup');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF v_payload->>'count_type' IS DISTINCT FROM 'handover'
       OR COALESCE(v_payload->>'counted_cash','') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
       OR length(COALESCE(v_payload->>'notes',''))>500 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter the counted drawer cash for a handover with up to two decimal places.');
    END IF;
    SELECT * INTO v_period FROM bar_local.drawer_periods
      WHERE id=(v_payload->>'period_id')::uuid AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('DRAWER_NOT_OPEN','Open the drawer period before recording a handover count.');
    END IF;
    IF v_period.status<>'open' THEN
      PERFORM bar_local.raise_business('DRAWER_NOT_OPEN','This drawer period is submitted or closed. Refresh the drawer.');
    END IF;
    PERFORM bar_local.consume_drawer_approval((v_payload->>'approval_id')::uuid,p_approval_hash,'pos.view',
      v_ctx.business_id,v_ctx.outlet_id,(v_payload->>'operator_staff_id')::uuid);
    INSERT INTO bar_local.drawer_counts(business_id,outlet_id,period_id,count_type,counted_cash,notes,
      operator_staff_id,actor_staff_id,operation_id)
    VALUES(v_ctx.business_id,v_ctx.outlet_id,v_period.id,'handover',(v_payload->>'counted_cash')::numeric,
      NULLIF(v_payload->>'notes',''),(v_payload->>'operator_staff_id')::uuid,v_ctx.staff_id,(p_envelope->>'operation_id')::uuid)
    RETURNING * INTO v_count;
    v_result:=jsonb_build_object('count_id',v_count.id,'period_id',v_period.id,'count_type','handover',
      'counted_cash',v_count.counted_cash::text);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,'drawer.count.handover',
      (p_envelope->>'operation_id')::uuid,NULL,v_result);
    v_receipt:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','drawer.count.handover','payload',v_result)),v_period.business_date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','result',v_result,'receipt',v_receipt);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cmd_drawer_period_submit(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context; v_claim record; v_seq record;
  v_payload jsonb:=p_envelope->'payload'; v_period bar_local.drawer_periods%ROWTYPE;
  v_counted numeric(14,2); v_expected numeric(14,2); v_before jsonb; v_result jsonb; v_receipt jsonb;
  v_code text; v_message text; v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.cashup');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF COALESCE(v_payload->>'counted_cash','') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
       OR length(COALESCE(v_payload->>'notes',''))>2000 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Count the drawer and enter a non-negative amount with up to two decimal places.');
    END IF;
    v_counted:=(v_payload->>'counted_cash')::numeric;
    SELECT * INTO v_period FROM bar_local.drawer_periods
      WHERE id=(v_payload->>'period_id')::uuid AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('DRAWER_NOT_OPEN','This drawer period was not found in this outlet. Refresh the drawer.');
    END IF;
    IF v_period.status NOT IN ('open','rejected') THEN
      PERFORM bar_local.raise_business('DRAWER_ALREADY_SUBMITTED','This drawer count is already submitted. A manager reviews it in Cash and close.');
    END IF;
    v_expected:=bar_local.drawer_expected_cash(v_period.id);
    v_before:=jsonb_build_object('status',v_period.status,'version',v_period.version,'counted_cash',v_period.counted_cash,
      'expected_cash',v_period.expected_cash,'review_notes',v_period.review_notes);
    UPDATE bar_local.drawer_periods SET status='submitted',counted_cash=v_counted,expected_cash=v_expected,
      variance=v_counted-v_expected,submit_notes=NULLIF(v_payload->>'notes',''),submitted_by=v_ctx.staff_id,
      submitted_at=now(),submit_operation_id=(p_envelope->>'operation_id')::uuid,version=version+1,updated_at=now()
     WHERE id=v_period.id RETURNING * INTO v_period;
    INSERT INTO bar_local.drawer_counts(business_id,outlet_id,period_id,count_type,counted_cash,notes,
      operator_staff_id,actor_staff_id,operation_id)
    VALUES(v_ctx.business_id,v_ctx.outlet_id,v_period.id,'closing',v_counted,NULLIF(v_payload->>'notes',''),
      v_ctx.staff_id,v_ctx.staff_id,(p_envelope->>'operation_id')::uuid);
    v_result:=jsonb_build_object('period_id',v_period.id,'status',v_period.status,'counted_cash',v_counted::text,
      'version',v_period.version);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,'drawer.period.submitted',
      (p_envelope->>'operation_id')::uuid,v_before,v_result);
    v_receipt:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','drawer.period.submitted','payload',v_result)),v_period.business_date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','result',v_result,'receipt',v_receipt);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN unique_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'DRAWER_ALREADY_SUBMITTED','Another till submitted this drawer count. Refresh before reviewing.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cmd_drawer_period_review(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context; v_claim record; v_seq record;
  v_payload jsonb:=p_envelope->'payload'; v_period bar_local.drawer_periods%ROWTYPE;
  v_decision text:=v_payload->>'decision'; v_approver uuid; v_before jsonb; v_result jsonb; v_receipt jsonb;
  v_code text; v_message text; v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.cashup');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF v_decision NOT IN ('approve','reject')
       OR (v_decision='reject' AND COALESCE(btrim(v_payload->>'notes'),'')='')
       OR length(COALESCE(v_payload->>'notes',''))>2000 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose approve or return for correction; a return needs a correction note.');
    END IF;
    SELECT * INTO v_period FROM bar_local.drawer_periods
      WHERE id=(v_payload->>'period_id')::uuid AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('DRAWER_NOT_OPEN','This drawer period was not found in this outlet. Refresh the drawer.');
    END IF;
    IF v_period.status<>'submitted' THEN
      PERFORM bar_local.raise_business('DRAWER_NOT_SUBMITTED','Only a submitted drawer count can be reviewed.');
    END IF;
    IF v_period.expected_cash IS NULL OR v_period.counted_cash IS NULL THEN
      PERFORM bar_local.raise_business('DRAWER_EVIDENCE_MISSING','The expected and counted cash are unavailable. Return this drawer for a fresh count after restoring the local service.');
    END IF;
    v_approver:=bar_local.consume_drawer_approval((v_payload->>'approval_id')::uuid,p_approval_hash,'pos.cashup',
      v_ctx.business_id,v_ctx.outlet_id,NULL);
    v_before:=jsonb_build_object('status',v_period.status,'version',v_period.version,'counted_cash',v_period.counted_cash,
      'expected_cash',v_period.expected_cash,'variance',v_period.variance);
    UPDATE bar_local.drawer_periods SET status=CASE WHEN v_decision='approve' THEN 'approved' ELSE 'rejected' END,
      review_notes=NULLIF(v_payload->>'notes',''),reviewed_by=v_approver,reviewed_at=now(),
      review_operation_id=(p_envelope->>'operation_id')::uuid,version=version+1,updated_at=now()
     WHERE id=v_period.id RETURNING * INTO v_period;
    v_result:=jsonb_build_object('period_id',v_period.id,'status',v_period.status,'version',v_period.version,
      'expected_cash',v_period.expected_cash::text,'counted_cash',v_period.counted_cash::text,
      'variance',v_period.variance::text,'self_reviewed',v_period.reviewed_by=v_period.submitted_by);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,'drawer.period.reviewed',
      (p_envelope->>'operation_id')::uuid,v_before,v_result);
    v_receipt:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','drawer.period.reviewed','payload',v_result)),v_period.business_date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','result',v_result,'receipt',v_receipt);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cmd_drawer_period_handover(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context; v_claim record; v_seq record;
  v_payload jsonb:=p_envelope->'payload'; v_shift bar_local.shifts%ROWTYPE;
  v_period bar_local.drawer_periods%ROWTYPE; v_attendance bar_local.workforce_attendance%ROWTYPE;
  v_attendance_before jsonb; v_counted numeric(14,2); v_count bar_local.drawer_counts%ROWTYPE;
  v_before jsonb; v_result jsonb; v_receipt jsonb; v_events jsonb;
  v_code text; v_message text; v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.cashup');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF COALESCE(v_payload->>'counted_cash','') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
       OR COALESCE(v_payload->>'expected_shift_version','') !~ '^[1-9][0-9]{0,8}$'
       OR length(COALESCE(v_payload->>'notes',''))>2000 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter the blind drawer count and refresh the shift before handing over.');
    END IF;
    v_counted:=(v_payload->>'counted_cash')::numeric;
    SELECT * INTO v_shift FROM bar_local.shifts
      WHERE id=(v_payload->>'shift_id')::uuid AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('SHIFT_REQUIRED','The Till shift could not be found in this outlet.');
    END IF;
    IF v_shift.status<>'open' THEN
      PERFORM bar_local.raise_business('SHIFT_CLOSED','This Till shift is no longer open. Refresh the handover list.');
    END IF;
    IF v_shift.version<>(v_payload->>'expected_shift_version')::integer THEN
      PERFORM bar_local.raise_business('SHIFT_VERSION_CONFLICT','This shift changed. Refresh before handing it over.');
    END IF;
    IF EXISTS(SELECT 1 FROM bar_local.tabs WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
      AND owner_staff_id=v_shift.staff_id AND status='open') THEN
      PERFORM bar_local.raise_business('TAB_NOT_OPEN','Settle or transfer this operator’s open tabs before the handover.');
    END IF;
    SELECT * INTO v_period FROM bar_local.drawer_periods
      WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND status='open' FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('DRAWER_NOT_OPEN','Open the shared drawer period before closing a Till shift as a shared-drawer handover.');
    END IF;
    IF NULLIF(v_payload->>'attendance_id','') IS NOT NULL THEN
      PERFORM bar_local.assert_feature('bar_accounting_workforce');
      SELECT * INTO v_attendance FROM bar_local.workforce_attendance
        WHERE id=(v_payload->>'attendance_id')::uuid AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
          AND staff_id=v_shift.staff_id AND (trading_shift_id IS NULL OR trading_shift_id=v_shift.id) FOR UPDATE;
      IF NOT FOUND OR v_attendance.status<>'open' THEN
        PERFORM bar_local.raise_business('ATTENDANCE_STATE_CONFLICT','The selected attendance period changed or does not belong to this shift. Refresh before handing over.');
      END IF;
      v_attendance_before:=bar_local.workforce_attendance_json(v_attendance.id);
    END IF;
    PERFORM bar_local.consume_drawer_approval((v_payload->>'approval_id')::uuid,p_approval_hash,'pos.view',
      v_ctx.business_id,v_ctx.outlet_id,v_shift.staff_id);
    v_before:=jsonb_build_object('shift_id',v_shift.id,'status',v_shift.status,'version',v_shift.version,
      'drawer_period_id',v_period.id,'drawer_status',v_period.status);
    UPDATE bar_local.shifts SET status='closed',closed_at=COALESCE(closed_at,now()),version=version+1
     WHERE id=v_shift.id RETURNING * INTO v_shift;
    INSERT INTO bar_local.drawer_counts(business_id,outlet_id,period_id,count_type,counted_cash,notes,
      operator_staff_id,actor_staff_id,operation_id)
    VALUES(v_ctx.business_id,v_ctx.outlet_id,v_period.id,'handover',v_counted,NULLIF(v_payload->>'notes',''),
      v_shift.staff_id,v_ctx.staff_id,(p_envelope->>'operation_id')::uuid)
    RETURNING * INTO v_count;
    IF v_attendance.id IS NOT NULL THEN
      UPDATE bar_local.workforce_attendance SET status='closed',clocked_out_at=now(),
        clock_out_note='Shared drawer handover',clock_out_operation_id=(p_envelope->>'operation_id')::uuid
        WHERE id=v_attendance.id;
    END IF;
    v_result:=jsonb_build_object('shift_id',v_shift.id,'shift_status',v_shift.status,'shift_version',v_shift.version,
      'drawer_period_id',v_period.id,'count_id',v_count.id,'counted_cash',v_counted::text);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,'drawer.period.handover',
      (p_envelope->>'operation_id')::uuid,v_before,v_result);
    v_events:=jsonb_build_array(
      jsonb_build_object('event_type','shift.closed','payload',jsonb_build_object('shift_id',v_shift.id,'status','closed')),
      jsonb_build_object('event_type','drawer.count.handover','payload',v_result));
    IF v_attendance.id IS NOT NULL THEN
      PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
        'workforce.attendance.clocked_out',(p_envelope->>'operation_id')::uuid,
        v_attendance_before,bar_local.workforce_attendance_json(v_attendance.id));
      v_result:=v_result||jsonb_build_object('attendance_id',v_attendance.id,'attendance_status','closed');
      v_events:=v_events||jsonb_build_array(jsonb_build_object('event_type','workforce.attendance.clocked_out',
        'payload',bar_local.workforce_attendance_json(v_attendance.id)));
    END IF;
    v_receipt:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,
      v_result,v_result,v_events,v_shift.business_date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_receipt,'result',v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_drawer_period_open(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_drawer_period_open(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_drawer_period_open(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_drawer_period_open(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_drawer_period_open(text,uuid,jsonb,text,text) TO bar_local_runtime;
ALTER FUNCTION bar_local.cmd_drawer_period_movement(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_drawer_period_movement(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_drawer_period_movement(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_drawer_period_movement(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_drawer_period_movement(text,uuid,jsonb,text,text) TO bar_local_runtime;
ALTER FUNCTION bar_local.cmd_drawer_period_count(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_drawer_period_count(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_drawer_period_count(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_drawer_period_count(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_drawer_period_count(text,uuid,jsonb,text,text) TO bar_local_runtime;
ALTER FUNCTION bar_local.cmd_drawer_period_submit(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_drawer_period_submit(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_drawer_period_submit(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_drawer_period_submit(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_drawer_period_submit(text,uuid,jsonb,text,text) TO bar_local_runtime;
ALTER FUNCTION bar_local.cmd_drawer_period_review(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_drawer_period_review(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_drawer_period_review(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_drawer_period_review(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_drawer_period_review(text,uuid,jsonb,text,text) TO bar_local_runtime;
ALTER FUNCTION bar_local.cmd_drawer_period_handover(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_drawer_period_handover(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_drawer_period_handover(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_drawer_period_handover(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_drawer_period_handover(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES('cmd_drawer_period_open'),('cmd_drawer_period_movement'),('cmd_drawer_period_count'),
  ('cmd_drawer_period_submit'),('cmd_drawer_period_review'),('cmd_drawer_period_handover')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Query
-- ---------------------------------------------------------------------------

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_drawer_period;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_drawer_period(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  c bar_local.session_context; v_outlet uuid; v_watermark bigint; v_scope jsonb; v_as_of text;
  v_period jsonb; v_expected jsonb; v_movements jsonb; v_counts jsonb; v_period_row bar_local.drawer_periods%ROWTYPE;
  v_can_review boolean;
BEGIN
  IF p_query IS DISTINCT FROM 'drawer.period' THEN
    RETURN bar_local.query_dispatch_before_drawer_period(p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  c:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities,'pos.view');
  v_outlet:=bar_local.query_outlet(c,COALESCE(p_filters,'{}'::jsonb));
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of:=to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope:=jsonb_build_object('business_id',c.business_id,'outlet_id',v_outlet,'actor_staff_id',c.staff_id,
    'role',c.role,'device_id',c.device_id);
  SELECT * INTO v_period_row FROM bar_local.drawer_periods
    WHERE business_id=c.business_id AND outlet_id=v_outlet
    ORDER BY opened_at DESC,id DESC LIMIT 1;
  v_can_review:=('pos.cashup'=ANY(COALESCE(c.capabilities,ARRAY[]::text[])));
  IF v_period_row.id IS NOT NULL THEN
    v_period:=jsonb_build_object('id',v_period_row.id,'business_date',v_period_row.business_date,
      'status',v_period_row.status,'opening_float',v_period_row.opening_float::text,
      'counted_cash',CASE WHEN v_period_row.counted_cash IS NULL THEN NULL ELSE v_period_row.counted_cash::text END,
      'notes',v_period_row.notes,'submit_notes',v_period_row.submit_notes,'review_notes',v_period_row.review_notes,
      'opened_by',v_period_row.opened_by,'opened_at',v_period_row.opened_at,
      'submitted_by',v_period_row.submitted_by,'submitted_at',v_period_row.submitted_at,
      'reviewed_by',v_period_row.reviewed_by,'reviewed_at',v_period_row.reviewed_at,'version',v_period_row.version);
    IF v_can_review AND v_period_row.status IN ('submitted','approved') THEN
      v_expected:=jsonb_build_object('success',true,'expected_cash_drawer',v_period_row.expected_cash::text,
        'variance',v_period_row.variance::text);
    END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id',m.id,'movement_type',m.movement_type,'amount',m.amount::text,
      'reason',m.reason,'notes',m.reason,'operator_staff_id',m.operator_staff_id,'created_at',m.created_at)
      ORDER BY m.created_at,m.id),'[]'::jsonb) INTO v_movements
      FROM bar_local.drawer_movements m WHERE m.period_id=v_period_row.id;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id',k.id,'count_type',k.count_type,'counted_cash',k.counted_cash::text,
      'notes',k.notes,'operator_staff_id',k.operator_staff_id,'created_at',k.created_at)
      ORDER BY k.created_at,k.id),'[]'::jsonb) INTO v_counts
      FROM bar_local.drawer_counts k WHERE k.period_id=v_period_row.id;
  END IF;
  RETURN jsonb_build_object('data',jsonb_build_object('period',v_period,'expected',v_expected,
      'movements',COALESCE(v_movements,'[]'::jsonb),'counts',COALESCE(v_counts,'[]'::jsonb)),
    'pagination',jsonb_build_object('has_more',false,'next_cursor',NULL),'snapshot_watermark',COALESCE(v_watermark,0),
    'scope',v_scope,'as_of',v_as_of,'complete',true,'unavailable','[]'::jsonb);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
