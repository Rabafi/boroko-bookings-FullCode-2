-- F02 (2026-12-13 audit): item returns and voids fail on ordinary new sales
-- with TAX_ALLOCATION_UNAVAILABLE. The tax-snapshot trigger (0157) derives a
-- correction line's tax allocation from sale_lines.original_sale_line_id
-- (column added by 0216), but neither correction writer set that column when
-- inserting the return lines — the BEFORE trigger fired before the
-- allocation row existed and could not find the original line. Set the
-- original line id in both INSERTs. Payloads are unchanged, so queued
-- return/void intents replay against the fixed writers verbatim.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  -- Ordinary return/void writer (0060 body).
  v_definition := pg_get_functiondef(
    'bar_local.reverse_sale_before_shift_guard(bar_local.session_context,uuid,bigint,uuid,jsonb,text,text,boolean)'::regprocedure);
  v_old := $old$promotion_code,promotion_discount,promotion_snapshot,operation_id)$old$;
  v_new := $new$promotion_code,promotion_discount,promotion_snapshot,original_sale_line_id,operation_id)$new$;
  IF (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0) <> 1 THEN
    RAISE EXCEPTION 'F02: reverse_sale_before_shift_guard sale_lines column list not found exactly once';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  v_old := $old$v_original_line.recipe_snapshot,NULL,0,NULL,p_operation_id)$old$;
  v_new := $new$v_original_line.recipe_snapshot,NULL,0,NULL,v_original_line.id,p_operation_id)$new$;
  IF (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0) <> 1 THEN
    RAISE EXCEPTION 'F02: reverse_sale_before_shift_guard sale_lines values not found exactly once';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;

  -- Post-close correction writer (0075 body).
  v_definition := pg_get_functiondef(
    'bar_local.reverse_sale_after_close(bar_local.session_context,uuid,bigint,uuid,jsonb,text,text,text,uuid)'::regprocedure);
  v_old := $old$promotion_code, promotion_discount, promotion_snapshot, operation_id)$old$;
  v_new := $new$promotion_code, promotion_discount, promotion_snapshot, original_sale_line_id, operation_id)$new$;
  IF (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0) <> 1 THEN
    RAISE EXCEPTION 'F02: reverse_sale_after_close sale_lines column list not found exactly once';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  v_old := $old$NULL, 0, NULL, p_operation_id)$old$;
  v_new := $new$NULL, 0, NULL, v_original_line.id, p_operation_id)$new$;
  IF (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0) <> 1 THEN
    RAISE EXCEPTION 'F02: reverse_sale_after_close sale_lines values not found exactly once';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
END;
$migration$;
