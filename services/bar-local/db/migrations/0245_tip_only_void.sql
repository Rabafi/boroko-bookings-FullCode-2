-- F02 (batch 06): a fully item-returned sale can still void its remaining
-- unallocated tip exactly once. cmd_sale_void (0005) refused every void
-- with no remaining lines (SALE_ALREADY_VOIDED), stranding the retained
-- tip on the original sale forever. reverse_sale already implements the
-- tip-only path (full original tip refunded when unallocated, allocated
-- tips refused with TIP_RECONCILIATION_REQUIRED inside the same
-- subtransaction so the approval stays unconsumed); only the entry guard
-- needs to distinguish "nothing left at all" from "tip remaining".
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  v_definition := pg_get_functiondef(
    'bar_local.cmd_sale_void(text,uuid,jsonb,text,text)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');

  -- 0062 (edited 2026-12-15) already installs this guard with remaining-tip
  -- semantics (tip + already-refunded child tips > 0). Skip rather than
  -- anchor-fail or double-apply.
  IF strpos(v_definition, 'COALESCE((SELECT sum(v2.tip) FROM bar_local.sales v2 WHERE v2.original_sale_id = s.id),0) > 0') > 0 THEN
    RETURN;
  END IF;

  v_old := $old$    IF jsonb_array_length(v_lines) = 0 THEN
      PERFORM bar_local.raise_business('SALE_ALREADY_VOIDED', 'This sale has no remaining lines to void.');
    END IF;$old$;
  v_new := $new$    IF jsonb_array_length(v_lines) = 0 THEN
      -- Tip-only void: every item was already returned, but an
      -- unallocated tip may still be refundable exactly once. Allocated
      -- tips stay refused inside reverse_sale (TIP_RECONCILIATION_REQUIRED)
      -- with the approval unconsumed.
      IF NOT EXISTS (
        SELECT 1 FROM bar_local.sales v_original
         WHERE v_original.id = (v_payload->>'sale_id')::uuid
           AND v_original.business_id = v_ctx.business_id
           AND v_original.outlet_id = v_ctx.outlet_id
           AND v_original.tip + COALESCE((SELECT sum(v2.tip) FROM bar_local.sales v2 WHERE v2.original_sale_id = v_original.id), 0) > 0
      ) THEN
        PERFORM bar_local.raise_business('SALE_ALREADY_VOIDED', 'This sale has no remaining lines or refundable tip to void.');
      END IF;
    END IF;$new$;
  IF (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0) <> 1 THEN
    RAISE EXCEPTION 'F02: sale void empty-lines guard anchor changed';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.cmd_sale_void(text,uuid,jsonb,text,text) FROM PUBLIC';
  EXECUTE 'GRANT EXECUTE ON FUNCTION bar_local.cmd_sale_void(text,uuid,jsonb,text,text) TO bar_local_runtime';
END;
$migration$;
