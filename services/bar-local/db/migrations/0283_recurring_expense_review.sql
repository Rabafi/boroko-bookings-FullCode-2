-- Recurring expense preparation is local and never posts a journal. Versions
-- and occurrence snapshots remain available after edits and discards.
CREATE TABLE bar_local.expense_recurring_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id), owner_id uuid NOT NULL REFERENCES bar_local.staff(id),
  version integer NOT NULL CHECK(version>0), active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE bar_local.expense_recurring_versions (
  template_id uuid NOT NULL REFERENCES bar_local.expense_recurring_templates(id), version integer NOT NULL,
  effective_on date NOT NULL, first_due date NOT NULL, end_on date,
  cadence text NOT NULL CHECK(cadence IN ('weekly','monthly','yearly')),
  amount_policy text NOT NULL CHECK(amount_policy IN ('fixed','review')),
  amount numeric(14,2), currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
  category text NOT NULL, description text NOT NULL, source_reference text NOT NULL,
  supplier_id uuid REFERENCES bar_local.suppliers(id), expense_account_code text NOT NULL REFERENCES bar_local.accounting_accounts(code),
  payment_account_code text NOT NULL REFERENCES bar_local.accounting_accounts(code), receipt_required boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(template_id,version),
  CHECK(end_on IS NULL OR end_on>=first_due),
  CHECK((amount_policy='fixed' AND amount>0) OR (amount_policy='review' AND amount IS NULL))
);
CREATE TABLE bar_local.expense_recurring_occurrences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), template_id uuid NOT NULL REFERENCES bar_local.expense_recurring_templates(id),
  template_version integer NOT NULL, due_date date NOT NULL, snapshot jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','discarded','posted')),
  version integer NOT NULL DEFAULT 1 CHECK(version>0), reason text, expense_id uuid REFERENCES bar_local.expenses(id),
  posting_operation_id uuid UNIQUE, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(template_id,due_date), FOREIGN KEY(template_id,template_version)
    REFERENCES bar_local.expense_recurring_versions(template_id,version)
);
ALTER TABLE bar_local.expense_recurring_templates OWNER TO bar_local_migrator;
ALTER TABLE bar_local.expense_recurring_versions OWNER TO bar_local_migrator;
ALTER TABLE bar_local.expense_recurring_occurrences OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.expense_recurring_templates,bar_local.expense_recurring_versions,
  bar_local.expense_recurring_occurrences FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.recurring_expense_due(p_first date,p_cadence text,p_index integer)
RETURNS date LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE p_cadence WHEN 'weekly' THEN p_first + p_index*7
    WHEN 'monthly' THEN (p_first + make_interval(months=>p_index))::date
    WHEN 'yearly' THEN (p_first + make_interval(years=>p_index))::date END;
$$;
ALTER FUNCTION bar_local.recurring_expense_due(date,text,integer) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.recurring_expense_due(date,text,integer) FROM PUBLIC,bar_local_runtime;

-- Serialize nonempty receipt references for regular and recurring expenses.
CREATE FUNCTION bar_local.guard_expense_reference()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE ref text:=lower(btrim(COALESCE(NEW.reference,'')));
BEGIN
  IF ref<>'' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('expense-ref:'||NEW.business_id||':'||NEW.outlet_id||':'||COALESCE(NEW.supplier_id::text,'')||':'||ref,0));
    IF EXISTS(SELECT 1 FROM bar_local.expenses e WHERE e.business_id=NEW.business_id AND e.outlet_id=NEW.outlet_id
      AND e.supplier_id IS NOT DISTINCT FROM NEW.supplier_id AND lower(btrim(e.reference))=ref) THEN
      PERFORM bar_local.raise_business('DUPLICATE_EXPENSE_REFERENCE','This supplier receipt reference is already recorded. Review the original expense.');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.guard_expense_reference() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_expense_reference() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER expense_reference_guard BEFORE INSERT ON bar_local.expenses
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_expense_reference();

CREATE FUNCTION bar_local.cmd_accounting_expense_recurring(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; cl record; seq record; p jsonb:=p_envelope->'payload';
  t bar_local.expense_recurring_templates%ROWTYPE; v bar_local.expense_recurring_versions%ROWTYPE;
  o bar_local.expense_recurring_occurrences%ROWTYPE; action text:=p->>'action';
  tid uuid; expected integer; effective date; first_date date; end_date date; due date; next_effective date;
  n integer:=0; i integer; result jsonb; err jsonb; error_code text; message text; posted jsonb;
BEGIN
  c:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'accounting.manage');
  IF action='post' THEN
    BEGIN
      PERFORM bar_local.assert_owner_addon('bar_accounting_workforce');
      SELECT x.* INTO o FROM bar_local.expense_recurring_occurrences x JOIN bar_local.expense_recurring_templates y ON y.id=x.template_id
        WHERE x.id=(p->>'occurrence_id')::uuid AND y.business_id=c.business_id AND y.outlet_id=c.outlet_id AND y.owner_id=c.staff_id FOR UPDATE OF x;
      IF NOT FOUND THEN PERFORM bar_local.raise_business('RECURRENCE_REVIEW_REQUIRED','Refresh the owned review draft.'); END IF;
      IF o.status='posted' AND o.posting_operation_id=(p_envelope->>'operation_id')::uuid THEN
        RETURN bar_local.cmd_expense_create(p_token_hash,p_device_id,p_envelope,p_payload_hash,p_approval_hash);
      END IF;
      IF COALESCE(p->>'amount','') !~ '^(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$'
        OR (p->>'amount')::numeric<=0 OR length(COALESCE(p->>'reference',''))>120
        OR o.status<>'draft' OR o.version IS DISTINCT FROM (p->>'expected_version')::integer
        OR (COALESCE((o.snapshot->>'receipt_required')::boolean,false) AND length(btrim(COALESCE(p->>'reference','')))<1)
        OR p->>'currency' IS DISTINCT FROM o.snapshot->>'currency'
        OR p->>'currency' IS DISTINCT FROM (SELECT currency FROM bar_local.business WHERE id=c.business_id)
        OR p->>'category' IS DISTINCT FROM o.snapshot->>'category' OR p->>'description' IS DISTINCT FROM o.snapshot->>'description'
        OR p->>'expense_account_code' IS DISTINCT FROM o.snapshot->>'expense_account_code'
        OR p->>'payment_account_code' IS DISTINCT FROM o.snapshot->>'payment_account_code'
        OR NULLIF(p->>'supplier_id','') IS DISTINCT FROM o.snapshot->>'supplier_id'
        OR (o.snapshot->>'amount_policy'='fixed' AND (p->>'amount')::numeric IS DISTINCT FROM (o.snapshot->>'amount')::numeric) THEN
        PERFORM bar_local.raise_business('RECURRENCE_REVIEW_REQUIRED','Refresh the draft and provide its required receipt, amount and currency.');
      END IF;
      posted:=bar_local.cmd_expense_create(p_token_hash,p_device_id,p_envelope,p_payload_hash,p_approval_hash);
      IF COALESCE(posted->>'ok','false')='true' THEN
        UPDATE bar_local.expense_recurring_occurrences SET status='posted',version=version+1,
          expense_id=(posted->'result'->>'expense_id')::uuid,posting_operation_id=(p_envelope->>'operation_id')::uuid WHERE id=o.id;
      END IF;
      RETURN posted;
    EXCEPTION WHEN SQLSTATE 'BL001' OR data_exception OR integrity_constraint_violation THEN
      GET STACKED DIAGNOSTICS error_code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
      IF SQLSTATE<>'BL001' THEN error_code:='VALIDATION_FAILED'; END IF;
      SELECT * INTO cl FROM bar_local.claim_operation(c,p_envelope,p_payload_hash);
      IF cl.replayed THEN
        IF cl.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',cl.receipt,'result',cl.result); END IF;
        RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',cl.error);
      END IF;
      err:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,error_code,'The recurring expense draft could not be posted. Refresh and review it.');
      RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
    END;
  END IF;
  SELECT * INTO cl FROM bar_local.claim_operation(c,p_envelope,p_payload_hash);
  IF cl.replayed THEN
    IF cl.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',cl.receipt,'result',cl.result); END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',cl.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  BEGIN
    PERFORM bar_local.assert_owner_addon('bar_accounting_workforce');
    IF action='save' THEN
      tid:=NULLIF(p->>'template_id','')::uuid;
      expected:=COALESCE((p->>'expected_version')::integer,0);
      effective:=(p->>'effective_on')::date; first_date:=(p->>'first_due')::date; end_date:=NULLIF(p->>'end_on','')::date;
      IF effective IS NULL OR first_date IS NULL OR (tid IS NULL AND first_date<effective) OR (end_date IS NOT NULL AND end_date<first_date)
        OR (tid IS NOT NULL AND effective<bar_local.current_business_date())
        OR p->>'cadence' NOT IN ('weekly','monthly','yearly') OR p->>'amount_policy' NOT IN ('fixed','review')
        OR COALESCE(p->>'currency','') IS DISTINCT FROM (SELECT currency FROM bar_local.business WHERE id=c.business_id)
        OR length(btrim(COALESCE(p->>'category',''))) NOT BETWEEN 1 AND 80
        OR length(btrim(COALESCE(p->>'description',''))) NOT BETWEEN 1 AND 500
        OR length(btrim(COALESCE(p->>'source_reference',''))) NOT BETWEEN 1 AND 240
        OR jsonb_typeof(p->'receipt_required') IS DISTINCT FROM 'boolean'
        OR (p->>'amount_policy'='fixed' AND COALESCE(p->>'amount','') !~ '^(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$')
        OR (p->>'amount_policy'='review' AND NULLIF(p->>'amount','') IS NOT NULL) THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter valid recurrence dates, currency, source and amount policy.');
      END IF;
      IF p->>'amount_policy'='fixed' AND (p->>'amount')::numeric<=0 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','A fixed recurring amount must be positive.');
      END IF;
      IF NOT EXISTS(SELECT 1 FROM bar_local.accounting_accounts WHERE code=p->>'expense_account_code' AND active AND type='expense')
        OR NOT EXISTS(SELECT 1 FROM bar_local.accounting_accounts WHERE code=p->>'payment_account_code' AND active AND type IN ('asset','liability'))
        OR (NULLIF(p->>'supplier_id','') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM bar_local.suppliers
          WHERE id=(p->>'supplier_id')::uuid AND business_id=c.business_id AND active)) THEN
        PERFORM bar_local.raise_business('ACCOUNT_NOT_FOUND','Choose active compatible accounts and supplier before saving.');
      END IF;
      IF tid IS NULL THEN
        IF expected<>0 THEN PERFORM bar_local.raise_business('VERSION_CONFLICT','New templates have no prior version.'); END IF;
        INSERT INTO bar_local.expense_recurring_templates(business_id,outlet_id,owner_id,version,active)
          VALUES(c.business_id,c.outlet_id,c.staff_id,1,COALESCE((p->>'active')::boolean,true)) RETURNING * INTO t;
      ELSE
        SELECT * INTO t FROM bar_local.expense_recurring_templates WHERE id=tid AND business_id=c.business_id
          AND outlet_id=c.outlet_id AND owner_id=c.staff_id FOR UPDATE;
        IF NOT FOUND OR t.version<>expected THEN PERFORM bar_local.raise_business('VERSION_CONFLICT','Refresh this owned template before editing.'); END IF;
        IF EXISTS(SELECT 1 FROM bar_local.expense_recurring_versions WHERE template_id=t.id AND effective_on>effective) THEN
          PERFORM bar_local.raise_business('VERSION_CONFLICT','Choose an effective date on or after the last template version.');
        END IF;
        UPDATE bar_local.expense_recurring_templates SET version=version+1,active=COALESCE((p->>'active')::boolean,true),updated_at=now()
          WHERE id=t.id RETURNING * INTO t;
      END IF;
      INSERT INTO bar_local.expense_recurring_versions(template_id,version,effective_on,first_due,end_on,cadence,amount_policy,
        amount,currency,category,description,source_reference,supplier_id,expense_account_code,payment_account_code,receipt_required)
      VALUES(t.id,t.version,effective,first_date,end_date,p->>'cadence',p->>'amount_policy',NULLIF(p->>'amount','')::numeric,
        p->>'currency',btrim(p->>'category'),btrim(p->>'description'),btrim(p->>'source_reference'),NULLIF(p->>'supplier_id','')::uuid,
        p->>'expense_account_code',p->>'payment_account_code',(p->>'receipt_required')::boolean);
      result:=jsonb_build_object('template_id',t.id,'version',t.version,'active',t.active);
    ELSIF action='generate' THEN
      tid:=(p->>'template_id')::uuid;
      SELECT * INTO t FROM bar_local.expense_recurring_templates WHERE id=tid AND business_id=c.business_id
        AND outlet_id=c.outlet_id AND owner_id=c.staff_id FOR UPDATE;
      IF NOT FOUND OR NOT t.active OR t.version IS DISTINCT FROM (p->>'expected_version')::integer THEN
        PERFORM bar_local.raise_business('VERSION_CONFLICT','This template is unavailable or changed. Refresh before preparing drafts.');
      END IF;
      FOR v IN SELECT * FROM bar_local.expense_recurring_versions WHERE template_id=t.id ORDER BY version LOOP
        SELECT min(effective_on) INTO next_effective FROM bar_local.expense_recurring_versions
          WHERE template_id=t.id AND version>v.version;
        FOR i IN 0..999 LOOP
          due:=bar_local.recurring_expense_due(v.first_due,v.cadence,i);
          EXIT WHEN due>bar_local.current_business_date() OR (v.end_on IS NOT NULL AND due>v.end_on)
            OR (next_effective IS NOT NULL AND due>=next_effective);
          IF due<v.effective_on THEN CONTINUE; END IF;
          INSERT INTO bar_local.expense_recurring_occurrences(template_id,template_version,due_date,snapshot)
          VALUES(t.id,v.version,due,jsonb_build_object('currency',v.currency,'category',v.category,'description',v.description,
            'amount_policy',v.amount_policy,'amount',v.amount::text,'source_reference',v.source_reference,'supplier_id',v.supplier_id,
            'expense_account_code',v.expense_account_code,'payment_account_code',v.payment_account_code,'receipt_required',v.receipt_required))
          ON CONFLICT(template_id,due_date) DO NOTHING;
          IF FOUND THEN n:=n+1; END IF;
          IF i=999 THEN PERFORM bar_local.raise_business('RECURRENCE_LIMIT','This template exceeds the supported occurrence history. Set an end date and review it.'); END IF;
        END LOOP;
      END LOOP;
      result:=jsonb_build_object('template_id',t.id,'created_drafts',n,'version',t.version);
    ELSIF action='discard' THEN
      SELECT x.* INTO o FROM bar_local.expense_recurring_occurrences x JOIN bar_local.expense_recurring_templates y ON y.id=x.template_id
        WHERE x.id=(p->>'occurrence_id')::uuid AND y.business_id=c.business_id AND y.outlet_id=c.outlet_id AND y.owner_id=c.staff_id FOR UPDATE OF x;
      IF NOT FOUND OR o.status<>'draft' OR o.version IS DISTINCT FROM (p->>'expected_version')::integer OR length(btrim(COALESCE(p->>'reason',''))) NOT BETWEEN 8 AND 500 THEN
        PERFORM bar_local.raise_business('VERSION_CONFLICT','Choose the current draft and explain its discard.');
      END IF;
      UPDATE bar_local.expense_recurring_occurrences SET status='discarded',version=version+1,reason=btrim(p->>'reason') WHERE id=o.id;
      result:=jsonb_build_object('occurrence_id',o.id,'status','discarded','version',o.version+1);
    ELSE
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose a supported recurring expense action.');
    END IF;
    PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,'expense.recurring.'||action,
      (p_envelope->>'operation_id')::uuid,NULL,result);
    result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,seq.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type','expense.recurring.'||action,'payload',result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',result,'result',result);
  EXCEPTION WHEN SQLSTATE 'BL001' OR data_exception OR integrity_constraint_violation THEN
    GET STACKED DIAGNOSTICS error_code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
    IF SQLSTATE<>'BL001' THEN error_code:='VALIDATION_FAILED'; message:='The recurring expense details are invalid. Refresh and review them.'; END IF;
    err:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,error_code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_expense_recurring(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_expense_recurring(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_expense_recurring(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES('cmd_accounting_expense_recurring') ON CONFLICT DO NOTHING;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_recurring_expenses;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_recurring_expenses(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; rows jsonb; lim integer; cur uuid; watermark bigint; more boolean; next_cursor text;
BEGIN
  IF p_query<>'accounting.expense.recurring' THEN
    RETURN bar_local.query_dispatch_before_recurring_expenses(p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  c:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities,'accounting.manage');
  PERFORM bar_local.assert_owner_addon('bar_accounting_workforce');
  lim:=LEAST(200,GREATEST(1,COALESCE((p_filters->>'limit')::integer,100)));
  cur:=NULLIF(p_filters->>'cursor','')::uuid;
  IF p_filters->>'kind'='templates' THEN
    SELECT COALESCE(jsonb_agg(x.data ORDER BY x.id),'[]'::jsonb) INTO rows FROM (
      SELECT t.id,to_jsonb(t)||jsonb_build_object('definition',to_jsonb(v)||jsonb_build_object('amount',v.amount::text)) data
      FROM bar_local.expense_recurring_templates t JOIN bar_local.expense_recurring_versions v ON v.template_id=t.id AND v.version=t.version
      WHERE t.business_id=c.business_id AND t.outlet_id=c.outlet_id AND t.owner_id=c.staff_id AND (cur IS NULL OR t.id>cur)
      ORDER BY t.id LIMIT lim+1) x;
  ELSIF p_filters->>'kind'='occurrences' THEN
    SELECT COALESCE(jsonb_agg(x.data ORDER BY x.id),'[]'::jsonb) INTO rows FROM (
      SELECT o.id,to_jsonb(o) data FROM bar_local.expense_recurring_occurrences o JOIN bar_local.expense_recurring_templates t ON t.id=o.template_id
      WHERE t.business_id=c.business_id AND t.outlet_id=c.outlet_id AND t.owner_id=c.staff_id
        AND (NULLIF(p_filters->>'template_id','') IS NULL OR t.id=(p_filters->>'template_id')::uuid)
        AND (cur IS NULL OR o.id>cur) ORDER BY o.id LIMIT lim+1) x;
  ELSIF p_filters->>'kind'='suppliers' THEN
    SELECT COALESCE(jsonb_agg(x.data ORDER BY x.id),'[]'::jsonb) INTO rows FROM (
      SELECT s.id,jsonb_build_object('id',s.id,'name',s.name) data FROM bar_local.suppliers s
      WHERE s.business_id=c.business_id AND s.active AND (cur IS NULL OR s.id>cur) ORDER BY s.id LIMIT lim+1) x;
  ELSIF p_filters->>'kind'='classification' THEN
    -- Select the last confirmed source first. An inactive last account yields
    -- no suggestion, and amounts, references and approvals are never returned.
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id',a.code,'account_code',a.code,'name',a.name)),'[]'::jsonb) INTO rows
      FROM (SELECT e.expense_account_code FROM bar_local.expenses e WHERE e.business_id=c.business_id AND e.outlet_id=c.outlet_id
        AND e.status='posted' AND lower(btrim(e.category))=lower(btrim(COALESCE(p_filters->>'category','')))
        AND (NULLIF(p_filters->>'supplier_id','') IS NULL OR e.supplier_id=(p_filters->>'supplier_id')::uuid)
        ORDER BY e.expense_date DESC,e.created_at DESC,e.id DESC LIMIT 1) e
      JOIN bar_local.accounting_accounts a ON a.code=e.expense_account_code AND a.active AND a.type='expense';
  ELSE
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose templates, occurrences, suppliers or classification.');
  END IF;
  more:=jsonb_array_length(rows)>lim;
  IF more THEN
    next_cursor:=rows->(lim-1)->>'id';
    SELECT jsonb_agg(x.value ORDER BY x.ordinality) INTO rows FROM jsonb_array_elements(rows) WITH ORDINALITY x(value,ordinality) WHERE x.ordinality<=lim;
  END IF;
  SELECT commit_sequence INTO watermark FROM bar_local.authority_counter WHERE singleton;
  RETURN jsonb_build_object('data',rows,'complete',true,'unavailable','[]'::jsonb,'snapshot_watermark',watermark,
    'pagination',jsonb_build_object('has_more',more,'next_cursor',next_cursor),
    'scope',jsonb_build_object('business_id',c.business_id,'outlet_id',c.outlet_id,'actor_staff_id',c.staff_id));
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;

-- Check the add-on even when a new expense operation itself was refused.
-- The subtransaction rolls back any provisional write/refusal before the
-- entitlement refusal is recorded. Existing receipts retain their outcome.
CREATE OR REPLACE FUNCTION bar_local.cmd_expense_create(p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE result jsonb; code text;
BEGIN
  BEGIN
    result:=bar_local.cmd_expense_create_before_feature_gate(p_token_hash,p_device_id,p_envelope,p_payload_hash,p_approval_hash);
    IF COALESCE(result->>'replayed','false')<>'true' THEN
      PERFORM bar_local.assert_owner_addon('bar_accounting_workforce');
    END IF;
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL;
    IF code<>'ENTITLEMENT_DENIED' THEN RAISE; END IF;
    RETURN bar_local._assert_expenses_feature_refusal(p_token_hash,p_device_id,p_envelope,p_payload_hash,p_envelope->'payload');
  END;
  RETURN result;
END;
$$;
CREATE OR REPLACE FUNCTION bar_local.cmd_expense_void(p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE result jsonb; code text;
BEGIN
  BEGIN
    result:=bar_local.cmd_expense_void_before_feature_gate(p_token_hash,p_device_id,p_envelope,p_payload_hash,p_approval_hash);
    IF COALESCE(result->>'replayed','false')<>'true' THEN
      PERFORM bar_local.assert_owner_addon('bar_accounting_workforce');
    END IF;
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL;
    IF code<>'ENTITLEMENT_DENIED' THEN RAISE; END IF;
    RETURN bar_local._assert_expenses_feature_refusal(p_token_hash,p_device_id,p_envelope,p_payload_hash,p_envelope->'payload');
  END;
  RETURN result;
END;
$$;
