-- 0276: read-only ledger reconciliation (NEXT-10 item 4, 2026-12-21).
--
-- services/bar-local/src/operations/backup.ts verifies a RESTORED copy;
-- nothing continuously reconciles the LIVE ledger. This migration adds a
-- read-only service query that, over committed operations up to an
-- explicit sequence bound (or the current authority counter), detects:
--   unbalanced_journals      entries whose lines do not balance
--   duplicate_postings       >1 journal entry per operation
--   missing_postings         committed financial operations (sale.return,
--                            sale.void, sale.correct_after_close,
--                            stock.waste, expense.create/void,
--                            accounting.manual.post equivalents) with no
--                            journal entry linked by operation_id
--   orphan_entries           journal entries whose operation is missing
--                            or belongs to another business
--   stock_balance_drift      stock_balances vs summed stock_movements
--                            (per product, within the bound)
--   sale_tender_mismatch     committed sales whose tender sum disagrees
--                            with the sale total (excluding returned rows
--                            whose children carry the refunds)
-- detailed rows are capped per check (first N by deterministic order);
-- counts are exact over the bound. The run NEVER writes balancing
-- entries and never presents a partial scan as balanced: `complete` is
-- false whenever any check row is truncated or the bound is below the
-- current counter without an explicit full flag.
-- Dispatch follows the established rename-wrap pattern (0275 lineage-A
-- compatible: wraps the current head, whatever vintage it is).

CREATE OR REPLACE FUNCTION bar_local.service_ledger_reconciliation(
  p_business_id uuid,
  p_outlet_id uuid,
  p_through_sequence bigint,
  p_detail_limit integer
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_counter bigint;
  v_bound bigint;
  v_limit integer := LEAST(COALESCE(p_detail_limit, 25), 100);
  v_checks jsonb := '[]'::jsonb;
  v_rows jsonb;
  v_count bigint;
  v_truncated boolean;
  v_complete boolean := true;
BEGIN
  SELECT commit_sequence INTO v_counter FROM bar_local.authority_counter WHERE singleton;
  v_bound := LEAST(COALESCE(p_through_sequence, v_counter), v_counter);
  IF v_bound < 0 THEN v_bound := 0; END IF;
  IF p_through_sequence IS NOT NULL AND p_through_sequence < v_counter THEN
    v_complete := false;
  END IF;

  -- 1. Unbalanced journals
  SELECT count(*), count(*) FILTER (WHERE rn <= v_limit) > 0 INTO v_count, v_truncated FROM (
    SELECT j.id, row_number() OVER (ORDER BY j.id) AS rn
      FROM bar_local.journal_entries j
      JOIN bar_local.operations op ON op.operation_id = j.operation_id
     WHERE j.business_id = p_business_id
       AND (p_outlet_id IS NULL OR op.outlet_id = p_outlet_id)
       AND op.commit_sequence <= v_bound
       AND COALESCE((SELECT sum(l.debit) FROM bar_local.journal_lines l WHERE l.entry_id = j.id), 0)
           <> COALESCE((SELECT sum(l.credit) FROM bar_local.journal_lines l WHERE l.entry_id = j.id), 0)
  ) s;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('entry_id', id) ORDER BY id), '[]'::jsonb) INTO v_rows FROM (
    SELECT j.id FROM bar_local.journal_entries j
      JOIN bar_local.operations op ON op.operation_id = j.operation_id
     WHERE j.business_id = p_business_id
       AND (p_outlet_id IS NULL OR op.outlet_id = p_outlet_id)
       AND op.commit_sequence <= v_bound
       AND COALESCE((SELECT sum(l.debit) FROM bar_local.journal_lines l WHERE l.entry_id = j.id), 0)
           <> COALESCE((SELECT sum(l.credit) FROM bar_local.journal_lines l WHERE l.entry_id = j.id), 0)
     ORDER BY j.id LIMIT v_limit
  ) s;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code', 'unbalanced_journals', 'count', v_count, 'detail_truncated', v_count > v_limit, 'rows', v_rows));
  IF v_count > 0 THEN v_complete := false; END IF;

  -- 2. Duplicate postings per operation
  SELECT count(*) INTO v_count FROM (
    SELECT j.operation_id FROM bar_local.journal_entries j
      JOIN bar_local.operations op ON op.operation_id = j.operation_id
     WHERE j.business_id = p_business_id
       AND (p_outlet_id IS NULL OR op.outlet_id = p_outlet_id)
       AND op.commit_sequence <= v_bound
     GROUP BY j.operation_id HAVING count(*) > 1
  ) d;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('operation_id', operation_id, 'entry_count', entry_count) ORDER BY operation_id), '[]'::jsonb) INTO v_rows FROM (
    SELECT j.operation_id, count(*)::int AS entry_count FROM bar_local.journal_entries j
      JOIN bar_local.operations op ON op.operation_id = j.operation_id
     WHERE j.business_id = p_business_id
       AND (p_outlet_id IS NULL OR op.outlet_id = p_outlet_id)
       AND op.commit_sequence <= v_bound
     GROUP BY j.operation_id HAVING count(*) > 1
     ORDER BY j.operation_id LIMIT v_limit
  ) d;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code', 'duplicate_postings', 'count', v_count, 'detail_truncated', v_count > v_limit, 'rows', v_rows));
  IF v_count > 0 THEN v_complete := false; END IF;

  -- 3. Committed financial operations with no journal posting
  SELECT count(*) INTO v_count FROM bar_local.operations op
   WHERE op.business_id = p_business_id
     AND (p_outlet_id IS NULL OR op.outlet_id = p_outlet_id)
     AND op.status = 'committed'
     AND op.commit_sequence <= v_bound
     AND op.command IN ('sale.return', 'sale.void', 'sale.correct_after_close', 'stock.waste',
                        'expense.create', 'expense.void', 'accounting.manual.post',
                        'accounting.journal.post', 'accounting.journal.reverse')
     AND NOT EXISTS (SELECT 1 FROM bar_local.journal_entries j WHERE j.operation_id = op.operation_id);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('operation_id', operation_id, 'command', command, 'commit_sequence', commit_sequence) ORDER BY commit_sequence, operation_id), '[]'::jsonb) INTO v_rows FROM (
    SELECT op.operation_id, op.command, op.commit_sequence FROM bar_local.operations op
     WHERE op.business_id = p_business_id
       AND (p_outlet_id IS NULL OR op.outlet_id = p_outlet_id)
       AND op.status = 'committed'
       AND op.commit_sequence <= v_bound
       AND op.command IN ('sale.return', 'sale.void', 'sale.correct_after_close', 'stock.waste',
                          'expense.create', 'expense.void', 'accounting.manual.post',
                          'accounting.journal.post', 'accounting.journal.reverse')
       AND NOT EXISTS (SELECT 1 FROM bar_local.journal_entries j WHERE j.operation_id = op.operation_id)
     ORDER BY op.commit_sequence, op.operation_id LIMIT v_limit
  ) m;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code', 'missing_postings', 'count', v_count, 'detail_truncated', v_count > v_limit, 'rows', v_rows));
  IF v_count > 0 THEN v_complete := false; END IF;

  -- 4. Orphan journal entries (operation missing or foreign business)
  SELECT count(*) INTO v_count FROM bar_local.journal_entries j
   WHERE j.business_id = p_business_id
     AND NOT EXISTS (SELECT 1 FROM bar_local.operations op
                      WHERE op.operation_id = j.operation_id AND op.business_id = p_business_id
                        AND op.commit_sequence <= v_bound);
  -- An orphan has no trustworthy outlet association. Scoped reviewers receive
  -- a review marker without another operation's identifiers.
  SELECT COALESCE(jsonb_agg(CASE WHEN p_outlet_id IS NULL
    THEN jsonb_build_object('entry_id', id, 'operation_id', operation_id)
    ELSE jsonb_build_object('unattributed', true) END ORDER BY id), '[]'::jsonb) INTO v_rows FROM (
    SELECT j.id, j.operation_id FROM bar_local.journal_entries j
     WHERE j.business_id = p_business_id
       AND NOT EXISTS (SELECT 1 FROM bar_local.operations op
                        WHERE op.operation_id = j.operation_id AND op.business_id = p_business_id
                          AND op.commit_sequence <= v_bound)
     ORDER BY j.id LIMIT v_limit
  ) o;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code', 'orphan_entries', 'count', v_count, 'detail_truncated', v_count > v_limit, 'rows', v_rows));
  IF v_count > 0 THEN v_complete := false; END IF;

  -- 5. Stock balance drift (balance row vs summed movements in bound;
  -- operations without a commit_sequence cannot be bounded, so only
  -- movement rows linked to bounded committed operations count).
  SELECT count(*) INTO v_count FROM (
    SELECT b.product_id
      FROM bar_local.stock_balances b
      JOIN bar_local.outlets o ON o.id = b.outlet_id AND o.business_id = p_business_id
     WHERE (p_outlet_id IS NULL OR b.outlet_id = p_outlet_id)
       AND b.quantity <> COALESCE((SELECT sum(m.delta) FROM bar_local.stock_movements m
                                   JOIN bar_local.operations op ON op.operation_id = m.operation_id
                                  WHERE m.product_id = b.product_id AND m.outlet_id = b.outlet_id
                                    AND op.commit_sequence <= v_bound), 0)
  ) d;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', product_id, 'outlet_id', outlet_id, 'balance_quantity', balance_quantity, 'movement_sum', movement_sum) ORDER BY product_id, outlet_id), '[]'::jsonb) INTO v_rows FROM (
    SELECT b.product_id, b.outlet_id, b.quantity::text AS balance_quantity,
           COALESCE((SELECT sum(m.delta) FROM bar_local.stock_movements m
                      JOIN bar_local.operations op ON op.operation_id = m.operation_id
                     WHERE m.product_id = b.product_id AND m.outlet_id = b.outlet_id
                       AND op.commit_sequence <= v_bound), 0)::text AS movement_sum
      FROM bar_local.stock_balances b
      JOIN bar_local.outlets o ON o.id = b.outlet_id AND o.business_id = p_business_id
     WHERE (p_outlet_id IS NULL OR b.outlet_id = p_outlet_id)
       AND b.quantity <> COALESCE((SELECT sum(m.delta) FROM bar_local.stock_movements m
                                   JOIN bar_local.operations op ON op.operation_id = m.operation_id
                                  WHERE m.product_id = b.product_id AND m.outlet_id = b.outlet_id
                                    AND op.commit_sequence <= v_bound), 0)
     ORDER BY b.product_id, b.outlet_id LIMIT v_limit
  ) d;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code', 'stock_balance_drift', 'count', v_count, 'detail_truncated', v_count > v_limit, 'rows', v_rows));
  IF v_count > 0 THEN v_complete := false; END IF;

  -- 6. Sale tender sums vs totals (committed cash/card sales; returned
  -- originals keep their tenders and children carry refunds, so only
  -- non-returned, non-voided sales are compared).
  SELECT count(*) INTO v_count FROM (
    SELECT s.id FROM bar_local.sales s
      JOIN bar_local.operations op ON op.operation_id = s.operation_id
     WHERE s.business_id = p_business_id
       AND (p_outlet_id IS NULL OR s.outlet_id = p_outlet_id)
       AND op.status = 'committed' AND op.commit_sequence <= v_bound
       AND s.status NOT IN ('returned', 'voided') AND s.original_sale_id IS NULL
       AND COALESCE((SELECT sum(t.amount) FROM bar_local.sale_tenders t WHERE t.sale_id = s.id), 0) <> s.total
  ) d;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('sale_id', id) ORDER BY id), '[]'::jsonb) INTO v_rows FROM (
    SELECT s.id FROM bar_local.sales s
      JOIN bar_local.operations op ON op.operation_id = s.operation_id
     WHERE s.business_id = p_business_id
       AND (p_outlet_id IS NULL OR s.outlet_id = p_outlet_id)
       AND op.status = 'committed' AND op.commit_sequence <= v_bound
       AND s.status NOT IN ('returned', 'voided') AND s.original_sale_id IS NULL
       AND COALESCE((SELECT sum(t.amount) FROM bar_local.sale_tenders t WHERE t.sale_id = s.id), 0) <> s.total
     ORDER BY s.id LIMIT v_limit
  ) d;
  v_checks := v_checks || jsonb_build_array(jsonb_build_object(
    'code', 'sale_tender_mismatch', 'count', v_count, 'detail_truncated', v_count > v_limit, 'rows', v_rows));
  IF v_count > 0 THEN v_complete := false; END IF;

  RETURN jsonb_build_object(
    'business_id', p_business_id,
    'outlet_id', p_outlet_id,
    'through_sequence', v_bound,
    'current_sequence', v_counter,
    'complete', v_complete,
    'checks', v_checks,
    'checked_at', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
END;
$$;
ALTER FUNCTION bar_local.service_ledger_reconciliation(uuid, uuid, bigint, integer) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_ledger_reconciliation(uuid, uuid, bigint, integer) FROM PUBLIC, bar_local_runtime;

-- Query entry point (session-scoped; the service dispatcher invokes this
-- with the authenticated context so outlet scope cannot be widened).
CREATE OR REPLACE FUNCTION bar_local.query_ledger_reconciliation(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_outlet uuid;
  v_through bigint;
  v_result jsonb;
BEGIN
  c := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities, 'pos.reports');
  v_outlet := bar_local.query_outlet(c, v_filters);
  v_through := NULLIF(v_filters->>'through_sequence', '')::bigint;
  IF v_through IS NOT NULL AND v_through < 0 THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The reconciliation bound must be a non-negative commit sequence.');
  END IF;
  v_result := bar_local.service_ledger_reconciliation(c.business_id, v_outlet, v_through,
    LEAST(100, GREATEST(1, COALESCE(NULLIF(v_filters->>'limit', '')::integer, 25))));
  RETURN jsonb_build_object(
    'data', v_result,
    'scope', jsonb_build_object('business_id', c.business_id, 'outlet_id', v_outlet,
      'device_id', c.device_id, 'actor_staff_id', c.staff_id, 'role', c.role),
    'snapshot_watermark', v_result->'through_sequence',
    'as_of', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'pagination', jsonb_build_object('has_more', false, 'next_cursor', NULL),
    'complete', (v_result->>'through_sequence')::bigint = (v_result->>'current_sequence')::bigint
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_result->'checks') x WHERE (x->>'detail_truncated')::boolean),
    'unavailable', '[]'::jsonb
  );
END;
$$;
ALTER FUNCTION bar_local.query_ledger_reconciliation(text, uuid, uuid, bigint, jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_ledger_reconciliation(text, uuid, uuid, bigint, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_ledger_reconciliation(text, uuid, uuid, bigint, jsonb) TO bar_local_runtime;

-- Runtime allowlist (0273 pattern keeps this set exact).
INSERT INTO bar_local.runtime_function_allowlist (function_name) VALUES ('query_ledger_reconciliation')
ON CONFLICT (function_name) DO NOTHING;

ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb)
  RENAME TO query_dispatch_before_ledger_reconciliation;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_ledger_reconciliation(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint,
  p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF p_query = 'reports.ledger_reconciliation' THEN
    RETURN bar_local.query_ledger_reconciliation(
      p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_filters);
  END IF;
  RETURN bar_local.query_dispatch_before_ledger_reconciliation(
    p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) TO bar_local_runtime;
