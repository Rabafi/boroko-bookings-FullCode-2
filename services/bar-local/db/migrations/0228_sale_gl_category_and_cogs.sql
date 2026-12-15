-- F12 (2026-12-13 audit): normal-sale GL omitted stock cost and the explicit
-- writer keyed all revenue to the first line's SKU as a fake "category".
--
-- Valuation timing decision (recorded here per the audit): PERPETUAL at sale
-- time, movement-backed only. COGS is posted from the sale operation's frozen
-- depletion movements (sale.depletion / sale.recipe.depletion unit_cost
-- stamped at depletion). If any depletion movement for the operation lacks a
-- unit_cost, or the COGS/Inventory accounts cannot be resolved to correctly
-- typed active accounts, the COGS pair is omitted entirely — never estimated
-- from current product prices (the 0186 discipline). Returns reverse the
-- original sale's COGS in proportion to the returned allocation gross.
-- Revenue is posted per frozen line category (category_snapshot captured by
-- the tax-snapshot trigger at line insert; inventory writes in
-- price_and_deplete_items now stamp the depletion movement with the
-- product's unit cost at that moment). When category lines cannot tie to
-- the authoritative sale subtotal, the previous single revenue line is kept
-- so the journal always balances.
ALTER TABLE bar_local.sale_lines ADD COLUMN IF NOT EXISTS category_snapshot text;
UPDATE bar_local.sale_lines sl
   SET category_snapshot = p.category
  FROM bar_local.products p
 WHERE p.id = sl.product_id AND sl.category_snapshot IS NULL;

CREATE OR REPLACE FUNCTION bar_local.sale_source_cogs_amount(p_sale_id uuid, p_operation_id uuid)
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_sale bar_local.sales%ROWTYPE;
  v_original_op uuid;
  v_original_cogs numeric(14,2);
  v_returned_gross numeric(14,2);
  v_original_gross numeric(14,2);
BEGIN
  SELECT * INTO v_sale FROM bar_local.sales WHERE id = p_sale_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_sale.original_sale_id IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM bar_local.stock_movements m
       WHERE m.operation_id = p_operation_id AND m.business_id = v_sale.business_id
         AND m.outlet_id = v_sale.outlet_id
         AND m.reason IN ('sale.depletion', 'sale.recipe.depletion') AND m.unit_cost IS NULL
    ) THEN
      RETURN NULL; -- incomplete evidence: omit COGS, never estimate
    END IF;
    SELECT COALESCE(round(sum(abs(m.delta) * m.unit_cost), 2), 0) INTO v_original_cogs
      FROM bar_local.stock_movements m
     WHERE m.operation_id = p_operation_id AND m.business_id = v_sale.business_id
       AND m.outlet_id = v_sale.outlet_id
       AND m.reason IN ('sale.depletion', 'sale.recipe.depletion');
    RETURN v_original_cogs;
  END IF;
  SELECT operation_id INTO v_original_op FROM bar_local.sales WHERE id = v_sale.original_sale_id;
  IF v_original_op IS NULL THEN
    RETURN NULL;
  END IF;
  IF EXISTS (
    SELECT 1 FROM bar_local.stock_movements m
     WHERE m.operation_id = v_original_op AND m.business_id = v_sale.business_id
       AND m.outlet_id = v_sale.outlet_id
       AND m.reason IN ('sale.depletion', 'sale.recipe.depletion') AND m.unit_cost IS NULL
  ) THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(round(sum(abs(m.delta) * m.unit_cost), 2), 0) INTO v_original_cogs
    FROM bar_local.stock_movements m
   WHERE m.operation_id = v_original_op AND m.business_id = v_sale.business_id
     AND m.outlet_id = v_sale.outlet_id
     AND m.reason IN ('sale.depletion', 'sale.recipe.depletion');
  IF v_original_cogs = 0 THEN
    RETURN 0;
  END IF;
  SELECT COALESCE(sum(a.gross_amount), 0) INTO v_returned_gross
    FROM bar_local.sale_return_line_allocations a WHERE a.return_sale_id = p_sale_id;
  SELECT COALESCE(sum(sl.line_subtotal), 0) INTO v_original_gross
    FROM bar_local.sale_lines sl WHERE sl.sale_id = v_sale.original_sale_id;
  IF v_original_gross <= 0 OR v_returned_gross <= 0 THEN
    RETURN NULL;
  END IF;
  RETURN -round(v_original_cogs * (v_returned_gross / v_original_gross), 2);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.sale_source_cogs_amount(uuid, uuid) FROM PUBLIC;

DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
  v_count integer;
BEGIN
  ----------------------------------------------------------------------
  -- 1. Freeze category on every new sale line (and inherit it on returns).
  ----------------------------------------------------------------------
  v_definition := pg_get_functiondef('bar_local.assign_sale_line_tax_snapshot()'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  v_old := $old$  SELECT * INTO v_sale FROM bar_local.sales WHERE id=NEW.sale_id FOR SHARE;$old$;
  v_new := $new$  SELECT * INTO v_sale FROM bar_local.sales WHERE id=NEW.sale_id FOR SHARE;
  NEW.category_snapshot := (SELECT category FROM bar_local.products WHERE id = NEW.product_id);$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F12: tax snapshot sale anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  v_old := $old$    NEW.tax_included:=v_original.tax_included;$old$;
  v_new := $new$    NEW.category_snapshot:=v_original.category_snapshot;
    NEW.tax_included:=v_original.tax_included;$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F12: tax snapshot original anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.assign_sale_line_tax_snapshot() FROM PUBLIC, bar_local_runtime';

  ----------------------------------------------------------------------
  -- 2. Stamp direct tracked depletions with the product unit cost at
  --    depletion time so their COGS is movement-backed evidence.
  ----------------------------------------------------------------------
  v_definition := pg_get_functiondef(
    'bar_local.price_and_deplete_items(uuid,uuid,jsonb,uuid,date,boolean)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  v_old := $old$        INSERT INTO bar_local.stock_movements
          (business_id, outlet_id, product_id, delta, reason, operation_id, business_date)
        VALUES (p_business_id, p_outlet_id, v_product.id, -v_qty, 'sale.depletion', p_operation_id, p_business_date);$old$;
  v_new := $new$        INSERT INTO bar_local.stock_movements
          (business_id, outlet_id, product_id, delta, reason, operation_id, business_date, unit_cost)
        VALUES (p_business_id, p_outlet_id, v_product.id, -v_qty, 'sale.depletion', p_operation_id, p_business_date, CASE WHEN v_product.unit_cost > 0 THEN v_product.unit_cost ELSE NULL END);$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F12: direct depletion insert anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.price_and_deplete_items(uuid,uuid,jsonb,uuid,date,boolean) FROM PUBLIC, bar_local_runtime';

  ----------------------------------------------------------------------
  -- 3. Automatic writer: category revenue + COGS pair.
  ----------------------------------------------------------------------
  v_definition := pg_get_functiondef(
    'bar_local.post_sale_source_journal(bar_local.session_context,uuid,text,uuid)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');

  v_old := $old$  v_tender_total numeric(14,2) := 0;$old$;
  v_new := $new$  v_tender_total numeric(14,2) := 0;
  v_rev record;
  v_category_total numeric(14,2);
  v_cogs_amount numeric(14,2);
  v_cogs_account text;
  v_inventory_account text;$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F12: source writer declare anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $old$  IF v_sale.subtotal <> 0 THEN
    v_account := bar_local.source_posting_account('revenue');
    v_amount := v_sale.subtotal;
    v_debit := greatest(-v_amount, 0)::numeric(14,2);
    v_credit := greatest(v_amount, 0)::numeric(14,2);
    INSERT INTO bar_local.journal_lines (entry_id, account_code, debit, credit, description)
    VALUES (v_entry_id, v_account, v_debit, v_credit, 'Sales revenue');
    v_debits := v_debits + v_debit;
    v_credits := v_credits + v_credit;
  END IF;$old$;
  v_new := $new$  SELECT COALESCE(sum(line_subtotal - COALESCE(line_discount, 0)), 0) INTO v_category_total
    FROM bar_local.sale_lines WHERE sale_id = p_sale_id;
  IF round(v_category_total, 2) = round(v_sale.subtotal, 2) THEN
    FOR v_rev IN
      SELECT COALESCE(category_snapshot, '') AS category,
             sum(line_subtotal - COALESCE(line_discount, 0)) AS amount
        FROM bar_local.sale_lines WHERE sale_id = p_sale_id
       GROUP BY COALESCE(category_snapshot, '')
    LOOP
      IF v_rev.amount <> 0 THEN
        v_account := bar_local.pos_mapping_account(v_sale.business_id, v_sale.outlet_id, 'category', v_rev.category, 'revenue');
        v_debit := greatest(-v_rev.amount, 0)::numeric(14,2);
        v_credit := greatest(v_rev.amount, 0)::numeric(14,2);
        INSERT INTO bar_local.journal_lines (entry_id, account_code, debit, credit, description)
        VALUES (v_entry_id, v_account, v_debit, v_credit,
          'Sales revenue: ' || COALESCE(NULLIF(v_rev.category, ''), 'Uncategorised'));
        v_debits := v_debits + v_debit;
        v_credits := v_credits + v_credit;
      END IF;
    END LOOP;
  ELSIF v_sale.subtotal <> 0 THEN
    v_account := bar_local.source_posting_account('revenue');
    v_amount := v_sale.subtotal;
    v_debit := greatest(-v_amount, 0)::numeric(14,2);
    v_credit := greatest(v_amount, 0)::numeric(14,2);
    INSERT INTO bar_local.journal_lines (entry_id, account_code, debit, credit, description)
    VALUES (v_entry_id, v_account, v_debit, v_credit, 'Sales revenue');
    v_debits := v_debits + v_debit;
    v_credits := v_credits + v_credit;
  END IF;$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F12: source writer revenue block changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $old$  IF round(v_debits, 2) <> round(v_credits, 2) THEN$old$;
  v_new := $new$  -- COGS pair (perpetual, movement-backed; omitted when the
  -- evidence or a correctly typed account is unavailable — see header).
  v_cogs_amount := bar_local.sale_source_cogs_amount(p_sale_id, p_operation_id);
  IF v_cogs_amount IS NOT NULL AND v_cogs_amount <> 0 THEN
    SELECT m.account_code INTO v_cogs_account
      FROM bar_local.pos_gl_mappings m
      JOIN bar_local.accounting_accounts a ON a.code = m.account_code
     WHERE m.business_id = v_sale.business_id AND m.outlet_id = v_sale.outlet_id
       AND m.mapping_type = 'comp_cost' AND lower(m.source_key) = 'cogs' AND m.active AND a.active AND a.type = 'expense'
     ORDER BY m.version DESC LIMIT 1;
    IF v_cogs_account IS NULL AND EXISTS (SELECT 1 FROM bar_local.accounting_accounts WHERE code = '5000' AND active AND type = 'expense') THEN
      v_cogs_account := '5000';
    END IF;
    SELECT m.account_code INTO v_inventory_account
      FROM bar_local.pos_gl_mappings m
      JOIN bar_local.accounting_accounts a ON a.code = m.account_code
     WHERE m.business_id = v_sale.business_id AND m.outlet_id = v_sale.outlet_id
       AND m.mapping_type = 'comp_cost' AND lower(m.source_key) = 'inventory' AND m.active AND a.active AND a.type = 'asset'
     ORDER BY m.version DESC LIMIT 1;
    IF v_inventory_account IS NULL AND EXISTS (SELECT 1 FROM bar_local.accounting_accounts WHERE code = '1200' AND active AND type = 'asset') THEN
      v_inventory_account := '1200';
    END IF;
    IF v_cogs_account IS NOT NULL AND v_inventory_account IS NOT NULL THEN
      INSERT INTO bar_local.journal_lines (entry_id, account_code, debit, credit, description)
      VALUES (v_entry_id, v_cogs_account, greatest(v_cogs_amount, 0)::numeric(14,2), greatest(-v_cogs_amount, 0)::numeric(14,2), 'Cost of goods sold');
      INSERT INTO bar_local.journal_lines (entry_id, account_code, debit, credit, description)
      VALUES (v_entry_id, v_inventory_account, greatest(-v_cogs_amount, 0)::numeric(14,2), greatest(v_cogs_amount, 0)::numeric(14,2), 'Inventory relieved');
      v_debits := v_debits + greatest(v_cogs_amount, 0)::numeric(14,2) + greatest(-v_cogs_amount, 0)::numeric(14,2);
      v_credits := v_credits + greatest(v_cogs_amount, 0)::numeric(14,2) + greatest(-v_cogs_amount, 0)::numeric(14,2);
    END IF;
  END IF;

  IF round(v_debits, 2) <> round(v_credits, 2) THEN$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F12: source writer balance anchor changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.post_sale_source_journal(bar_local.session_context,uuid,text,uuid) FROM PUBLIC, bar_local_runtime';

  ----------------------------------------------------------------------
  -- 4. Explicit writer: same per-category revenue (was first-SKU fiction).
  ----------------------------------------------------------------------
  v_definition := pg_get_functiondef(
    'bar_local.cmd_accounting_pos_order_post_before_comp_cost(text,uuid,jsonb,text,text)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  v_old := $old$    IF v_net > 0 THEN
      v_account := bar_local.pos_mapping_account(v_ctx.business_id, v_ctx.outlet_id,
        'category', COALESCE((SELECT sku_snapshot FROM bar_local.sale_lines WHERE sale_id = v_sale_id ORDER BY line_number LIMIT 1), ''), 'revenue');
      INSERT INTO bar_local.journal_lines(entry_id, account_code, debit, credit, description)
        VALUES(v_entry, v_account, 0, v_net, 'POS net sales');
      v_credits := v_credits + v_net;
    END IF;$old$;
  v_new := $new$    IF v_net > 0 THEN
      FOR v_line IN
        SELECT COALESCE(category_snapshot, '') AS category,
               sum(line_subtotal - COALESCE(line_discount, 0)) AS amount
          FROM bar_local.sale_lines WHERE sale_id = v_sale_id
         GROUP BY COALESCE(category_snapshot, '')
      LOOP
        IF v_line.amount > 0 THEN
          v_account := bar_local.pos_mapping_account(v_ctx.business_id, v_ctx.outlet_id, 'category', v_line.category, 'revenue');
          INSERT INTO bar_local.journal_lines(entry_id, account_code, debit, credit, description)
            VALUES(v_entry, v_account, 0, v_line.amount, 'POS net sales: ' || COALESCE(NULLIF(v_line.category, ''), 'Uncategorised'));
          v_credits := v_credits + v_line.amount;
        END IF;
      END LOOP;
    END IF;$new$;
  v_count := (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'F12: explicit writer revenue block changed (count %)', v_count;
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.cmd_accounting_pos_order_post_before_comp_cost(text,uuid,jsonb,text,text) FROM PUBLIC, bar_local_runtime';
END;
$migration$;
