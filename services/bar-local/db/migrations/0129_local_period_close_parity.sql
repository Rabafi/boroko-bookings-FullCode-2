-- Outlet-scoped local period close. Legacy global period rows are preserved as
-- history but are no longer the write fence; all journal inserts use the
-- operation's authenticated business/outlet scope below.

CREATE TABLE bar_local.accounting_period_closures (
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  period text NOT NULL CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  status text NOT NULL CHECK (status IN ('open','blocked','prepared','closed')),
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  checklist jsonb,
  checklist_hash text CHECK (checklist_hash IS NULL OR checklist_hash ~ '^[0-9a-f]{64}$'),
  prepared_by uuid REFERENCES bar_local.staff(id),
  prepare_operation_id uuid,
  closed_by uuid REFERENCES bar_local.staff(id),
  close_approved_by uuid REFERENCES bar_local.staff(id),
  closed_at timestamptz,
  close_operation_id uuid,
  reopened_by uuid REFERENCES bar_local.staff(id),
  reopen_approved_by uuid REFERENCES bar_local.staff(id),
  reopened_at timestamptz,
  reopen_reason text,
  reopen_operation_id uuid REFERENCES bar_local.operations(operation_id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, outlet_id, period),
  CHECK (status <> 'prepared' OR (checklist IS NOT NULL AND checklist_hash IS NOT NULL AND prepared_by IS NOT NULL))
);
ALTER TABLE bar_local.accounting_period_closures OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.accounting_period_closures FROM PUBLIC, bar_local_runtime;

CREATE TABLE bar_local.accounting_period_close_events (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  period text NOT NULL CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  action text NOT NULL CHECK (action IN ('prepared','blocked','closed','reopened')),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  actor_staff_id uuid NOT NULL REFERENCES bar_local.staff(id),
  approver_staff_id uuid REFERENCES bar_local.staff(id),
  reason text,
  evidence jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE bar_local.accounting_period_close_events OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.accounting_period_close_events FROM PUBLIC, bar_local_runtime;
CREATE INDEX accounting_period_close_events_scope
  ON bar_local.accounting_period_close_events (business_id, outlet_id, period, id);

-- Migrate the old month-global lock to each outlet so no existing closed
-- period becomes writable when the old non-scoped lock is retired.
INSERT INTO bar_local.accounting_period_closures
  (business_id, outlet_id, period, status, version, closed_by, closed_at, close_operation_id, updated_at)
SELECT o.business_id, o.id, p.period, 'closed', 1, p.closed_by, p.closed_at, p.operation_id, now()
  FROM bar_local.accounting_periods p
  JOIN bar_local.authority a ON a.singleton
  JOIN bar_local.outlets o ON o.business_id = a.business_id
 WHERE p.status = 'closed'
ON CONFLICT (business_id, outlet_id, period) DO NOTHING;

-- Keep the old table for older schema readers, but remove its global posting
-- semantics. New and old journal writers are fenced by the scoped trigger.
UPDATE bar_local.accounting_periods
   SET status = 'open', closed_at = NULL, closed_by = NULL, operation_id = NULL
 WHERE status = 'closed';

CREATE FUNCTION bar_local.assert_journal_period_open_scoped()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_outlet uuid;
  v_status text;
BEGIN
  IF NEW.entry_date IS NULL OR NEW.period <> to_char(NEW.entry_date, 'YYYY-MM') THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The journal period must match its posting date.');
  END IF;
  SELECT op.outlet_id INTO v_outlet
    FROM bar_local.operations op
   WHERE op.operation_id = NEW.operation_id AND op.business_id = NEW.business_id
   FOR KEY SHARE;
  IF NOT FOUND OR v_outlet IS NULL THEN
    PERFORM bar_local.raise_business('PERIOD_SCOPE_UNAVAILABLE', 'The posting operation has no verified outlet scope. The journal was not posted.');
  END IF;
  INSERT INTO bar_local.accounting_period_closures (business_id, outlet_id, period, status)
  VALUES (NEW.business_id, v_outlet, NEW.period, 'open')
  ON CONFLICT (business_id, outlet_id, period) DO NOTHING;
  SELECT c.status INTO v_status
    FROM bar_local.accounting_period_closures c
   WHERE c.business_id = NEW.business_id AND c.outlet_id = v_outlet AND c.period = NEW.period
   FOR SHARE;
  IF v_status = 'closed' THEN
    PERFORM bar_local.raise_business('PERIOD_LOCKED', 'The local accounting period ' || NEW.period || ' is closed for this outlet.');
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.assert_journal_period_open_scoped() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.assert_journal_period_open_scoped() FROM PUBLIC, bar_local_runtime;
CREATE TRIGGER journal_entries_period_close_fence
  BEFORE INSERT ON bar_local.journal_entries
  FOR EACH ROW EXECUTE FUNCTION bar_local.assert_journal_period_open_scoped();

CREATE FUNCTION bar_local.accounting_period_close_assess(p_business_id uuid, p_outlet_id uuid, p_period text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_start date;
  v_end date;
  v_checks jsonb := '[]'::jsonb;
  v_blockers jsonb := '[]'::jsonb;
  v_count bigint;
  v_ready boolean;
  v_hash text;
BEGIN
  IF p_period !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Choose one valid accounting month.');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM bar_local.outlets WHERE id = p_outlet_id AND business_id = p_business_id) THEN
    PERFORM bar_local.raise_business('TENANT_SCOPE_MISMATCH', 'The accounting outlet is outside this business.');
  END IF;
  v_start := (p_period || '-01')::date;
  v_end := (v_start + interval '1 month - 1 day')::date;

  v_count := CASE WHEN v_end >= bar_local.current_business_date() THEN 1 ELSE 0 END;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','period_complete','count',v_count,
    'message','The month must have ended before it can be closed.'));

  SELECT count(*) INTO v_count FROM (
    SELECT j.id
      FROM bar_local.journal_entries j
      JOIN bar_local.operations op ON op.operation_id = j.operation_id
        AND op.business_id = j.business_id AND op.outlet_id = p_outlet_id
      LEFT JOIN bar_local.journal_lines line ON line.entry_id = j.id
     WHERE j.business_id = p_business_id
       AND (j.period = p_period OR j.entry_date BETWEEN v_start AND v_end)
     GROUP BY j.id
    HAVING count(line.id) < 2 OR COALESCE(sum(line.debit),0) <> COALESCE(sum(line.credit),0)
       OR bool_or(to_char(j.entry_date,'YYYY-MM') <> j.period)
  ) invalid_journals;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','journal_integrity','count',v_count,
    'message','Every posted journal must have at least two lines and equal debits and credits.'));

  SELECT count(*) INTO v_count FROM bar_local.journal_entries j
   WHERE j.business_id = p_business_id
     AND (j.period = p_period OR j.entry_date BETWEEN v_start AND v_end)
     AND NOT EXISTS (SELECT 1 FROM bar_local.operations op
       JOIN bar_local.outlets outlet ON outlet.id = op.outlet_id AND outlet.business_id = op.business_id
       WHERE op.operation_id = j.operation_id AND op.business_id = j.business_id);
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','journal_scope','count',v_count,
    'message','Every journal must retain a local operation record that proves its outlet scope.'));

  SELECT count(*) INTO v_count FROM bar_local.manual_journal_drafts d
   WHERE d.business_id = p_business_id AND d.outlet_id = p_outlet_id AND d.status <> 'posted'
     AND COALESCE(d.payload->>'entry_date','') ~ '^\d{4}-\d{2}-\d{2}$'
     AND (d.payload->>'entry_date')::date BETWEEN v_start AND v_end;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','manual_journals','count',v_count,
    'message','Submitted or approved manual journals in this month must be posted or otherwise resolved.'));

  SELECT count(*) INTO v_count FROM bar_local.ap_invoices i
   WHERE i.business_id = p_business_id AND i.outlet_id = p_outlet_id AND i.status = 'draft'
     AND i.invoice_date BETWEEN v_start AND v_end;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','ap_invoices','count',v_count,
    'message','Draft supplier invoices dated in this month must be approved or resolved.'));

  SELECT count(*) INTO v_count FROM bar_local.ap_credit_notes n
   WHERE n.business_id = p_business_id AND n.outlet_id = p_outlet_id
     AND n.status <> 'approved' AND n.note_date BETWEEN v_start AND v_end;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','ap_credit_notes','count',v_count,
    'message','Draft or submitted supplier credit notes dated in this month must be independently approved or resolved.'));

  SELECT count(*) INTO v_count FROM bar_local.shifts s
   WHERE s.business_id = p_business_id AND s.outlet_id = p_outlet_id
     AND s.status = 'open' AND s.business_date BETWEEN v_start AND v_end;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','open_shifts','count',v_count,
    'message','Till shifts dated in this month must be closed before the accounting period closes.'));

  SELECT count(*) INTO v_count FROM bar_local.tabs t
   WHERE t.business_id = p_business_id AND t.outlet_id = p_outlet_id AND t.status = 'open'
     AND t.opened_at::date <= v_end;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','open_tabs','count',v_count,
    'message','Unsettled customer tabs opened on or before this month end must be settled, transferred or voided before close.'));

  SELECT count(*) INTO v_count FROM bar_local.cashups cu
   JOIN bar_local.shifts s ON s.id = cu.shift_id
   WHERE cu.business_id = p_business_id AND cu.outlet_id = p_outlet_id
     AND cu.status <> 'approved' AND s.business_date BETWEEN v_start AND v_end;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','cashups','count',v_count,
    'message','Submitted or rejected cash-ups dated in this month need an approved review.'));

  SELECT count(*) INTO v_count FROM bar_local.drawer_periods d
   WHERE d.business_id = p_business_id AND d.outlet_id = p_outlet_id
     AND d.status <> 'approved' AND d.business_date BETWEEN v_start AND v_end;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','shared_drawers','count',v_count,
    'message','Shared-drawer periods dated in this month need an approved review.'));

  SELECT count(*) INTO v_count FROM bar_local.payroll_runs r
   WHERE r.business_id = p_business_id AND r.outlet_id = p_outlet_id
     AND r.status <> 'finalised' AND r.period_start <= v_end AND r.period_end >= v_start;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','payroll_runs','count',v_count,
    'message','Payroll runs overlapping this month must be finalised or resolved.'));

  SELECT count(*) INTO v_count FROM bar_local.bank_reconciliation_packets p
   WHERE p.business_id = p_business_id AND p.outlet_id = p_outlet_id
     AND p.status = 'draft' AND p.reconciliation_date BETWEEN v_start AND v_end;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','bank_packets','count',v_count,
    'message','Draft bank-reconciliation packets dated in this month must be completed or resolved.'));

  SELECT count(*) INTO v_count FROM bar_local.bank_accounts a
   WHERE a.business_id = p_business_id AND a.outlet_id = p_outlet_id AND a.active
     AND a.created_at::date <= v_end
     AND NOT EXISTS (
       SELECT 1 FROM bar_local.bank_reconciliation_packets packet
       JOIN bar_local.bank_statement_imports imported ON imported.id = packet.statement_import_id
       WHERE packet.business_id = p_business_id AND packet.outlet_id = p_outlet_id
         AND packet.bank_account_id = a.id AND packet.status = 'completed'
         AND packet.reconciliation_date BETWEEN v_start AND v_end
         AND imported.period_start <= v_start AND imported.period_end >= v_end
     );
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','bank_statement_coverage','count',v_count,
    'message','Each active bank account needs a completed packet with statement evidence covering the full month.'));

  SELECT count(*) INTO v_count FROM bar_local.bank_exceptions e
   JOIN bar_local.bank_statement_lines line ON line.id = e.statement_line_id
   WHERE e.business_id = p_business_id AND e.outlet_id = p_outlet_id
     AND e.status = 'open' AND line.statement_date BETWEEN v_start AND v_end;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','bank_exceptions','count',v_count,
    'message','Open bank-statement exceptions dated in this month must be resolved.'));

  SELECT count(*) INTO v_count FROM bar_local.bank_statement_lines line
   WHERE line.business_id = p_business_id AND line.outlet_id = p_outlet_id
     AND line.statement_date BETWEEN v_start AND v_end
     AND NOT EXISTS (SELECT 1 FROM bar_local.bank_reconciliations r WHERE r.statement_line_id = line.id)
     AND NOT EXISTS (SELECT 1 FROM bar_local.bank_exceptions e
       WHERE e.statement_line_id = line.id AND e.status = 'resolved')
     AND COALESCE((SELECT sum(a.allocated_amount) FROM bar_local.bank_allocation_proposals a
       WHERE a.statement_line_id = line.id AND a.status = 'approved'),0) <> abs(line.amount);
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','bank_statement_lines','count',v_count,
    'message','Imported statement lines dated in this month must be reconciled or have a documented, resolved exception.'));

  SELECT count(*) INTO v_count FROM bar_local.bank_allocation_proposals a
   JOIN bar_local.bank_statement_lines line ON line.id = a.statement_line_id
   WHERE a.business_id = p_business_id AND a.outlet_id = p_outlet_id
     AND a.status = 'proposed' AND line.statement_date BETWEEN v_start AND v_end;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object('code','bank_allocations','count',v_count,
    'message','Bank-allocation proposals dated in this month need an independent decision.'));

  SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) INTO v_blockers
    FROM jsonb_array_elements(v_checks) x
   WHERE COALESCE((x->>'count')::bigint,0) > 0;
  v_ready := jsonb_array_length(v_blockers) = 0;
  v_hash := bar_local.sha256_hex(bar_local.canonical_jsonb_text(jsonb_build_object(
    'business_id',p_business_id,'outlet_id',p_outlet_id,'period',p_period,
    'checks',v_checks,'blockers',v_blockers,'ready',v_ready)));
  RETURN jsonb_build_object('period',p_period,'period_start',v_start,'period_end',v_end,
    'ready',v_ready,'checks',v_checks,'blockers',v_blockers,'checklist_hash',v_hash,
    'scope',jsonb_build_object('business_id',p_business_id,'outlet_id',p_outlet_id));
END;
$$;
ALTER FUNCTION bar_local.accounting_period_close_assess(uuid,uuid,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.accounting_period_close_assess(uuid,uuid,text) FROM PUBLIC, bar_local_runtime;

-- Remove the unsafe legacy command from runtime dispatch and the function
-- allowlist. Its old signature remains solely for database upgrade safety.
REVOKE ALL ON FUNCTION bar_local.cmd_period_close(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime;
DELETE FROM bar_local.runtime_function_allowlist WHERE function_name = 'cmd_period_close';

CREATE FUNCTION bar_local.cmd_period_close_parity(
  p_token_hash text, p_device_id uuid, p_envelope jsonb, p_payload_hash text, p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  claim record;
  seq record;
  p jsonb := p_envelope->'payload';
  action text := p_envelope->>'command';
  op uuid := (p_envelope->>'operation_id')::uuid;
  row_state bar_local.accounting_period_closures%ROWTYPE;
  assessment jsonb;
  reviewer uuid;
  before_state jsonb;
  after_state jsonb;
  result jsonb;
  code text;
  message text;
  err jsonb;
BEGIN
  c := bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'accounting.manage');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  IF action NOT IN ('accounting.period_close.prepare','accounting.period_close.close','accounting.period_close.reopen') THEN
    PERFORM bar_local.raise_business('COMMAND_NOT_REGISTERED','This period-close action is not registered.');
  END IF;
  SELECT * INTO claim FROM bar_local.claim_operation(c,p_envelope,p_payload_hash);
  IF claim.replayed THEN
    IF claim.operation_status = 'committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',claim.receipt,'result',claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',claim.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  BEGIN
    IF COALESCE(p->>'period','') !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose one valid accounting month.');
    END IF;
    INSERT INTO bar_local.accounting_period_closures (business_id,outlet_id,period,status)
    VALUES (c.business_id,c.outlet_id,p->>'period','open') ON CONFLICT DO NOTHING;
    SELECT * INTO row_state FROM bar_local.accounting_period_closures
     WHERE business_id=c.business_id AND outlet_id=c.outlet_id AND period=p->>'period' FOR UPDATE;
    before_state := to_jsonb(row_state);

    IF action = 'accounting.period_close.prepare' THEN
      IF row_state.status = 'closed' THEN
        PERFORM bar_local.raise_business('PERIOD_ALREADY_CLOSED','This outlet period is closed. Reopen it with a reason and independent approval before preparing it again.');
      END IF;
      assessment := bar_local.accounting_period_close_assess(c.business_id,c.outlet_id,p->>'period');
      UPDATE bar_local.accounting_period_closures
         SET status = CASE WHEN assessment->>'ready' = 'true' THEN 'prepared' ELSE 'blocked' END,
             version = version + 1, checklist = assessment, checklist_hash = assessment->>'checklist_hash',
             prepared_by = c.staff_id, prepare_operation_id = op, updated_at = now()
       WHERE business_id=c.business_id AND outlet_id=c.outlet_id AND period=p->>'period'
       RETURNING * INTO row_state;
      after_state := to_jsonb(row_state);
      result := jsonb_build_object('period',row_state.period,'status',row_state.status,'version',row_state.version,
        'checklist',assessment,'checklist_hash',assessment->>'checklist_hash');
      INSERT INTO bar_local.accounting_period_close_events
        (business_id,outlet_id,period,action,operation_id,actor_staff_id,evidence)
      VALUES (c.business_id,c.outlet_id,row_state.period,row_state.status,op,c.staff_id,result);
      PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,
        'accounting.period_close.'||row_state.status,op,before_state,after_state);
    ELSIF action = 'accounting.period_close.close' THEN
      IF row_state.status <> 'prepared' OR row_state.version <> (p->>'expected_version')::integer
         OR row_state.checklist_hash IS DISTINCT FROM p->>'checklist_hash' THEN
        PERFORM bar_local.raise_business('PERIOD_CLOSE_VERSION_CONFLICT','The prepared checklist changed. Refresh and prepare it again before requesting approval.');
      END IF;
      assessment := bar_local.accounting_period_close_assess(c.business_id,c.outlet_id,p->>'period');
      IF assessment->>'ready' <> 'true' THEN
        PERFORM bar_local.raise_business('PERIOD_CLOSE_BLOCKED','The local checklist now has blockers. Resolve them and prepare the period again.');
      END IF;
      IF assessment->>'checklist_hash' IS DISTINCT FROM row_state.checklist_hash
         OR assessment->>'checklist_hash' IS DISTINCT FROM p->>'checklist_hash' THEN
        PERFORM bar_local.raise_business('PERIOD_CLOSE_CHECKLIST_CHANGED','The local records changed after preparation. Refresh and request fresh independent approval.');
      END IF;
      SELECT approved_by INTO reviewer FROM bar_local.approvals WHERE id=(p->>'approval_id')::uuid;
      IF reviewer IS NULL OR reviewer = row_state.prepared_by THEN
        PERFORM bar_local.raise_business('INDEPENDENT_APPROVAL_REQUIRED','The person who prepared the checklist cannot approve this close. Obtain a different manager PIN approval.');
      END IF;
      PERFORM bar_local.consume_approval((p->>'approval_id')::uuid,p_approval_hash,'accounting.approve',
        c.business_id,c.outlet_id,c.staff_id);
      UPDATE bar_local.accounting_period_closures
         SET status='closed',version=version+1,closed_by=c.staff_id,close_approved_by=reviewer,
             closed_at=now(),close_operation_id=op,updated_at=now()
       WHERE business_id=c.business_id AND outlet_id=c.outlet_id AND period=p->>'period'
       RETURNING * INTO row_state;
      after_state := to_jsonb(row_state);
      result := jsonb_build_object('period',row_state.period,'status',row_state.status,'version',row_state.version,
        'closed_by',row_state.closed_by,'approved_by',reviewer,'closed_at',row_state.closed_at,
        'checklist_hash',row_state.checklist_hash,'operation_id',op);
      INSERT INTO bar_local.accounting_period_close_events
        (business_id,outlet_id,period,action,operation_id,actor_staff_id,approver_staff_id,evidence)
      VALUES (c.business_id,c.outlet_id,row_state.period,'closed',op,c.staff_id,reviewer,result);
      PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,
        'accounting.period_close.closed',op,before_state,after_state);
    ELSE
      IF row_state.status <> 'closed' OR row_state.version <> (p->>'expected_version')::integer THEN
        PERFORM bar_local.raise_business('PERIOD_CLOSE_VERSION_CONFLICT','The closed period changed. Refresh before requesting a reopen.');
      END IF;
      IF length(btrim(COALESCE(p->>'reason',''))) NOT BETWEEN 8 AND 500 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','A reason of at least eight characters is required to reopen a closed period.');
      END IF;
      SELECT approved_by INTO reviewer FROM bar_local.approvals WHERE id=(p->>'approval_id')::uuid;
      IF reviewer IS NULL THEN PERFORM bar_local.raise_business('APPROVAL_REQUIRED','An independent manager PIN approval is required to reopen this period.'); END IF;
      PERFORM bar_local.consume_approval((p->>'approval_id')::uuid,p_approval_hash,'accounting.approve',
        c.business_id,c.outlet_id,c.staff_id);
      UPDATE bar_local.accounting_period_closures
         SET status='open',version=version+1,reopened_by=c.staff_id,reopen_approved_by=reviewer,
             reopened_at=now(),reopen_reason=btrim(p->>'reason'),reopen_operation_id=op,updated_at=now()
       WHERE business_id=c.business_id AND outlet_id=c.outlet_id AND period=p->>'period'
       RETURNING * INTO row_state;
      after_state := to_jsonb(row_state);
      result := jsonb_build_object('period',row_state.period,'status',row_state.status,'version',row_state.version,
        'reopened_by',row_state.reopened_by,'approved_by',reviewer,'reason',row_state.reopen_reason,
        'reopened_at',row_state.reopened_at,'operation_id',op);
      INSERT INTO bar_local.accounting_period_close_events
        (business_id,outlet_id,period,action,operation_id,actor_staff_id,approver_staff_id,reason,evidence)
      VALUES (c.business_id,c.outlet_id,row_state.period,'reopened',op,c.staff_id,reviewer,row_state.reopen_reason,result);
      PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,
        'accounting.period_close.reopened',op,before_state,after_state);
    END IF;

    result := bar_local.finish_committed(op,seq.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type',action,'payload',result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',result,'result',result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
    err := bar_local.record_refusal(op,code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_period_close_parity(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_period_close_parity(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_period_close_parity(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
  VALUES ('cmd_period_close_parity') ON CONFLICT DO NOTHING;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_period_close_parity;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_period_close_parity(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  c bar_local.session_context;
  f jsonb:=COALESCE(p_filters,'{}'::jsonb);
  v_period text;
  v_assessment jsonb;
  v_row bar_local.accounting_period_closures%ROWTYPE;
  v_events jsonb;
  v_data jsonb;
  v_watermark bigint;
BEGIN
  IF p_query <> 'accounting.period_close.checklist' THEN
    RETURN bar_local.query_dispatch_before_period_close_parity(
      p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  c:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities,'accounting.manage');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  v_period:=COALESCE(f->>'period','');
  IF v_period !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose one valid accounting month.');
  END IF;
  v_assessment:=bar_local.accounting_period_close_assess(c.business_id,c.outlet_id,v_period);
  SELECT * INTO v_row FROM bar_local.accounting_period_closures
   WHERE business_id=c.business_id AND outlet_id=c.outlet_id AND period=v_period;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('action',e.action,'operation_id',e.operation_id,
      'actor_staff_id',e.actor_staff_id,'approver_staff_id',e.approver_staff_id,'reason',e.reason,
      'evidence',e.evidence,'created_at',e.created_at) ORDER BY e.id),'[]'::jsonb)
    INTO v_events FROM bar_local.accounting_period_close_events e
   WHERE e.business_id=c.business_id AND e.outlet_id=c.outlet_id AND e.period=v_period;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_data:=jsonb_build_object('period',v_period,'status',COALESCE(v_row.status,'open'),
    'version',COALESCE(v_row.version,0),'checklist',COALESCE(v_row.checklist,v_assessment),
    'checklist_hash',v_row.checklist_hash,'prepared_by',v_row.prepared_by,
    'closed_by',v_row.closed_by,'close_approved_by',v_row.close_approved_by,'closed_at',v_row.closed_at,
    'reopened_by',v_row.reopened_by,'reopen_approved_by',v_row.reopen_approved_by,
    'reopened_at',v_row.reopened_at,'reopen_reason',v_row.reopen_reason,
    'current_assessment',v_assessment,'events',v_events);
  RETURN jsonb_build_object('data',v_data,'complete',true,'unavailable','[]'::jsonb,
    'pagination',jsonb_build_object('has_more',false,'next_cursor',NULL),
    'snapshot_watermark',COALESCE(v_watermark,0),
    'scope',jsonb_build_object('business_id',c.business_id,'outlet_id',c.outlet_id,
      'actor_staff_id',c.staff_id,'role',c.role,'device_id',c.device_id),
    'as_of',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
  VALUES ('query_dispatch') ON CONFLICT DO NOTHING;

