-- Inclusive local pricing is now carried through a versioned exact quote,
-- atomic sale/tab settlement, immutable line snapshots, returns, receipts,
-- ledger posting, and the original Reports/Till views. Remove only the older
-- blanket fences; all quote, snapshot, tax-mode and open-tab guards remain.
DO $$
BEGIN
  IF to_regprocedure('bar_local.calculate_sale_quote(bar_local.session_context,uuid,jsonb,uuid,numeric)') IS NULL
     OR to_regprocedure('bar_local.calculate_tab_settlement_quote(bar_local.session_context,uuid,integer,numeric)') IS NULL
     OR to_regprocedure('bar_local.cmd_sale_commit(text,uuid,jsonb,text,text)') IS NULL
     OR to_regprocedure('bar_local.cmd_tab_settle(text,uuid,jsonb,text,text)') IS NULL
     OR to_regprocedure('bar_local.build_receipt(uuid)') IS NULL
     OR to_regprocedure('bar_local.assign_sale_tax_snapshot()') IS NULL
     OR to_regprocedure('bar_local.assign_sale_line_tax_snapshot()') IS NULL
     OR to_regprocedure('bar_local.assign_tab_line_tax_snapshot()') IS NULL
     OR to_regprocedure('bar_local.accumulate_sale_tax_snapshot()') IS NULL
     OR to_regprocedure('bar_local.protect_tax_snapshot_update()') IS NULL THEN
    RAISE EXCEPTION 'Cannot enable inclusive tax: the complete quote, settlement, receipt and immutable snapshot contracts must be installed first';
  END IF;

  -- Function existence alone does not prove that the immutable snapshots are
  -- attached to the live tables. Keep the original refusal fences if any
  -- assignment, accumulation, immutability or open-tab mode guard trigger is
  -- absent or disabled.
  IF (
    SELECT count(*) FROM pg_catalog.pg_trigger t
      JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='bar_local' AND t.tgisinternal=false AND t.tgenabled IN ('O','A')
       AND (n.nspname,c.relname,t.tgname) IN (
         ('bar_local','sales','sales_assign_tax_snapshot'),
         ('bar_local','sale_lines','sale_lines_assign_tax_snapshot'),
         ('bar_local','tab_lines','tab_lines_assign_tax_snapshot'),
         ('bar_local','sale_lines','sale_lines_accumulate_tax_snapshot'),
         ('bar_local','sales','sales_tax_snapshot_immutable'),
         ('bar_local','sale_lines','sale_lines_tax_snapshot_immutable'),
         ('bar_local','tab_lines','tab_lines_tax_snapshot_immutable'),
         ('bar_local','settings','settings_prevent_open_tab_tax_mode_change')
       )
  ) <> 8 THEN
    RAISE EXCEPTION 'Cannot enable inclusive tax: all active sale/tab snapshot, immutability, accumulation and open-tab mode guards must be installed first';
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS tab_lines_require_supported_tax_mode ON bar_local.tab_lines;
DROP TRIGGER IF EXISTS sales_require_supported_tax_mode ON bar_local.sales;
DROP TRIGGER IF EXISTS settings_reject_unsupported_tax_inclusive_enable ON bar_local.settings;

DROP FUNCTION IF EXISTS bar_local.require_supported_tax_mode_for_new_priced_write();
DROP FUNCTION IF EXISTS bar_local.reject_unsupported_tax_inclusive_enable();

