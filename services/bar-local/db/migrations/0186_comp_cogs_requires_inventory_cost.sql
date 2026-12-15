-- A recipe snapshot can explain menu preparation cost, but without the
-- operation's exact stock movements it does not prove an Inventory asset was
-- consumed at its carrying value. Keep that estimate visible in the close
-- report; only movement-backed carrying cost may create a COGS/Inventory
-- journal or be represented there as posted.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
  v_target regprocedure;
BEGIN
  v_definition:=pg_get_functiondef(
    'bar_local.cmd_accounting_pos_comp_cost_post(text,uuid,jsonb,text,text)'::regprocedure);
  v_old:=$old$    ELSIF v_raw_movement_count=0 AND v_line.recipe_cost>0 THEN
      v_cost:=round(v_line.recipe_cost,2);
      v_cost_basis:='frozen_recipe_snapshot';
    ELSE
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE','The comp has no complete positive frozen stock-cost basis. No COGS journal was posted.');
    END IF;$old$;
  v_new:=$new$    ELSE
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'The comp has no linked stock-movement carrying cost. A recipe snapshot alone cannot prove an Inventory credit; no COGS journal was posted.');
    END IF;$new$;
  IF strpos(v_definition,v_old)=0 THEN
    RAISE EXCEPTION 'Comp stock-cost basis selection changed';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);
  EXECUTE v_definition;

  v_old:=$old$          AND v_cost IS NOT NULL AND v_cost>0 AND v_line_count=2
          AND v_expense_debits=1 AND v_inventory_credits=1
          AND v_debits=v_cost AND v_credits=v_cost,false);$old$;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
       WHERE n.nspname='bar_local' AND p.proname LIKE 'close_of_night_report%'
         AND strpos(pg_get_functiondef(p.oid), v_old) > 0) <> 1 THEN
    RAISE EXCEPTION 'Comp close-report journal verification changed; expected exactly one report function';
  END IF;
  SELECT p.oid::regprocedure INTO v_target
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='bar_local' AND p.proname LIKE 'close_of_night_report%'
     AND strpos(pg_get_functiondef(p.oid), v_old) > 0;
  v_definition:=pg_get_functiondef(v_target);
  v_new:=$new$          AND v_cost IS NOT NULL AND v_cost>0
          AND v_comp->>'stock_cost_basis'='frozen_stock_movements'
          AND v_line_count=2 AND v_expense_debits=1 AND v_inventory_credits=1
          AND v_debits=v_cost AND v_credits=v_cost,false);$new$;
  IF strpos(v_definition,v_old)=0 THEN
    RAISE EXCEPTION 'Comp close-report journal verification changed';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$          v_comp:=v_comp||jsonb_build_object('stock_cost_posting',jsonb_build_object(
            'status','unavailable','reason','A saved comp journal does not match the exact frozen cost, source, date and typed accounts. Have an accounting manager reconcile it.',
            'journal_entries','[]'::jsonb));$old$;
  v_new:=$new$          v_comp:=v_comp||jsonb_build_object('stock_cost_posting',jsonb_build_object(
            'status','unavailable','reason',CASE
              WHEN v_comp->>'stock_cost_basis'='frozen_recipe_snapshot'
                THEN 'A recipe-only cost does not prove inventory carrying value. Reconcile this saved journal against the original stock movements before relying on it.'
              ELSE 'A saved comp journal does not match the exact movement-backed carrying cost, source, date and typed accounts. Have an accounting manager reconcile it.'
            END,
            'journal_entries','[]'::jsonb));$new$;
  IF strpos(v_definition,v_old)=0 THEN
    RAISE EXCEPTION 'Comp close-report mismatch evidence changed';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old:=$old$        v_comp:=v_comp||jsonb_build_object('stock_cost_posting',jsonb_build_object(
          'status','not_posted','reason','No COGS journal is linked to this comp. Configure both comp-cost mappings in the original General Ledger and post this sale there.',
          'journal_entries','[]'::jsonb));$old$;
  v_new:=$new$        v_comp:=v_comp||jsonb_build_object('stock_cost_posting',jsonb_build_object(
          'status',CASE WHEN v_comp->>'stock_cost_basis'='frozen_stock_movements' THEN 'not_posted' ELSE 'unavailable' END,
          'reason',CASE
            WHEN v_comp->>'stock_cost_basis'='frozen_stock_movements'
              THEN 'No COGS journal is linked to this comp. Configure both comp-cost mappings in the original General Ledger and post this sale.'
            WHEN v_comp->>'stock_cost_basis'='frozen_recipe_snapshot'
              THEN 'A recipe-only snapshot is an estimate, not verified inventory carrying value. A stock movement with frozen carrying-cost evidence is required before COGS can be posted against Inventory.'
            ELSE 'Complete stock-movement cost evidence is unavailable. Reconcile the original comp movements before posting COGS against Inventory.'
          END,
          'journal_entries','[]'::jsonb));$new$;
  IF strpos(v_definition,v_old)=0 THEN
    RAISE EXCEPTION 'Comp close-report unposted evidence changed';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);
  EXECUTE v_definition;
END;
$migration$;
