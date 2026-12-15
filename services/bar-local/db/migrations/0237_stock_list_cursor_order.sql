-- Stock-list pagination regression (found by db-complete-stock): the
-- effective stock.list branch (query_dispatch_menu, 0082) selects its page
-- ORDER BY p.id with an id cursor, but the outer jsonb_agg re-orders the
-- page by (name, product_id) and then trims/cursors from that name order.
-- The next page therefore filters id > (name-last id), skipping and
-- repeating rows (503 products paginate as 914 rows with duplicates).
-- Match the aggregate ordering to the cursor key, as 0049 already does in
-- query_stock_list_complete.
DO $migration$
DECLARE
  v_definition text;
  v_old text := $old$jsonb_agg(row_to_json(x)::jsonb ORDER BY x.name,x.product_id)$old$;
  v_new text := $new$jsonb_agg(row_to_json(x)::jsonb ORDER BY x.product_id)$new$;
BEGIN
  v_definition := pg_get_functiondef(
    'bar_local.query_dispatch_menu(text,uuid,uuid,bigint,text,jsonb)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  IF (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0) <> 1 THEN
    RAISE EXCEPTION 'stock.list ordering anchor changed or not found exactly once';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.query_dispatch_menu(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC, bar_local_runtime';
END;
$migration$;
