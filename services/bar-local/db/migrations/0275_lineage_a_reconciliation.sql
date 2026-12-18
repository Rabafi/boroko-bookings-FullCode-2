-- 0275: lineage-A reconciliation (F27/RS19, 2026-12-18).
--
-- The migrator admits one verified predecessor lineage whose applied
-- history lacks five package files (0002_core, 0027_return_conservation,
-- 0062_remaining_tip_void, 0071_support_report_history,
-- 0129_local_period_close_parity) because that lineage's chain created
-- the same objects through its own 0003/0004/0209/0245/0246 files.
-- Effective-schema evidence (2026-12-18 dump of the preserved
-- predecessor cluster vs fresh 0274 bootstrap): 486 of 497 common
-- functions byte-identical; the 11 differing are attribute-only
-- (SECURITY DEFINER/search_path, restated below), the converged
-- remaining-tip guard (0274-verified), whitespace-only, or
-- different-vintage query_dispatch_before_* snapshots (never called by
-- the live head except through each lineage's own delegation chain,
-- which this migration preserves). Missing objects with live behavior:
-- the 0129 closures world (tables, scoped fence, scoped assessment) and
-- the 0071 support_reports_list query. This migration materializes
-- exactly those, idempotently (no-ops on the fresh lineage), seeds
-- closures from already-closed periods, wraps the lineage-A dispatch
-- head for support.reports.list (fresh lineage keeps its own head), and
-- restates helper function attributes to the fresh hardened form.
-- query_dispatch_before_period_close_parity is deliberately not
-- fabricated: it is a snapshot artifact of the fresh lineage's 0129
-- cutover and nothing in the lineage-A chain references it.

-- Capture lineage before creating support_reports_list below.
DO $migration$
BEGIN
  PERFORM set_config('barlocal.lineage_a_support', CASE WHEN EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'bar_local' AND p.proname = 'support_reports_list'
  ) THEN 'false' ELSE 'true' END, false);
END;
$migration$;

-- Helper attribute parity (bodies already identical; fresh lineage defines
-- these SECURITY DEFINER with pinned search_path in 0002_core).
ALTER FUNCTION bar_local.assert_capability(text[], text) SECURITY DEFINER SET search_path = pg_catalog, bar_local;
ALTER FUNCTION bar_local.audit_row(uuid, uuid, uuid, uuid, text, uuid, jsonb, jsonb) SECURITY DEFINER SET search_path = pg_catalog, bar_local;
ALTER FUNCTION bar_local.canonical_jsonb_text(jsonb) SECURITY DEFINER SET search_path = pg_catalog, bar_local;
ALTER FUNCTION bar_local.current_business_date() STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local;
ALTER FUNCTION bar_local.raise_business(text, text) SECURITY DEFINER SET search_path = pg_catalog, bar_local;
ALTER FUNCTION bar_local.sha256_hex(text) SECURITY DEFINER SET search_path = pg_catalog, bar_local;
ALTER FUNCTION bar_local.finish_committed_before_decimal_transport(uuid, bigint, jsonb, jsonb, jsonb, date) SECURITY DEFINER SET search_path = pg_catalog, bar_local;

-- 0129 closures world (DDL verbatim, existence-guarded).
CREATE TABLE IF NOT EXISTS bar_local.accounting_period_closures (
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

CREATE TABLE IF NOT EXISTS bar_local.accounting_period_close_events (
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
CREATE INDEX IF NOT EXISTS accounting_period_close_events_scope
  ON bar_local.accounting_period_close_events (business_id, outlet_id, period, id);

-- Seed closures from periods already closed (0129 seed, corrected join).
-- Parity semantics are retained (0274): global rows are NOT reopened here.
INSERT INTO bar_local.accounting_period_closures
  (business_id, outlet_id, period, status, version, closed_by, closed_at, close_operation_id, updated_at)
SELECT o.business_id, o.id, p.period, 'closed', 1, p.closed_by, p.closed_at, p.operation_id, now()
  FROM bar_local.accounting_periods p
  JOIN bar_local.authority a ON a.singleton
  JOIN bar_local.outlets o ON o.business_id = a.business_id
 WHERE p.status = 'closed'
ON CONFLICT (business_id, outlet_id, period) DO NOTHING;

CREATE OR REPLACE FUNCTION bar_local.assert_journal_period_open_scoped()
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
DROP TRIGGER IF EXISTS journal_entries_period_close_fence ON bar_local.journal_entries;
CREATE TRIGGER journal_entries_period_close_fence
  BEFORE INSERT ON bar_local.journal_entries
  FOR EACH ROW EXECUTE FUNCTION bar_local.assert_journal_period_open_scoped();

CREATE OR REPLACE FUNCTION bar_local.accounting_period_close_assess(p_business_id uuid, p_outlet_id uuid, p_period text)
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

-- 0071 support history read (body verbatim from 0071).
CREATE OR REPLACE FUNCTION bar_local.support_reports_list(
  p_token_hash text,
  p_device_id uuid,
  p_authority_id uuid,
  p_authority_epoch bigint,
  p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_outlet uuid;
  v_limit integer;
  v_cursor text;
  v_cursor_created timestamptz;
  v_cursor_id uuid;
  v_data jsonb := '[]'::jsonb;
  v_has_more boolean := false;
  v_next text;
  v_watermark bigint;
BEGIN
  v_ctx := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'settings.manage');
  v_outlet := bar_local.query_outlet(v_ctx, v_filters);
  v_limit := LEAST(100, GREATEST(1, COALESCE(NULLIF(v_filters->>'limit', '')::integer, 25)));
  v_cursor := NULLIF(v_filters->>'cursor', '');
  IF v_cursor IS NOT NULL THEN
    IF v_cursor !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z\|[0-9a-f-]{36}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The support report cursor is invalid. Refresh the report list.');
    END IF;
    v_cursor_created := split_part(v_cursor, '|', 1)::timestamptz;
    v_cursor_id := split_part(v_cursor, '|', 2)::uuid;
  END IF;

  WITH page AS (
    SELECT r.id, r.category, r.severity, r.subject, r.message, r.diagnostics, r.metadata,
           r.redaction_applied, r.checksum, r.status, r.delivery_status,
           r.submitted_by, s.display_name AS submitted_by_name,
           to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
           to_char(r.acknowledged_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS acknowledged_at
      FROM bar_local.support_reports r
      JOIN bar_local.staff s ON s.id = r.submitted_by AND s.business_id = r.business_id
     WHERE r.business_id = v_ctx.business_id AND r.outlet_id = v_outlet
       AND (v_cursor IS NULL OR (r.created_at, r.id) < (v_cursor_created, v_cursor_id))
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT v_limit + 1
  )
  SELECT count(*) > v_limit INTO v_has_more FROM page;

  WITH page AS (
    SELECT r.id, r.category, r.severity, r.subject, r.message, r.diagnostics, r.metadata,
           r.redaction_applied, r.checksum, r.status, r.delivery_status,
           r.submitted_by, s.display_name AS submitted_by_name,
           to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
           to_char(r.acknowledged_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS acknowledged_at
      FROM bar_local.support_reports r
      JOIN bar_local.staff s ON s.id = r.submitted_by AND s.business_id = r.business_id
     WHERE r.business_id = v_ctx.business_id AND r.outlet_id = v_outlet
       AND (v_cursor IS NULL OR (r.created_at, r.id) < (v_cursor_created, v_cursor_id))
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT v_limit
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(page) ORDER BY page.created_at DESC, page.id DESC), '[]'::jsonb)
    INTO v_data FROM page;

  IF v_has_more AND jsonb_array_length(v_data) > 0 THEN
    v_next := (v_data->(jsonb_array_length(v_data) - 1)->>'created_at') || '|' ||
      (v_data->(jsonb_array_length(v_data) - 1)->>'id');
  END IF;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  RETURN jsonb_build_object(
    'data', v_data,
    'pagination', jsonb_build_object('next_cursor', v_next, 'has_more', v_has_more),
    'snapshot_watermark', v_watermark,
    'scope', jsonb_build_object('business_id', v_ctx.business_id, 'outlet_id', v_outlet,
      'device_id', v_ctx.device_id, 'actor_staff_id', v_ctx.staff_id, 'role', v_ctx.role),
    'as_of', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'complete', true, 'unavailable', '[]'::jsonb
  );
END;
$$;

REVOKE ALL ON FUNCTION bar_local.support_reports_list(text, uuid, uuid, bigint, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION bar_local.support_reports_list(text, uuid, uuid, bigint, jsonb) FROM bar_local_runtime;

-- Dispatch wrap, lineage-A only (fresh lineage already has this layer):
-- rename the lineage-A head, then install the 0071 head delegating to it.
DO $migration$
BEGIN
  IF current_setting('barlocal.lineage_a_support', true) = 'true' THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'bar_local' AND p.proname = 'query_dispatch_before_support_reports'
    ) THEN
      ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb)
        RENAME TO query_dispatch_before_support_reports;
    END IF;
    EXECUTE $dispatch$
      CREATE OR REPLACE FUNCTION bar_local.query_dispatch(
        p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint,
        p_query text, p_filters jsonb
      ) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
      SET search_path = pg_catalog, bar_local AS $$
      DECLARE
        v_result jsonb;
      BEGIN
        IF p_query = 'support.reports.list' THEN
          RETURN bar_local.support_reports_list(p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_filters);
        END IF;
        v_result := bar_local.query_dispatch_before_support_reports(
          p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters
        );
        IF p_query = 'accounting.trial_balance' THEN
          v_result := jsonb_set(v_result, '{data}', COALESCE((
            SELECT jsonb_agg(
              jsonb_set(jsonb_set(jsonb_set(row_value, '{debit}', to_jsonb((row_value->>'debit')::numeric::text)),
                '{credit}', to_jsonb((row_value->>'credit')::numeric::text)),
                '{balance}', to_jsonb((row_value->>'balance')::numeric::text))
              ORDER BY row_value->>'account_code'
            ) FROM jsonb_array_elements(COALESCE(v_result->'data', '[]'::jsonb)) AS elements(row_value)
          ), '[]'::jsonb));
        END IF;
        RETURN v_result;
      END;
      $$
    $dispatch$;
    EXECUTE 'REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_support_reports(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC, bar_local_runtime';
    EXECUTE 'REVOKE ALL ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) TO bar_local_runtime';
  END IF;
END;
$migration$;

DO $migration$
BEGIN
  IF to_regclass('bar_local.accounting_period_closures') IS NULL
     OR to_regclass('bar_local.accounting_period_close_events') IS NULL THEN
    RAISE EXCEPTION '0275: closures tables missing after reconciliation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'bar_local' AND p.proname = 'support_reports_list') THEN
    RAISE EXCEPTION '0275: support_reports_list missing after reconciliation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'bar_local' AND p.proname = 'query_dispatch_before_support_reports') THEN
    RAISE EXCEPTION '0275: query_dispatch_before_support_reports missing after reconciliation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
                  WHERE c.relname = 'journal_entries' AND t.tgname = 'journal_entries_period_close_fence' AND NOT t.tgisinternal) THEN
    RAISE EXCEPTION '0275: journal fence trigger missing after reconciliation';
  END IF;
  IF (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
       WHERE n.nspname = 'bar_local' AND t.typname = 'session_context') <> 1 THEN
    RAISE EXCEPTION '0275: session_context type cardinality unexpected';
  END IF;
END;
$migration$;
