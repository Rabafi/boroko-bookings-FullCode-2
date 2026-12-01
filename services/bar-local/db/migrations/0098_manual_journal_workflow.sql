-- Original General Ledger maker/checker workflow. No customer rows are rewritten.
CREATE TABLE bar_local.manual_journal_drafts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL REFERENCES bar_local.business(id),
 outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id), payload jsonb NOT NULL, payload_hash text NOT NULL,
 status text NOT NULL CHECK(status IN ('submitted','approved','posted')), version integer NOT NULL DEFAULT 1,
 created_by uuid NOT NULL REFERENCES bar_local.staff(id), approved_by uuid REFERENCES bar_local.staff(id),
 approved_at timestamptz, posted_by uuid REFERENCES bar_local.staff(id), posted_at timestamptz,
 journal_entry_id uuid UNIQUE REFERENCES bar_local.journal_entries(id),
 create_operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id), created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(approved_by IS NULL OR approved_by<>created_by)
);
ALTER TABLE bar_local.manual_journal_drafts OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.manual_journal_drafts FROM PUBLIC,bar_local_runtime;
CREATE INDEX manual_journal_scope ON bar_local.manual_journal_drafts(business_id,outlet_id,created_at);

CREATE FUNCTION bar_local.cmd_manual_journal_action(p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
 c bar_local.session_context; claim record; seq record; p jsonb:=p_envelope->'payload';
 draft bar_local.manual_journal_drafts%ROWTYPE; item jsonb; deb numeric:=0; cred numeric:=0;
 d numeric; cr numeric; result jsonb; entry uuid; v_period text; v_code text; v_message text; err jsonb;
 action text:=p_envelope->>'command'; op uuid:=(p_envelope->>'operation_id')::uuid;
BEGIN
 c:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,(p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
 IF action='accounting.manual.approve' THEN PERFORM bar_local.assert_capability(c.capabilities,'accounting.approve');
 ELSE PERFORM bar_local.assert_capability(c.capabilities,'accounting.manage'); END IF;
 PERFORM bar_local.assert_feature('bar_accounting_workforce');
 SELECT * INTO claim FROM bar_local.claim_operation(c,p_envelope,p_payload_hash);
 IF claim.replayed THEN
  IF claim.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',claim.receipt,'result',claim.result); END IF;
  RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',claim.error);
 END IF;
 SELECT * INTO seq FROM bar_local.allocate_sequence();
 BEGIN
  IF action='accounting.manual.submit' THEN
   IF jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'lines') NOT BETWEEN 2 AND 500
    OR length(btrim(COALESCE(p->>'description',''))) NOT BETWEEN 1 AND 1000
    OR length(btrim(COALESCE(p->>'evidence_ref',''))) NOT BETWEEN 1 AND 1000
    OR COALESCE(p->>'entry_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','A dated description, evidence reference and balanced journal lines are required.'); END IF;
   FOR item IN SELECT value FROM jsonb_array_elements(p->'lines') LOOP
    IF COALESCE(item->>'debit','') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$' OR COALESCE(item->>'credit','') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$' THEN
     PERFORM bar_local.raise_business('VALIDATION_FAILED','Journal amounts must have at most two decimal places.'); END IF;
    d:=(item->>'debit')::numeric; cr:=(item->>'credit')::numeric;
    IF (d>0)=(cr>0) OR NOT EXISTS(SELECT 1 FROM bar_local.accounting_accounts WHERE code=item->>'account_id' AND active) THEN
     PERFORM bar_local.raise_business('VALIDATION_FAILED','Each line needs an active account and exactly one positive debit or credit.'); END IF;
    deb:=deb+d; cred:=cred+cr;
   END LOOP;
   IF deb<>cred OR deb<=0 OR deb>999999999999.99 THEN PERFORM bar_local.raise_business('VALIDATION_FAILED','The journal must balance within the supported amount.'); END IF;
   v_period:=to_char((p->>'entry_date')::date,'YYYY-MM');
   IF EXISTS(SELECT 1 FROM bar_local.accounting_periods WHERE accounting_periods.period=v_period AND status='closed') THEN
    PERFORM bar_local.raise_business('PERIOD_LOCKED','The accounting period is closed.'); END IF;
   INSERT INTO bar_local.manual_journal_drafts(business_id,outlet_id,payload,payload_hash,status,created_by,create_operation_id)
    VALUES(c.business_id,c.outlet_id,p,encode(sha256(convert_to(p::text,'UTF8')),'hex'),'submitted',c.staff_id,op) RETURNING * INTO draft;
  ELSIF action IN ('accounting.manual.approve','accounting.manual.post') THEN
   SELECT * INTO draft FROM bar_local.manual_journal_drafts WHERE id=(p->>'draft_id')::uuid AND business_id=c.business_id AND outlet_id=c.outlet_id FOR UPDATE;
   IF NOT FOUND THEN PERFORM bar_local.raise_business('JOURNAL_NOT_FOUND','The manual journal was not found in this outlet.'); END IF;
   IF draft.version<>(p->>'expected_version')::integer THEN PERFORM bar_local.raise_business('JOURNAL_VERSION_CONFLICT','The journal changed. Refresh its status before another action.'); END IF;
   IF draft.payload_hash<>encode(sha256(convert_to(draft.payload::text,'UTF8')),'hex') THEN PERFORM bar_local.raise_business('JOURNAL_EVIDENCE_CHANGED','The approved journal evidence changed. Keep the record and contact support.'); END IF;
   IF action='accounting.manual.approve' THEN
    IF draft.status<>'submitted' OR draft.created_by=c.staff_id THEN PERFORM bar_local.raise_business('INDEPENDENT_APPROVAL_REQUIRED','Another authorised person must approve the submitted journal.'); END IF;
    UPDATE bar_local.manual_journal_drafts SET status='approved',approved_by=c.staff_id,approved_at=now(),version=version+1 WHERE id=draft.id RETURNING * INTO draft;
   ELSE
    IF draft.status<>'approved' OR draft.approved_by IS NULL OR draft.approved_by=draft.created_by THEN PERFORM bar_local.raise_business('INDEPENDENT_APPROVAL_REQUIRED','The journal needs independent approval before posting.'); END IF;
    IF NOT EXISTS(SELECT 1 FROM bar_local.staff WHERE id=draft.approved_by AND business_id=c.business_id AND status='active' AND (role='owner' OR 'accounting.approve'=ANY(capabilities))) THEN
     PERFORM bar_local.raise_business('APPROVAL_INVALID','The approver no longer has active accounting approval rights.'); END IF;
    v_period:=to_char((draft.payload->>'entry_date')::date,'YYYY-MM');
    -- Serialize with period close; the existing close command locks this row on update.
    PERFORM 1 FROM bar_local.accounting_periods WHERE accounting_periods.period=v_period FOR UPDATE;
    IF EXISTS(SELECT 1 FROM bar_local.accounting_periods WHERE accounting_periods.period=v_period AND status='closed') THEN PERFORM bar_local.raise_business('PERIOD_LOCKED','The accounting period is closed.'); END IF;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(draft.payload->'lines') line WHERE NOT EXISTS(SELECT 1 FROM bar_local.accounting_accounts WHERE code=line->>'account_id' AND active)) THEN PERFORM bar_local.raise_business('VALIDATION_FAILED','A journal account is no longer active.'); END IF;
    SELECT sum((line->>'debit')::numeric),sum((line->>'credit')::numeric) INTO deb,cred FROM jsonb_array_elements(draft.payload->'lines') line;
    INSERT INTO bar_local.journal_entries(business_id,entry_date,period,memo,source_type,source_id,operation_id)
     VALUES(c.business_id,(draft.payload->>'entry_date')::date,v_period,draft.payload->>'description','manual.approved',draft.id,op) RETURNING id INTO entry;
    INSERT INTO bar_local.journal_lines(entry_id,account_code,debit,credit,description)
     SELECT entry,line->>'account_id',(line->>'debit')::numeric,(line->>'credit')::numeric,line->>'memo' FROM jsonb_array_elements(draft.payload->'lines') line;
    UPDATE bar_local.manual_journal_drafts SET status='posted',posted_by=c.staff_id,posted_at=now(),journal_entry_id=entry,version=version+1 WHERE id=draft.id RETURNING * INTO draft;
   END IF;
  ELSE PERFORM bar_local.raise_business('COMMAND_NOT_REGISTERED','Unknown manual journal action.'); END IF;
  result:=jsonb_build_object('id',draft.id,'status',draft.status,'version',draft.version,'entry_id',draft.journal_entry_id,'debits',deb,'credits',cred);
  PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,action,op,NULL,result||jsonb_build_object('evidence',draft.payload,'created_by',draft.created_by,'approved_by',draft.approved_by));
  result:=bar_local.finish_committed(op,seq.commit_sequence,result,result,jsonb_build_array(jsonb_build_object('event_type',action,'payload',result||jsonb_build_object('evidence',draft.payload,'created_by',draft.created_by,'approved_by',draft.approved_by))),(draft.payload->>'entry_date')::date);
  RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',result,'result',result);
 EXCEPTION WHEN SQLSTATE 'BL001' THEN
  GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
  err:=bar_local.record_refusal(op,v_code,v_message); RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
 END;
END; $$;
ALTER FUNCTION bar_local.cmd_manual_journal_action(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_manual_journal_action(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_manual_journal_action(text,uuid,jsonb,text,text) TO bar_local_runtime;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_manual_journals;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_manual_journals(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; d bar_local.manual_journal_drafts%ROWTYPE; data jsonb; watermark bigint;
BEGIN
 IF p_query<>'accounting.manual_journal' THEN RETURN bar_local.query_dispatch_before_manual_journals(p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters); END IF;
 c:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
 PERFORM bar_local.assert_capability(c.capabilities,'accounting.read'); PERFORM bar_local.assert_feature('bar_accounting_workforce');
 IF (NULLIF(p_filters->>'draft_id','') IS NULL)=(NULLIF(p_filters->>'operation_id','') IS NULL) THEN PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose one draft or original submission operation.'); END IF;
 SELECT * INTO d FROM bar_local.manual_journal_drafts WHERE business_id=c.business_id AND outlet_id=c.outlet_id
  AND ((p_filters->>'draft_id' IS NOT NULL AND id=(p_filters->>'draft_id')::uuid) OR (p_filters->>'operation_id' IS NOT NULL AND create_operation_id=(p_filters->>'operation_id')::uuid));
 IF NOT FOUND THEN data:=jsonb_build_object('found',false); ELSE data:=jsonb_build_object('found',true,'id',d.id,'status',d.status,'version',d.version,'payload',d.payload,'created_by',d.created_by,'approved_by',d.approved_by,'entry_id',d.journal_entry_id); END IF;
 SELECT commit_sequence INTO watermark FROM bar_local.authority_counter WHERE singleton;
 RETURN jsonb_build_object('data',data,'as_of',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'complete',true,'snapshot_watermark',COALESCE(watermark,0),'scope',jsonb_build_object('business_id',c.business_id,'outlet_id',c.outlet_id,'actor_staff_id',c.staff_id,'role',c.role,'device_id',c.device_id),'pagination',jsonb_build_object('next_cursor',NULL,'has_more',false),'unavailable','[]'::jsonb);
END; $$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;

-- Preserve already-recorded raw journal recovery; new manual work must pass maker/checker.
ALTER FUNCTION bar_local.cmd_journal_post(text,uuid,jsonb,text,text) RENAME TO cmd_journal_post_before_maker_checker;
REVOKE ALL ON FUNCTION bar_local.cmd_journal_post_before_maker_checker(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.cmd_journal_post(p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context;
BEGIN
 c:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,(p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
 PERFORM bar_local.assert_capability(c.capabilities,'accounting.manage');
 IF EXISTS(SELECT 1 FROM bar_local.operations WHERE operation_id=(p_envelope->>'operation_id')::uuid AND business_id=c.business_id AND outlet_id=c.outlet_id) THEN
  RETURN bar_local.cmd_journal_post_before_maker_checker(p_token_hash,p_device_id,p_envelope,p_payload_hash,p_approval_hash);
 END IF;
 PERFORM bar_local.raise_business('INDEPENDENT_APPROVAL_REQUIRED','Submit the manual journal for independent approval before posting. Existing original-operation recovery remains available.');
 RETURN NULL;
END; $$;
ALTER FUNCTION bar_local.cmd_journal_post(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_journal_post(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_journal_post(text,uuid,jsonb,text,text) TO bar_local_runtime;
