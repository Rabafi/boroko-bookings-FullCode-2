-- Manual-discount claim ordering (found via db-discount-staff-guardrails):
-- claim_operation wrappers stack 0011 -> 0058 -> 0139 (sell-quote) -> 0142
-- -> 0182 (manual discount, outermost). The 0139 wrapper rejects ANY
-- sale.commit with discount_amount <> 0 and compares the payload quote hash
-- against the NON-discount quote — both fire before the outer 0182 wrapper's
-- percent-based manual-discount validation ever runs, so every manual
-- discount sale (renderer sends discount_amount + discount_percent) is
-- refused SALE_QUOTE_REQUIRED. Defer to the outer wrapper when a percent
-- manual discount is present: skip the amount-zero check and the
-- base-quote hash comparison in that case only.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  v_definition := pg_get_functiondef(
    'bar_local.claim_operation_before_tax_setting_lock_order(bar_local.session_context,jsonb,text)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');

  v_old := $old$    IF COALESCE(v_payload->>'discount_amount','0') !~ '^(0|0\.0{1,2})$' THEN$old$;
  v_new := $new$    IF COALESCE((v_payload->>'discount_percent')::numeric,0) = 0 AND COALESCE(v_payload->>'discount_amount','0') !~ '^(0|0\.0{1,2})$' THEN$new$;
  IF (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0) <> 1 THEN
    RAISE EXCEPTION 'manual discount claim: amount-zero anchor changed';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $old$    IF v_payload->>'quote_hash' IS DISTINCT FROM v_quote_hash THEN$old$;
  v_new := $new$    IF COALESCE((v_payload->>'discount_percent')::numeric,0) = 0 AND v_payload->>'quote_hash' IS DISTINCT FROM v_quote_hash THEN$new$;
  IF (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0) <> 1 THEN
    RAISE EXCEPTION 'manual discount claim: quote-hash anchor changed';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);

  v_old := $old$    IF COALESCE(v_payload->>'quote_hash','') !~ '^[0-9a-f]{64}$' THEN$old$;
  v_new := $new$    IF COALESCE((v_payload->>'discount_percent')::numeric,0) = 0 AND COALESCE(v_payload->>'quote_hash','') !~ '^[0-9a-f]{64}$' THEN$new$;
  IF (length(v_definition) - length(replace(v_definition, v_old, ''))) / nullif(length(v_old), 0) <> 1 THEN
    RAISE EXCEPTION 'manual discount claim: quote format anchor changed';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
  EXECUTE 'REVOKE ALL ON FUNCTION bar_local.claim_operation_before_tax_setting_lock_order(bar_local.session_context,jsonb,text) FROM PUBLIC, bar_local_runtime';
END;
$migration$;
