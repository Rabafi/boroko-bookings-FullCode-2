-- Preserve the local-only business profile collected during setup and expose
-- its editable fields through a scoped, versioned query/command contract.
ALTER TABLE bar_local.business
  ADD COLUMN IF NOT EXISTS profile_version integer NOT NULL DEFAULT 1 CHECK (profile_version >= 1);

CREATE FUNCTION bar_local.query_business_profile(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  business_row bar_local.business%ROWTYPE;
  watermark bigint;
  as_of text;
BEGIN
  c := bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities,'pos.view');
  SELECT * INTO business_row FROM bar_local.business WHERE id=c.business_id;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('TENANT_SCOPE_MISMATCH','The business profile does not belong to this local session.');
  END IF;
  SELECT commit_sequence INTO watermark FROM bar_local.authority_counter WHERE singleton;
  as_of := to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  RETURN jsonb_build_object(
    'data',jsonb_build_object('id',business_row.id,'name',business_row.name,'currency',business_row.currency,
      'timezone',business_row.timezone,'profile',business_row.profile,'version',business_row.profile_version),
    'pagination',jsonb_build_object('next_cursor',NULL,'has_more',false),'snapshot_watermark',watermark,
    'scope',jsonb_build_object('business_id',c.business_id,'outlet_id',c.outlet_id,
      'actor_staff_id',c.staff_id,'role',c.role,'device_id',c.device_id),
    'as_of',as_of,'complete',true,'unavailable','[]'::jsonb
  );
END;
$$;
ALTER FUNCTION bar_local.query_business_profile(text,uuid,uuid,bigint) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_business_profile(text,uuid,uuid,bigint) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.query_business_profile(text,uuid,uuid,bigint) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
  VALUES ('query_business_profile') ON CONFLICT DO NOTHING;

CREATE FUNCTION bar_local.cmd_business_profile_update(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  claim record;
  seq record;
  p jsonb := p_envelope->'payload';
  current_profile bar_local.business%ROWTYPE;
  profile_key text;
  profile_value jsonb;
  field_limit integer;
  before_state jsonb;
  result jsonb;
  code text;
  message text;
  err jsonb;
BEGIN
  c := bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'settings.manage');
  SELECT * INTO claim FROM bar_local.claim_operation(c,p_envelope,p_payload_hash);
  IF claim.replayed THEN
    IF claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',claim.receipt,'result',claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',claim.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  BEGIN
    IF length(btrim(COALESCE(p->>'business_name',''))) NOT BETWEEN 1 AND 200
      OR COALESCE(p->>'currency','') !~ '^[A-Z]{3}$'
      OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=p->>'timezone')
      OR length(btrim(COALESCE(p->>'reason',''))) NOT BETWEEN 8 AND 500
      OR jsonb_typeof(p->'profile') IS DISTINCT FROM 'object' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','The local business profile is incomplete or invalid. No profile was changed.');
    END IF;
    FOR profile_key,profile_value IN SELECT key,value FROM jsonb_each(p->'profile') LOOP
      field_limit := CASE profile_key WHEN 'company_name' THEN 200 WHEN 'address' THEN 240 WHEN 'city' THEN 120
        WHEN 'country' THEN 120 WHEN 'phone' THEN 80 WHEN 'email' THEN 254 WHEN 'website' THEN 240
        WHEN 'vat_number' THEN 80 ELSE 0 END;
      IF field_limit=0 OR jsonb_typeof(profile_value) IS DISTINCT FROM 'string'
        OR length(profile_value #>> '{}') > field_limit THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','A local business profile field is unsupported or too long.');
      END IF;
    END LOOP;
    SELECT * INTO current_profile FROM bar_local.business WHERE id=c.business_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('TENANT_SCOPE_MISMATCH','The local business profile could not be verified.');
    END IF;
    IF current_profile.profile_version <> (p->>'expected_version')::integer THEN
      PERFORM bar_local.raise_business('VERSION_CONFLICT','The local business profile changed. Refresh and review it before saving again.');
    END IF;
    IF p->>'currency' IS DISTINCT FROM current_profile.currency AND (
      EXISTS (SELECT 1 FROM bar_local.sales WHERE business_id=c.business_id)
      OR EXISTS (SELECT 1 FROM bar_local.journal_entries WHERE business_id=c.business_id)
      OR EXISTS (SELECT 1 FROM bar_local.cashups WHERE business_id=c.business_id)
      OR EXISTS (SELECT 1 FROM bar_local.expenses WHERE business_id=c.business_id)
      OR EXISTS (SELECT 1 FROM bar_local.credit_ledger WHERE business_id=c.business_id)
      OR EXISTS (SELECT 1 FROM bar_local.ap_invoices WHERE business_id=c.business_id)
      OR EXISTS (SELECT 1 FROM bar_local.ap_payments WHERE business_id=c.business_id)
      OR EXISTS (SELECT 1 FROM bar_local.bank_statement_lines WHERE business_id=c.business_id)
      OR EXISTS (SELECT 1 FROM bar_local.tax_return_periods WHERE business_id=c.business_id)
      OR EXISTS (SELECT 1 FROM bar_local.payroll_runs WHERE business_id=c.business_id)
      OR EXISTS (SELECT 1 FROM bar_local.budgets WHERE business_id=c.business_id)
      OR EXISTS (SELECT 1 FROM bar_local.tip_payouts WHERE business_id=c.business_id)
    ) THEN
      PERFORM bar_local.raise_business('BUSINESS_CURRENCY_LOCKED','Currency cannot change after local sales, customer credit, cash-ups, expenses, supplier payments, bank records, payroll or accounting entries exist. Historical amounts must keep their original currency.');
    END IF;
    IF p->>'timezone' IS DISTINCT FROM current_profile.timezone AND (
      EXISTS (SELECT 1 FROM bar_local.shifts WHERE business_id=c.business_id AND status='open')
      OR EXISTS (SELECT 1 FROM bar_local.drawer_periods WHERE business_id=c.business_id AND status IN ('open','submitted','rejected'))
      OR EXISTS (SELECT 1 FROM bar_local.workforce_attendance WHERE business_id=c.business_id AND status='open')
    ) THEN
      PERFORM bar_local.raise_business('BUSINESS_TIMEZONE_LOCKED','Close open Till shifts and attendance, and resolve submitted drawer periods before changing the business time zone.');
    END IF;
    before_state:=jsonb_build_object('business_id',current_profile.id,'name',current_profile.name,
      'currency',current_profile.currency,'timezone',current_profile.timezone,
      'profile',current_profile.profile,'version',current_profile.profile_version);
    UPDATE bar_local.business SET name=btrim(p->>'business_name'),currency=p->>'currency',timezone=p->>'timezone',
      profile=COALESCE(profile,'{}'::jsonb)||(p->'profile'),profile_version=profile_version+1
      WHERE id=c.business_id RETURNING * INTO current_profile;
    UPDATE bar_local.settings SET value=to_jsonb(current_profile.name),version=version+1,updated_at=now() WHERE key='business_name';
    UPDATE bar_local.settings SET value=to_jsonb(current_profile.currency),version=version+1,updated_at=now() WHERE key='currency';
    UPDATE bar_local.settings SET value=to_jsonb(current_profile.timezone),version=version+1,updated_at=now() WHERE key='timezone';
    result:=jsonb_build_object('business_id',c.business_id,'name',current_profile.name,'currency',current_profile.currency,
      'timezone',current_profile.timezone,'profile',current_profile.profile,'version',current_profile.profile_version,
      'reason',btrim(p->>'reason'));
    PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,
      'business.profile.updated',(p_envelope->>'operation_id')::uuid,before_state,result);
    result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,seq.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type','business.profile.updated','payload',result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',result,'result',result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
    err:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_business_profile_update(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_business_profile_update(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_business_profile_update(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
  VALUES ('cmd_business_profile_update') ON CONFLICT DO NOTHING;
