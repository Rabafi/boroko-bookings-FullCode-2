-- 0274: period-close fence reconciliation + predecessor drift verification
-- (F27/RS19, 2026-12-18).
--
-- Semantics decision (0129 outlet-scoped redesign vs 0209 parity): the
-- shipped command contract is business-wide. All three
-- accounting.period_close.* commands dispatch to
-- bar_local.cmd_period_close_parity (0209), whose assessment deliberately
-- covers every outlet of the single-authority local database, and both
-- shipped clients drive that one-period flow. The 0129 outlet-scoped
-- closures table + journal trigger remain the posting fence, but parity
-- close/reopen never wrote closures rows, so a closed period did NOT
-- fence journal posting. This migration reconciles by contract, not by
-- switching clients: business-wide close/reopen on accounting_periods
-- now syncs every outlet's closures row in the same transaction (trigger
-- below), and periods closed before this migration are backfilled.
-- Outlet-scoped close functions from 0129 stay undispatched; the scoped
-- trigger remains the sole journal-entry fence.
--
-- Tip-void drift needs verification, not restatement: both supported
-- lineages converge on remaining-tip semantics (fresh edited 0062 uses
-- the s/sum(v2.tip) form; predecessor 0245 installs the v_original form
-- of the same guard, and 0246 both lineages install the identical
-- p_mark_void line guard). The DO block fails closed on any other shape.
--
-- Repair note (2026-12-18, pre-release): no installed database has
-- applied 0274 (disposable test clusters only). The closures sync below
-- is guarded by table existence so lineage-A predecessors (no 0129
-- closures table yet) pass through 0274 unharmed; 0275 creates the
-- closures world and seeds it on those databases.

DO $migration$
DECLARE
  v_def text;
BEGIN
  SELECT pg_get_functiondef('bar_local.cmd_sale_void(text,uuid,jsonb,text,text)'::regprocedure) INTO v_def;
  IF v_def IS NULL OR strpos(v_def, 'sum(v2.tip)') = 0 THEN
    RAISE EXCEPTION '0274: cmd_sale_void remaining-tip guard not recognised; refusing to reconcile unknown drift';
  END IF;

  SELECT pg_get_functiondef('bar_local.reverse_sale_before_shift_guard(bar_local.session_context,uuid,bigint,uuid,jsonb,text,text,boolean)'::regprocedure) INTO v_def;
  IF v_def IS NULL OR strpos(v_def, '(jsonb_array_length(p_lines) = 0 AND NOT p_mark_void)') = 0 THEN
    RAISE EXCEPTION '0274: reverse_sale_before_shift_guard empty-lines guard not recognised; refusing to reconcile unknown drift';
  END IF;

  SELECT pg_get_functiondef('bar_local.cmd_period_close_parity(text,uuid,jsonb,text,text)'::regprocedure) INTO v_def;
  IF v_def IS NULL OR strpos(v_def, 'accounting_periods') = 0 THEN
    RAISE EXCEPTION '0274: cmd_period_close_parity not recognised; refusing to reconcile unknown drift';
  END IF;

  IF (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
       WHERE n.nspname = 'bar_local' AND t.typname = 'session_context') <> 1 THEN
    RAISE EXCEPTION '0274: session_context type cardinality unexpected';
  END IF;
END;
$migration$;

CREATE OR REPLACE FUNCTION bar_local.sync_period_closures_from_global()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF to_regclass('bar_local.accounting_period_closures') IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.status = 'closed' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'closed') THEN
    INSERT INTO bar_local.accounting_period_closures
      (business_id, outlet_id, period, status, version, closed_by, closed_at, close_operation_id, updated_at)
    SELECT o.business_id, o.id, NEW.period, 'closed', 1, NEW.closed_by, NEW.closed_at, NEW.operation_id, now()
      FROM bar_local.authority a
      JOIN bar_local.outlets o ON o.business_id = a.business_id
     WHERE a.singleton
    ON CONFLICT (business_id, outlet_id, period) DO UPDATE
       SET status = 'closed',
           version = bar_local.accounting_period_closures.version + 1,
           closed_by = EXCLUDED.closed_by,
           closed_at = EXCLUDED.closed_at,
           close_operation_id = EXCLUDED.close_operation_id,
           updated_at = now();
  ELSIF NEW.status = 'open' AND TG_OP = 'UPDATE' AND OLD.status = 'closed' THEN
    UPDATE bar_local.accounting_period_closures c
       SET status = 'open', reopened_at = now(), updated_at = now()
      FROM bar_local.authority a
      JOIN bar_local.outlets o ON o.business_id = a.business_id
     WHERE a.singleton
       AND c.business_id = o.business_id
       AND c.outlet_id = o.id
       AND c.period = NEW.period
       AND c.status = 'closed';
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.sync_period_closures_from_global() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.sync_period_closures_from_global() FROM PUBLIC, bar_local_runtime;

DROP TRIGGER IF EXISTS accounting_periods_sync_closures ON bar_local.accounting_periods;
CREATE TRIGGER accounting_periods_sync_closures
  AFTER INSERT OR UPDATE OF status ON bar_local.accounting_periods
  FOR EACH ROW EXECUTE FUNCTION bar_local.sync_period_closures_from_global();

-- Backfill periods closed before this migration (parity close wrote no
-- closures rows): fence them now, idempotently. Skipped when the
-- closures table does not exist yet (lineage-A predecessors; 0275 seeds).
DO $migration$
BEGIN
  IF to_regclass('bar_local.accounting_period_closures') IS NOT NULL THEN
    INSERT INTO bar_local.accounting_period_closures
      (business_id, outlet_id, period, status, version, closed_by, closed_at, close_operation_id, updated_at)
    SELECT o.business_id, o.id, p.period, 'closed', 1, p.closed_by, p.closed_at, p.operation_id, now()
      FROM bar_local.accounting_periods p
      JOIN bar_local.authority a ON a.singleton
      JOIN bar_local.outlets o ON o.business_id = a.business_id
     WHERE p.status = 'closed'
    ON CONFLICT (business_id, outlet_id, period) DO UPDATE
       SET status = 'closed',
           closed_by = EXCLUDED.closed_by,
           closed_at = EXCLUDED.closed_at,
           close_operation_id = EXCLUDED.close_operation_id,
           updated_at = now()
     WHERE bar_local.accounting_period_closures.status <> 'closed';
  END IF;
END;
$migration$;
