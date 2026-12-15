-- A 100% comp keeps menu value and gross discount at the immutable
-- customer-price basis. For an inclusive-tax item, line_discount is the
-- tax-exclusive net allocation, so validating it against gross menu value
-- incorrectly blocks exact movement-backed COGS posting. Validate zero net
-- value remaining while retaining the gross snapshot checks above.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
  v_occurrences integer;
BEGIN
  v_definition:=pg_get_functiondef(
    'bar_local.cmd_accounting_pos_comp_cost_post(text,uuid,jsonb,text,text)'::regprocedure);
  v_old:=$old$        OR v_line.gross_discount<>v_comp.menu_value_discount
        OR v_line.line_discount<>v_comp.menu_value_discount THEN$old$;
  v_new:=$new$        OR v_line.gross_discount<>v_comp.menu_value_discount
        OR v_line.line_subtotal<>v_line.line_discount THEN$new$;
  v_occurrences:=(length(v_definition)-length(replace(v_definition,v_old,''))) / length(v_old);
  IF v_occurrences<>1 THEN
    RAISE EXCEPTION 'Comp COGS gross-versus-net discount validation changed; refusing to patch an unexpected function body';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);
  EXECUTE v_definition;
END;
$migration$;
