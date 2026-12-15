-- Claim-wrapper quote refusals must be recorded, not thrown past the
-- command's refusal block (found via db-recovery-after-state-change):
-- claim_operation_before_tax_setting_lock_order (0139 body, renamed by
-- 0142, patched by 0239) validates the sale quote AFTER the inner claim
-- has inserted the operation row. calculate_sale_quote raises BL001
-- (SHIFT_CLOSED, INSUFFICIENT_STOCK, ...) and the mismatch checks raise
-- SALE_QUOTE_REQUIRED/STALE -- all escape the plpgsql function, abort the
-- statement transaction, and roll back the claimed operation row, so no
-- refusal receipt is persisted and HTTP clients see a thrown error
-- instead of the recorded refusal envelope. This migration restates the
-- wrapper (0139 body + 0239 percent-discount guards, unchanged) with the
-- validation block wrapped so BL001 business refusals call
-- record_refusal -- the inner claim row survives because the exception
-- block rolls back only to its own start -- and return a refused claim
-- row, matching every other command path.
CREATE OR REPLACE FUNCTION bar_local.claim_operation_before_tax_setting_lock_order(p_session bar_local.session_context,p_envelope jsonb,p_payload_hash text)
RETURNS TABLE(replayed boolean,operation_status text,receipt jsonb,result jsonb,error jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_claim record;
  v_payload jsonb:=p_envelope->'payload';
  v_promotion_id uuid;
  v_quote jsonb;
  v_tip numeric(14,2):=0;
  v_quote_hash text;
  v_code text;
  v_message text;
BEGIN
  SELECT * INTO v_claim FROM bar_local.claim_operation_before_sell_quote_alignment(p_session,p_envelope,p_payload_hash);
  IF NOT FOUND THEN RETURN; END IF;
  IF NOT v_claim.replayed AND p_envelope->>'command'='sale.commit' THEN
    BEGIN
      IF v_payload ? 'tab_id' AND NULLIF(v_payload->>'tab_id','') IS NOT NULL THEN
        PERFORM bar_local.raise_business('SALE_QUOTE_REQUIRED','Saved tab settlement must use its own current tab quote before payment.');
      END IF;
      IF COALESCE((v_payload->>'discount_percent')::numeric,0) = 0 AND COALESCE(v_payload->>'discount_amount','0') !~ '^(0|0\.0{1,2})$' THEN
        PERFORM bar_local.raise_business('SALE_QUOTE_REQUIRED','Refresh the sale quote after changing a discount before taking payment.');
      END IF;
      IF COALESCE((v_payload->>'discount_percent')::numeric,0) = 0 AND COALESCE(v_payload->>'quote_hash','') !~ '^[0-9a-f]{64}$' THEN
        PERFORM bar_local.raise_business('SALE_QUOTE_REQUIRED','Refresh the verified sale quote before taking payment.');
      END IF;
      IF NULLIF(btrim(COALESCE(v_payload->>'promotion_code','')),'') IS NOT NULL THEN
        SELECT id INTO v_promotion_id FROM bar_local.promotions
         WHERE business_id=p_session.business_id AND code=upper(btrim(v_payload->>'promotion_code'));
        IF v_promotion_id IS NULL THEN
          PERFORM bar_local.raise_business('PROMOTION_NOT_FOUND','The selected promotion could not be verified. Refresh promotions before taking payment.');
        END IF;
      END IF;
      v_tip:=COALESCE(NULLIF(v_payload->>'tip_amount','')::numeric,0);
      v_quote:=bar_local.calculate_sale_quote(p_session,(v_payload->>'shift_id')::uuid,
        v_payload->'items',v_promotion_id,v_tip);
      v_quote_hash:=v_quote->>'quote_hash';
      IF COALESCE((v_payload->>'discount_percent')::numeric,0) = 0 AND v_payload->>'quote_hash' IS DISTINCT FROM v_quote_hash THEN
        PERFORM bar_local.raise_business('SALE_QUOTE_STALE','The menu, stock, promotion or tax settings changed after the quote. Refresh and review the total before taking payment.');
      END IF;
    EXCEPTION WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL, v_message=MESSAGE_TEXT;
      RETURN QUERY SELECT false,'refused',NULL::jsonb,NULL::jsonb,bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
      RETURN;
    END;
  END IF;
  RETURN QUERY SELECT v_claim.replayed,v_claim.operation_status,v_claim.receipt,v_claim.result,v_claim.error;
END;
$$;
ALTER FUNCTION bar_local.claim_operation_before_tax_setting_lock_order(bar_local.session_context,jsonb,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.claim_operation_before_tax_setting_lock_order(bar_local.session_context,jsonb,text) FROM PUBLIC,bar_local_runtime;
