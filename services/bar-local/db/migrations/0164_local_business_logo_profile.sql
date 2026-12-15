-- Keep local Bar business branding inside its scoped profile JSON. The service
-- contract validates the complete PNG stream; SQL repeats bounded canonical
-- data-URL, signature, IHDR and dimension checks before the profile is saved.
CREATE OR REPLACE FUNCTION bar_local.cmd_business_profile_update(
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
  logo_data_url text;
  logo_encoded text;
  logo_bytes bytea;
  logo_width bigint;
  logo_height bigint;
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
        WHEN 'vat_number' THEN 80 WHEN 'logo_data_url' THEN 174786 ELSE 0 END;
      IF field_limit=0 OR jsonb_typeof(profile_value) IS DISTINCT FROM 'string'
        OR length(profile_value #>> '{}') > field_limit THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','A local business profile field is unsupported or too long.');
      END IF;
      IF profile_key='logo_data_url' AND profile_value #>> '{}' <> '' THEN
        logo_data_url := profile_value #>> '{}';
        IF logo_data_url !~ '^data:image/png;base64,([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$'
          OR length(logo_data_url) > 174786 THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED','The local business logo must be canonical PNG data no larger than 128 KiB.');
        END IF;
        logo_encoded := substr(logo_data_url,23);
        BEGIN
          logo_bytes := decode(logo_encoded,'base64');
        EXCEPTION WHEN others THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED','The local business logo data could not be decoded.');
        END;
        IF octet_length(logo_bytes) > 131072 OR octet_length(logo_bytes) < 33
          OR regexp_replace(encode(logo_bytes,'base64'),E'[\r\n]','','g') <> logo_encoded
          OR substring(logo_bytes from 1 for 8) <> decode('89504e470d0a1a0a','hex')
          OR substring(logo_bytes from 9 for 4) <> decode('0000000d','hex')
          OR substring(logo_bytes from 13 for 4) <> convert_to('IHDR','UTF8')
          OR get_byte(logo_bytes,24) <> 8 OR get_byte(logo_bytes,25) NOT IN (2,6)
          OR get_byte(logo_bytes,26) <> 0 OR get_byte(logo_bytes,27) <> 0 OR get_byte(logo_bytes,28) <> 0 THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED','The local business logo must contain a valid, non-interlaced RGB or RGBA PNG header.');
        END IF;
        logo_width := get_byte(logo_bytes,16)::bigint*16777216 + get_byte(logo_bytes,17)::bigint*65536
          + get_byte(logo_bytes,18)::bigint*256 + get_byte(logo_bytes,19);
        logo_height := get_byte(logo_bytes,20)::bigint*16777216 + get_byte(logo_bytes,21)::bigint*65536
          + get_byte(logo_bytes,22)::bigint*256 + get_byte(logo_bytes,23);
        IF logo_width < 1 OR logo_height < 1 OR logo_width > 1024 OR logo_height > 1024
          OR logo_width::numeric*logo_height::numeric > 1000000 THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED','The local business logo must be no larger than 1024 × 1024 pixels.');
        END IF;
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
