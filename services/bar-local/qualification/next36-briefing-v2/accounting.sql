-- UNINSTALLED. Apply after 0296 to an isolated, synthetic database only.
-- These private readers are called while the publication owns the authority
-- counter lock. A null result means coverage is unavailable.
CREATE FUNCTION bar_local.briefing_expense_journal_valid(
  p_journal uuid,p_business uuid,p_outlet uuid,p_expense uuid,p_type text,
  p_date date,p_operation uuid,p_expense_account text,p_payment_account text,p_amount numeric
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
  SELECT coalesce((
    SELECT count(*)=2 AND count(*) FILTER (WHERE
      l.account_code=p_expense_account AND a.type='expense' AND
      CASE WHEN p_type='expense' THEN l.debit=p_amount AND l.credit=0
        ELSE l.credit=p_amount AND l.debit=0 END)=1
      AND count(*) FILTER (WHERE l.account_code=p_payment_account AND a.type IN ('asset','liability') AND
      CASE WHEN p_type='expense' THEN l.credit=p_amount AND l.debit=0
        ELSE l.debit=p_amount AND l.credit=0 END)=1
    FROM bar_local.journal_entries j JOIN bar_local.journal_lines l ON l.entry_id=j.id
    JOIN bar_local.accounting_accounts a ON a.code=l.account_code
    JOIN bar_local.operations op ON op.operation_id=j.operation_id AND op.business_id=p_business
      AND op.outlet_id=p_outlet AND op.status='committed'
    WHERE j.id=p_journal AND j.business_id=p_business AND j.source_id=p_expense
      AND j.source_type=p_type AND j.entry_date=p_date AND j.operation_id=p_operation
      AND op.command=CASE WHEN p_type='expense' THEN 'expense.create' ELSE 'expense.void' END
  ),false)
$$;

CREATE FUNCTION bar_local.briefing_posted_expenses(p_business uuid,p_outlet uuid,p_day date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE d record; n bigint; total numeric:=0; documents bigint:=0;
BEGIN
  -- Unknown source documents cannot be attributed to an outlet safely.
  IF EXISTS (SELECT 1 FROM bar_local.journal_entries j LEFT JOIN bar_local.expenses e ON e.id=j.source_id
    WHERE j.business_id=p_business AND j.entry_date=p_day AND j.source_type IN ('expense','expense.void')
      AND (e.id IS NULL OR e.business_id IS DISTINCT FROM p_business
        OR (e.outlet_id=p_outlet AND (CASE WHEN j.source_type='expense' THEN e.journal_entry_id
          ELSE e.reversal_journal_entry_id END) IS DISTINCT FROM j.id))) THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM bar_local.expenses e WHERE e.business_id=p_business AND e.outlet_id=p_outlet
    AND e.status='voided' AND e.reversal_journal_entry_id IS NULL) THEN RETURN NULL; END IF;
  SELECT count(*) INTO n FROM bar_local.expenses e
    LEFT JOIN bar_local.journal_entries r ON r.id=e.reversal_journal_entry_id
   WHERE e.business_id=p_business AND e.outlet_id=p_outlet AND (e.expense_date=p_day OR r.entry_date=p_day);
  IF n>6400 THEN RETURN NULL; END IF;
  FOR d IN SELECT e.*,r.entry_date AS reversal_date,r.operation_id AS reversal_operation
    FROM bar_local.expenses e LEFT JOIN bar_local.journal_entries r ON r.id=e.reversal_journal_entry_id
    WHERE e.business_id=p_business AND e.outlet_id=p_outlet AND (e.expense_date=p_day OR r.entry_date=p_day)
  LOOP
    IF d.status NOT IN ('posted','voided') OR d.amount<=0 OR d.journal_entry_id IS NULL
      OR NOT bar_local.briefing_expense_journal_valid(d.journal_entry_id,p_business,p_outlet,d.id,'expense',
        d.expense_date,d.operation_id,d.expense_account_code,d.payment_account_code,d.amount)
      OR (d.status='posted' AND d.reversal_journal_entry_id IS NOT NULL)
      OR (d.status='voided' AND (d.reversal_date IS NULL OR d.reversal_operation IS NULL
        OR NOT bar_local.briefing_expense_journal_valid(d.reversal_journal_entry_id,p_business,p_outlet,d.id,
          'expense.void',d.reversal_date,d.reversal_operation,d.expense_account_code,d.payment_account_code,d.amount)))
    THEN RETURN NULL; END IF;
    IF d.expense_date=p_day THEN total:=total+d.amount; END IF;
    IF d.status='voided' AND d.reversal_date=p_day THEN total:=total-d.amount; END IF;
    documents:=documents+1;
  END LOOP;
  IF abs(total)*100>9007199254740991 THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('expense_total_cents',round(total*100),'posted_document_count',documents);
END;
$$;

CREATE FUNCTION bar_local.briefing_posted_profit(
  p_business uuid,p_outlet uuid,p_day date,p_revenue numeric,p_sales bigint,p_corrections bigint
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE j record; line record; n bigint; balance numeric; rev numeric; cost numeric; inv numeric;
  revenue_lines integer; cost_lines integer; inventory_lines integer; valid boolean; sign integer;
  sales_n bigint:=0; corrections_n bigint:=0; total_rev numeric:=0; total_cost numeric:=0;
  evidence jsonb; item jsonb; products jsonb:='{}'::jsonb; result_products jsonb:='[]'::jsonb;
  product_ok boolean:=true; product_count integer:=0; pid text; pname text;
  item_rev numeric; item_cost numeric; prior jsonb; sum_rev numeric; sum_cost numeric;
BEGIN
  IF p_revenue IS NULL OR p_sales IS NULL OR p_corrections IS NULL OR p_sales<0 OR p_corrections<0 THEN RETURN NULL; END IF;
  -- Unknown sale sources and explicit POS postings lack verified cost coverage.
  IF EXISTS (SELECT 1 FROM bar_local.journal_entries e LEFT JOIN bar_local.sales s ON s.id=e.source_id
    WHERE e.business_id=p_business AND e.entry_date=p_day AND e.source_type IN ('sale','sale.return','sale.void','pos.sale')
      AND (s.id IS NULL OR s.business_id IS DISTINCT FROM p_business)) THEN RETURN NULL; END IF;
  SELECT count(*) INTO n FROM bar_local.journal_entries e JOIN bar_local.sales s ON s.id=e.source_id
    WHERE e.business_id=p_business AND s.business_id=p_business AND s.outlet_id=p_outlet AND e.entry_date=p_day
      AND e.source_type IN ('sale','sale.return','sale.void','pos.sale');
  IF n>6400 THEN RETURN NULL; END IF;
  FOR j IN SELECT e.*,s.subtotal,s.original_sale_id,s.operation_id AS sale_operation,s.business_date,
      op.status AS operation_status
    FROM bar_local.journal_entries e JOIN bar_local.sales s ON s.id=e.source_id
    LEFT JOIN bar_local.operations op ON op.operation_id=e.operation_id AND op.business_id=p_business AND op.outlet_id=p_outlet
    WHERE e.business_id=p_business AND s.business_id=p_business AND s.outlet_id=p_outlet AND e.entry_date=p_day
      AND e.source_type IN ('sale','sale.return','sale.void','pos.sale') ORDER BY e.id
  LOOP
    IF j.source_type='pos.sale' OR j.operation_status IS DISTINCT FROM 'committed'
      OR j.operation_id IS DISTINCT FROM j.sale_operation OR j.entry_date IS DISTINCT FROM j.business_date
      OR (j.source_type='sale' AND j.original_sale_id IS NOT NULL)
      OR (j.source_type IN ('sale.return','sale.void') AND j.original_sale_id IS NULL)
      OR NOT EXISTS (SELECT 1 FROM bar_local.source_gl_postings g WHERE g.business_id=p_business
        AND g.outlet_id=p_outlet AND g.source_type=j.source_type AND g.source_id=j.source_id
        AND g.operation_id=j.operation_id AND g.journal_entry_id=j.id AND g.business_date=p_day) THEN RETURN NULL; END IF;
    SELECT sum(l.debit-l.credit),sum(l.credit-l.debit) FILTER (WHERE l.description='Sales revenue' OR l.description LIKE 'Sales revenue: %'),
      sum(l.debit-l.credit) FILTER (WHERE l.description='Cost of goods sold'),
      sum(l.credit-l.debit) FILTER (WHERE l.description='Inventory relieved'),
      count(*) FILTER (WHERE l.description='Sales revenue' OR l.description LIKE 'Sales revenue: %'),
      count(*) FILTER (WHERE l.description='Cost of goods sold'),count(*) FILTER (WHERE l.description='Inventory relieved'),
      bool_and(CASE WHEN l.description='Sales revenue' OR l.description LIKE 'Sales revenue: %' THEN a.type='revenue'
        WHEN l.description='Cost of goods sold' THEN a.type='expense'
        WHEN l.description='Inventory relieved' THEN a.type='asset' ELSE true END)
    INTO balance,rev,cost,inv,revenue_lines,cost_lines,inventory_lines,valid
    FROM bar_local.journal_lines l JOIN bar_local.accounting_accounts a ON a.code=l.account_code WHERE l.entry_id=j.id;
    sign:=CASE WHEN j.source_type='sale' THEN 1 ELSE -1 END;
    IF valid IS DISTINCT FROM true OR balance IS DISTINCT FROM 0 OR revenue_lines=0 OR cost_lines<>1 OR inventory_lines<>1
      OR cost IS NULL OR inv IS DISTINCT FROM cost OR rev IS DISTINCT FROM j.subtotal OR rev*sign<=0 OR cost*sign<=0
      THEN RETURN NULL; END IF;
    -- A balanced pair may still disagree with the frozen source movements.
    -- Suppress coverage until the posted amount is reconciled.
    IF bar_local.sale_source_cogs_amount(j.source_id,j.operation_id) IS DISTINCT FROM cost THEN RETURN NULL; END IF;
    total_rev:=total_rev+rev; total_cost:=total_cost+cost;
    IF sign=1 THEN sales_n:=sales_n+1; ELSE corrections_n:=corrections_n+1; END IF;
    IF product_ok THEN
      IF sign=1 THEN evidence:=bar_local.posted_direct_product_profit_evidence(p_business,p_outlet,j.id);
      ELSE evidence:=bar_local.posted_direct_return_product_profit_evidence(p_business,p_outlet,j.id); END IF;
      IF evidence IS NULL OR jsonb_typeof(evidence->'rows') IS DISTINCT FROM 'array' THEN product_ok:=false;
      ELSE
        sum_rev:=0; sum_cost:=0;
        FOR item IN SELECT value FROM jsonb_array_elements(evidence->'rows') LOOP
          pid:=item->>'product_id'; pname:=item->>'name'; item_rev:=(item->>'revenue')::numeric*100;
          item_cost:=(item->>'cost')::numeric*100;
          IF pid IS NULL OR pid !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
            OR pname IS NULL OR octet_length(pname)>160 OR pname ~ '[[:cntrl:]]'
            OR length(btrim(pname,concat(chr(9),chr(10),chr(11),chr(12),chr(13),chr(32),chr(160),chr(5760),
              chr(8192),chr(8193),chr(8194),chr(8195),chr(8196),chr(8197),chr(8198),chr(8199),chr(8200),
              chr(8201),chr(8202),chr(8232),chr(8233),chr(8239),chr(8287),chr(12288),chr(65279))))=0
            OR item_rev IS NULL OR item_cost IS NULL OR trunc(item_rev)<>item_rev OR trunc(item_cost)<>item_cost
            OR item_rev*sign<0 OR item_cost*sign<0 THEN product_ok:=false; EXIT; END IF;
          -- Product IDs originate in the verified database evidence.
          PERFORM pid::uuid;
          prior:=products->pid;
          IF prior IS NULL THEN product_count:=product_count+1; END IF;
          IF product_count>10000 THEN product_ok:=false; EXIT; END IF;
          products:=jsonb_set(products,ARRAY[pid],jsonb_build_object('name',coalesce(prior->>'name',pname),
            'revenue',coalesce((prior->>'revenue')::numeric,0)+item_rev,
            'cost',coalesce((prior->>'cost')::numeric,0)+item_cost),true);
          sum_rev:=sum_rev+item_rev; sum_cost:=sum_cost+item_cost;
        END LOOP;
        IF sum_rev IS DISTINCT FROM rev*100 OR sum_cost IS DISTINCT FROM cost*100 THEN product_ok:=false; END IF;
      END IF;
    END IF;
  END LOOP;
  IF sales_n<>p_sales OR corrections_n<>p_corrections OR total_rev IS DISTINCT FROM p_revenue
    OR greatest(abs(total_rev),abs(total_cost),abs(total_rev-total_cost))*100>9007199254740991 THEN RETURN NULL; END IF;
  IF product_ok THEN
    SELECT coalesce(sum((value->>'revenue')::numeric),0),coalesce(sum((value->>'cost')::numeric),0)
      INTO sum_rev,sum_cost FROM jsonb_each(products);
    IF sum_rev<>total_rev*100 OR sum_cost<>total_cost*100 THEN product_ok:=false; END IF;
  END IF;
  IF product_ok THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('product_id',key,'name',value->>'name',
      'revenue_cents',(value->>'revenue')::numeric,'cost_of_goods_sold_cents',(value->>'cost')::numeric,
      'gross_profit_cents',(value->>'revenue')::numeric-(value->>'cost')::numeric) ORDER BY key),'[]'::jsonb)
      INTO result_products FROM jsonb_each(products);
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(result_products) x WHERE greatest(
      abs((x->>'revenue_cents')::numeric),abs((x->>'cost_of_goods_sold_cents')::numeric),
      abs((x->>'gross_profit_cents')::numeric))>9007199254740991) THEN product_ok:=false; result_products:='[]'; END IF;
  END IF;
  RETURN jsonb_build_object('product_profit',product_ok,'profit',jsonb_build_object('revenue_cents',round(total_rev*100),
    'cost_of_goods_sold_cents',round(total_cost*100),'gross_profit_cents',round((total_rev-total_cost)*100),
    'products',result_products));
END;
$$;

ALTER FUNCTION bar_local.briefing_expense_journal_valid(uuid,uuid,uuid,uuid,text,date,uuid,text,text,numeric) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.briefing_posted_expenses(uuid,uuid,date) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.briefing_posted_profit(uuid,uuid,date,numeric,bigint,bigint) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.briefing_expense_journal_valid(uuid,uuid,uuid,uuid,text,date,uuid,text,text,numeric),
  bar_local.briefing_posted_expenses(uuid,uuid,date),bar_local.briefing_posted_profit(uuid,uuid,date,numeric,bigint,bigint)
  FROM PUBLIC,bar_local_runtime;
