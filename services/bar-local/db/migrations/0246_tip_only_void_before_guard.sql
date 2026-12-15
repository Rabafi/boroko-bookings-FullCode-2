-- F02 (batch 06): allow the tip-only void through the before-shift-guard
-- reversal. After every item of a sale has been returned, cmd_sale_void
-- (0245) lets an empty-lines void through when an unallocated tip
-- remains, but reverse_sale_before_shift_guard (0060) rejected empty
-- line sets unconditionally. The empty path is safe only for a void
-- (p_mark_void): returns still require at least one line. Allocated-tip
-- and already-voided guards below are unchanged, and the tip amount is
-- the full original tip computed inside the guard (exactly once: a
-- second tip-only void is stopped by the 0245 remaining-tip check).
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  v_definition := pg_get_functiondef(
    'bar_local.reverse_sale_before_shift_guard(bar_local.session_context,uuid,bigint,uuid,jsonb,text,text,boolean)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');

  -- 0062 (edited 2026-12-15) already applies this exact change; skip rather
  -- than anchor-fail or double-apply.
  IF strpos(v_definition, '(jsonb_array_length(p_lines) = 0 AND NOT p_mark_void)') > 0 THEN
    RETURN;
  END IF;

  v_old := $old$  IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) = 0 THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'At least one sale line is required for a return.');
  END IF;$old$;
  v_new := $new$  IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR (jsonb_array_length(p_lines) = 0 AND NOT p_mark_void) THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'At least one sale line is required for a return.');
  END IF;$new$;
  IF (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0) <> 1 THEN
    RAISE EXCEPTION 'F02: before-shift-guard empty-lines anchor changed';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.reverse_sale_before_shift_guard(bar_local.session_context,uuid,bigint,uuid,jsonb,text,text,boolean) FROM PUBLIC, bar_local_runtime';
END;
$migration$;
