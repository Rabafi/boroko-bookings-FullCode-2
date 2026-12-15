-- Outermost claim wrapper refusal recording (companion to 0241):
-- claim_operation (0182 manual-discount wrapper) re-validates the sale
-- quote after the inner claim. Two gaps remain after 0241:
--   1. When the inner (0139) layer records a quote refusal and returns
--      replayed=false/status='refused', this wrapper re-runs its own
--      validation on the refused claim and raises again uncaught.
--   2. This wrapper's own validation raises (quote calculation,
--      PROMOTION_DISCOUNT_CONFLICT, pos.discount capability, threshold
--      configuration, amount mismatch) escape past the command's
--      refusal block and roll back the claimed operation row.
-- Restate the 0182 wrapper unchanged except: short-circuit an
-- already-refused inner claim, and wrap the validation block (started
-- AFTER the inner claim insert, so record_refusal finds the row) in a
-- BL001 handler that records the refusal and returns a refused row.
CREATE OR REPLACE FUNCTION bar_local.claim_operation(
  p_session bar_local.session_context,p_envelope jsonb,p_payload_hash text
) RETURNS TABLE(replayed boolean,operation_status text,receipt jsonb,result jsonb,error jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_claim record;
  v_payload jsonb:=p_envelope->'payload';
  v_promotion_id uuid;
  v_quote jsonb;
  v_base jsonb;
  v_percent numeric(7,4):=0;
  v_amount numeric(14,2):=0;
  v_reason text;
  v_tip numeric(14,2):=0;
  v_threshold numeric(7,4);
  v_threshold_version integer;
  v_quote_hash text;
  v_code text;
  v_message text;
BEGIN
  SELECT * INTO v_claim FROM bar_local.claim_operation_before_manual_sale_discount(p_session,p_envelope,p_payload_hash);
  IF NOT FOUND THEN RETURN; END IF;
  IF NOT v_claim.replayed AND v_claim.operation_status='refused' THEN
    RETURN QUERY SELECT v_claim.replayed,v_claim.operation_status,v_claim.receipt,v_claim.result,v_claim.error;
    RETURN;
  END IF;
  IF NOT v_claim.replayed AND p_envelope->>'command'='sale.commit' THEN
    BEGIN
      IF NULLIF(v_payload->>'tab_id','') IS NOT NULL THEN
        IF COALESCE((v_payload->>'discount_amount')::numeric,0)<>0
           OR COALESCE((v_payload->>'discount_percent')::numeric,0)<>0 THEN
          PERFORM bar_local.raise_business('SALE_QUOTE_REQUIRED','Manual discounts on saved tabs need a separate current tab settlement quote. No tab payment was taken.');
        END IF;
        PERFORM bar_local.raise_business('SALE_QUOTE_REQUIRED','Saved tab settlement must use its own current tab quote before payment.');
      END IF;
      IF COALESCE(v_payload->>'discount_percent','0') !~ '^(100(\.0{1,4})?|([0-9]|[1-9][0-9])(\.[0-9]{1,4})?)$' THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','The manual discount percentage is invalid. Refresh the Till.');
      END IF;
      v_percent:=COALESCE((v_payload->>'discount_percent')::numeric,0);
      v_amount:=COALESCE((v_payload->>'discount_amount')::numeric,0);
      v_reason:=NULLIF(btrim(COALESCE(v_payload->>'discount_reason','')),'');
      IF NULLIF(btrim(COALESCE(v_payload->>'promotion_code','')),'') IS NOT NULL THEN
        SELECT id INTO v_promotion_id FROM bar_local.promotions
         WHERE business_id=p_session.business_id AND code=upper(btrim(v_payload->>'promotion_code'));
        IF v_promotion_id IS NULL THEN
          PERFORM bar_local.raise_business('PROMOTION_NOT_FOUND','The selected promotion could not be verified. Refresh promotions before taking payment.');
        END IF;
      END IF;
      v_tip:=COALESCE(NULLIF(v_payload->>'tip_amount','')::numeric,0);
      IF v_percent>0 THEN
        IF v_promotion_id IS NOT NULL THEN
          PERFORM bar_local.raise_business('PROMOTION_DISCOUNT_CONFLICT','Choose a promotion or a manual discount, not both.');
        END IF;
        IF length(v_reason) NOT BETWEEN 1 AND 300 THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter a reason for this manual discount.');
        END IF;
        PERFORM bar_local.assert_capability(p_session.capabilities,'pos.discount');
        SELECT CASE WHEN jsonb_typeof(value) IN ('number','string') AND (value #>> '{}') ~ '^(0|[1-9][0-9]{0,2})(\.[0-9]{1,4})?$'
          THEN (value #>> '{}')::numeric END,version
          INTO v_threshold,v_threshold_version FROM bar_local.settings WHERE key='discount_approval_threshold_percent';
        IF v_threshold IS NULL OR v_threshold<0 OR v_threshold>100 OR COALESCE(v_threshold_version,0)<1 THEN
          PERFORM bar_local.raise_business('LOCAL_CONFIGURATION_UNAVAILABLE','The manager approval threshold could not be verified. Refresh local Settings.');
        END IF;
        v_base:=bar_local.calculate_sale_quote(p_session,(v_payload->>'shift_id')::uuid,v_payload->'items',NULL,v_tip);
        v_quote:=bar_local.apply_manual_discount_quote(v_base,v_percent,v_reason,v_threshold,v_threshold_version);
        IF v_amount IS DISTINCT FROM (v_quote->>'discount_amount')::numeric THEN
          PERFORM bar_local.raise_business('SALE_QUOTE_STALE','The discount amount no longer matches the current menu and stock quote. Refresh the sale before taking payment.');
        END IF;
      ELSE
        IF v_amount<>0 OR v_reason IS NOT NULL THEN
          PERFORM bar_local.raise_business('SALE_QUOTE_REQUIRED','A discount amount and reason require a matching manager-controlled percentage quote.');
        END IF;
        v_quote:=bar_local.calculate_sale_quote(p_session,(v_payload->>'shift_id')::uuid,
          v_payload->'items',v_promotion_id,v_tip);
      END IF;
      v_quote_hash:=v_quote->>'quote_hash';
      IF v_payload->>'quote_hash' IS DISTINCT FROM v_quote_hash THEN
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
ALTER FUNCTION bar_local.claim_operation(bar_local.session_context,jsonb,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.claim_operation(bar_local.session_context,jsonb,text) FROM PUBLIC,bar_local_runtime;
