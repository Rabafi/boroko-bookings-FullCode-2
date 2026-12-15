-- Manager-controlled percentage discounts are calculated from the current
-- authoritative sale quote. Promotion discounts remain a separate path.
ALTER TABLE bar_local.sales
  ADD COLUMN manual_discount_percent numeric(7,4),
  ADD COLUMN manual_discount_reason text;

-- Recompute tax from the amount remaining after discounts in both saved tax
-- modes. This preserves exclusive-tax receipts while making full discounts
-- remove tax as well.
CREATE OR REPLACE FUNCTION bar_local.apply_tax_snapshot_to_lines(
  p_lines jsonb,p_tax_included boolean,p_config_version integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_result jsonb:='[]'::jsonb;
  v_line jsonb;
  v_allocation jsonb;
  v_gross numeric(14,2);
  v_discount numeric(14,2);
  v_taxable numeric(14,2);
BEGIN
  IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR p_config_version IS NULL OR p_config_version<1 THEN
    PERFORM bar_local.raise_business('LOCAL_CONFIGURATION_UNAVAILABLE','The saved tax configuration version is unavailable. Refresh the Till before taking payment.');
  END IF;
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines)
  LOOP
    v_gross:=(v_line->>'line_subtotal')::numeric;
    v_discount:=(v_line->>'line_discount')::numeric;
    IF p_tax_included THEN
      v_allocation:=bar_local.allocate_tax_snapshot(v_gross,v_discount,(v_line->>'tax_rate')::numeric,true,p_config_version);
      v_line:=v_line||jsonb_build_object('tax_included',true,'tax_config_version',p_config_version,
        'gross_subtotal',v_gross::text,'gross_discount',v_discount::text,
        'line_subtotal',(v_allocation->>'net_subtotal')::numeric,
        'line_discount',(v_allocation->>'net_discount')::numeric,
        'line_tax',(v_allocation->>'tax')::numeric,'line_total',(v_allocation->>'total')::numeric);
    ELSE
      v_taxable:=v_gross-v_discount;
      IF v_taxable<0 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','A discount allocation exceeds its line value.');
      END IF;
      v_line:=v_line||jsonb_build_object('tax_included',false,'tax_config_version',p_config_version,
        'gross_subtotal',v_gross::text,'gross_discount',v_discount::text,
        'line_tax',round(v_taxable*(v_line->>'tax_rate')::numeric,2),
        'line_total',round(v_taxable+round(v_taxable*(v_line->>'tax_rate')::numeric,2),2));
    END IF;
    v_result:=v_result||jsonb_build_array(v_line);
  END LOOP;
  RETURN v_result;
END;
$$;
ALTER FUNCTION bar_local.apply_tax_snapshot_to_lines(jsonb,boolean,integer) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.apply_tax_snapshot_to_lines(jsonb,boolean,integer) FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.apply_manual_discount_quote(
  p_base_quote jsonb,p_discount_percent numeric,p_reason text,p_approval_threshold numeric,p_threshold_version integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_lines jsonb:='[]'::jsonb;
  v_line jsonb;
  v_reset jsonb:='[]'::jsonb;
  v_gross numeric(14,2):=0;
  v_amount numeric(14,2);
  v_applied_percent numeric:=0;
  v_subtotal numeric(14,2):=0;
  v_tax numeric(14,2):=0;
  v_total numeric(14,2):=0;
  v_gross_discount numeric(14,2):=0;
  v_net_discount numeric(14,2):=0;
  v_reported_discount numeric(14,2):=0;
  v_tip numeric(14,2):=0;
  v_inclusive boolean;
  v_version integer;
  v_basis jsonb;
  v_hash text;
  v_reason text:=btrim(COALESCE(p_reason,''));
BEGIN
  IF jsonb_typeof(p_base_quote) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_base_quote->'lines') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_base_quote->'lines')=0
     OR p_discount_percent IS NULL OR p_discount_percent<=0 OR p_discount_percent>100
     OR p_discount_percent<>round(p_discount_percent,4)
     OR length(v_reason) NOT BETWEEN 1 AND 300
     OR p_approval_threshold IS NULL OR p_approval_threshold<0 OR p_approval_threshold>100
     OR p_threshold_version IS NULL OR p_threshold_version<1 THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The manual discount quote is incomplete or outside the supported percentage and reason limits.');
  END IF;
  IF COALESCE((p_base_quote->>'promotion_discount_cents')::bigint,0)<>0 THEN
    PERFORM bar_local.raise_business('PROMOTION_DISCOUNT_CONFLICT','Choose a promotion or a manual discount, not both.');
  END IF;
  v_inclusive:=(p_base_quote->>'tax_inclusive')::boolean;
  v_version:=(p_base_quote->>'tax_config_version')::integer;
  v_tip:=COALESCE((p_base_quote->>'tip_cents')::numeric,0)/100;
  IF v_inclusive IS NULL OR v_version IS NULL OR v_version<1 THEN
    PERFORM bar_local.raise_business('LOCAL_CONFIGURATION_UNAVAILABLE','The saved tax settings could not be verified. Refresh before applying the discount.');
  END IF;
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_base_quote->'lines')
  LOOP
    v_gross:=v_gross+COALESCE((v_line->>'gross_subtotal')::numeric,(v_line->>'line_subtotal')::numeric);
    v_line:=v_line || jsonb_build_object(
      'line_subtotal',COALESCE((v_line->>'gross_subtotal')::numeric,(v_line->>'line_subtotal')::numeric),
      'line_discount',0,'line_tax',0,'line_total',COALESCE((v_line->>'gross_subtotal')::numeric,(v_line->>'line_subtotal')::numeric),
      'gross_subtotal',COALESCE((v_line->>'gross_subtotal')::numeric,(v_line->>'line_subtotal')::numeric),
      'gross_discount',0,'promotion_discount',0,'line_manual_discount',0);
    v_reset:=v_reset||jsonb_build_array(v_line);
  END LOOP;
  v_amount:=round(v_gross*p_discount_percent/100,2);
  IF v_amount<=0 OR v_amount>v_gross THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The manual discount amount is outside the sale value.');
  END IF;
  IF v_gross>0 THEN v_applied_percent:=(v_amount/v_gross)*100; END IF;
  v_lines:=bar_local.finalize_line_discounts(v_reset,v_amount);
  IF NOT v_inclusive THEN
    v_reset:='[]'::jsonb;
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)
    LOOP
      v_line:=v_line || jsonb_build_object(
        'line_tax',round(((v_line->>'line_subtotal')::numeric-(v_line->>'line_discount')::numeric)*(v_line->>'tax_rate')::numeric,2));
      v_reset:=v_reset||jsonb_build_array(v_line);
    END LOOP;
    v_lines:=v_reset;
  END IF;
  v_lines:=bar_local.apply_tax_snapshot_to_lines(v_lines,v_inclusive,v_version);
  FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)
  LOOP
    v_subtotal:=v_subtotal+((v_line->>'line_subtotal')::numeric-(v_line->>'line_discount')::numeric);
    v_tax:=v_tax+(v_line->>'line_tax')::numeric;
    v_gross_discount:=v_gross_discount+COALESCE((v_line->>'gross_discount')::numeric,0);
    v_net_discount:=v_net_discount+(v_line->>'line_discount')::numeric;
  END LOOP;
  v_reported_discount:=CASE WHEN v_inclusive THEN v_gross_discount ELSE v_net_discount END;
  v_total:=v_subtotal+v_tax+v_tip;
  v_basis:=jsonb_build_object(
    'contract','bar-local-manual-sale-discount-v1',
    'base_quote_hash',p_base_quote->>'quote_hash',
    'discount_percent',p_discount_percent::text,'discount_amount',v_amount::text,
    'discount_reason',v_reason,'approval_threshold_percent',p_approval_threshold::text,
    'approval_threshold_version',p_threshold_version,'lines',v_lines,
    'totals',jsonb_build_object('subtotal_cents',(v_subtotal*100)::bigint,
      'gross_subtotal_cents',(v_gross*100)::bigint,'gross_discount_cents',(v_gross_discount*100)::bigint,
      'net_discount_cents',(v_net_discount*100)::bigint,'tax_cents',(v_tax*100)::bigint,
      'tip_cents',(v_tip*100)::bigint,'total_cents',(v_total*100)::bigint));
  v_hash:=bar_local.sha256_hex(bar_local.canonical_jsonb_text(v_basis));
  RETURN p_base_quote || jsonb_build_object(
    'quote_hash',v_hash,'subtotal_cents',(v_subtotal*100)::bigint,
    'gross_subtotal_cents',(v_gross*100)::bigint,'gross_discount_cents',(v_gross_discount*100)::bigint,
    'net_discount_cents',(v_net_discount*100)::bigint,'discount_cents',(v_reported_discount*100)::bigint,
    'discount_amount',v_amount::text,'discount_percent',p_discount_percent::text,'discount_reason',v_reason,
    'discount_approval_required',(v_applied_percent>p_approval_threshold),
    'discount_approval_threshold_percent',p_approval_threshold::text,
    'discount_approval_threshold_version',p_threshold_version,
    'tax_cents',(v_tax*100)::bigint,'total_cents',(v_total*100)::bigint,'lines',v_lines);
END;
$$;
ALTER FUNCTION bar_local.apply_manual_discount_quote(jsonb,numeric,text,numeric,integer) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.apply_manual_discount_quote(jsonb,numeric,text,numeric,integer) FROM PUBLIC,bar_local_runtime;

-- Extend the existing authenticated query boundary. All original fields and
-- scope metadata still come from the prior authoritative dispatcher.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_manual_sale_discount;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_manual_sale_discount(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_filters jsonb;
  v_result jsonb;
  v_data jsonb;
  v_percent numeric(7,4):=0;
  v_reason text;
  v_threshold numeric(7,4);
  v_threshold_version integer;
  v_discount_amount numeric(14,2):=0;
  v_gross_subtotal numeric(14,2):=0;
BEGIN
  IF p_query IS DISTINCT FROM 'sales.quote' THEN
    RETURN bar_local.query_dispatch_before_manual_sale_discount(
      p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  IF jsonb_typeof(p_filters) IS DISTINCT FROM 'object'
     OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_filters) AS k(key)
       WHERE key NOT IN ('shift_id','items','promotion_id','tip_amount','discount_percent','discount_reason')) THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The local sale quote request contains unsupported or malformed fields. Refresh the Till.');
  END IF;
  IF COALESCE(p_filters->>'discount_percent','0') !~ '^(100(\.0{1,4})?|([0-9]|[1-9][0-9])(\.[0-9]{1,4})?)$' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The manual discount percentage must be from 0 to 100 with at most four decimal places.');
  END IF;
  v_percent:=COALESCE((p_filters->>'discount_percent')::numeric,0);
  v_reason:=NULLIF(btrim(COALESCE(p_filters->>'discount_reason','')),'');
  v_filters:=p_filters-'discount_percent'-'discount_reason';
  IF v_percent=0 THEN
    IF v_reason IS NOT NULL THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','A reason is only valid with a positive manual discount.');
    END IF;
    v_result:=bar_local.query_dispatch_before_manual_sale_discount(
      p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,v_filters);
    v_data:=v_result->'data';
    v_discount_amount:=COALESCE((v_data->>'gross_discount_cents')::numeric,0)/100;
    IF v_discount_amount<=0 THEN RETURN v_result; END IF;
    v_gross_subtotal:=COALESCE((v_data->>'gross_subtotal_cents')::numeric,0)/100;
    SELECT CASE WHEN jsonb_typeof(value) IN ('number','string') AND (value #>> '{}') ~ '^(0|[1-9][0-9]{0,2})(\.[0-9]{1,4})?$'
      THEN (value #>> '{}')::numeric END,version
      INTO v_threshold,v_threshold_version FROM bar_local.settings WHERE key='discount_approval_threshold_percent';
    IF v_gross_subtotal<=0 OR v_threshold IS NULL OR v_threshold<0 OR v_threshold>100 OR COALESCE(v_threshold_version,0)<1 THEN
      PERFORM bar_local.raise_business('LOCAL_CONFIGURATION_UNAVAILABLE','The manager approval threshold could not be verified for this promotion. Refresh local Settings.');
    END IF;
    v_data:=v_data||jsonb_build_object(
      'discount_approval_required',((v_discount_amount/v_gross_subtotal)*100>v_threshold),
      'discount_approval_threshold_percent',v_threshold::text,
      'discount_approval_threshold_version',v_threshold_version);
    RETURN jsonb_set(v_result,'{data}',v_data,false);
  END IF;
  IF length(v_reason) NOT BETWEEN 1 AND 300 THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter a reason of no more than 300 characters for this discount.');
  END IF;
  IF COALESCE(v_filters->>'promotion_id','') NOT IN ('','null') THEN
    PERFORM bar_local.raise_business('PROMOTION_DISCOUNT_CONFLICT','Choose a promotion or a manual discount, not both.');
  END IF;
  v_ctx:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.discount');
  SELECT CASE WHEN jsonb_typeof(value) IN ('number','string') AND (value #>> '{}') ~ '^(0|[1-9][0-9]{0,2})(\.[0-9]{1,4})?$'
    THEN (value #>> '{}')::numeric END,version
    INTO v_threshold,v_threshold_version FROM bar_local.settings WHERE key='discount_approval_threshold_percent';
  IF v_threshold IS NULL OR v_threshold<0 OR v_threshold>100 OR COALESCE(v_threshold_version,0)<1 THEN
    PERFORM bar_local.raise_business('LOCAL_CONFIGURATION_UNAVAILABLE','The manager approval threshold could not be verified. Refresh local Settings.');
  END IF;
  v_result:=bar_local.query_dispatch_before_manual_sale_discount(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,v_filters);
  IF COALESCE((v_result->>'complete')::boolean,false) IS DISTINCT FROM true
     OR jsonb_typeof(v_result->'data') IS DISTINCT FROM 'object' THEN
    PERFORM bar_local.raise_business('SALE_QUOTE_UNAVAILABLE','The authoritative sale quote could not be verified. Refresh before applying a discount.');
  END IF;
  v_data:=bar_local.apply_manual_discount_quote(v_result->'data',v_percent,v_reason,v_threshold,v_threshold_version);
  RETURN jsonb_set(v_result,'{data}',v_data,false);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;

-- On first execution, recompute the same quote before the atomic command.
-- Existing operation claims still resolve before this validation for retries.
ALTER FUNCTION bar_local.claim_operation(bar_local.session_context,jsonb,text)
  RENAME TO claim_operation_before_manual_sale_discount;
REVOKE ALL ON FUNCTION bar_local.claim_operation_before_manual_sale_discount(bar_local.session_context,jsonb,text)
  FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.claim_operation(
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
BEGIN
  SELECT * INTO v_claim FROM bar_local.claim_operation_before_manual_sale_discount(p_session,p_envelope,p_payload_hash);
  IF NOT FOUND THEN RETURN; END IF;
  IF NOT v_claim.replayed AND p_envelope->>'command'='sale.commit' THEN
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
  END IF;
  RETURN QUERY SELECT v_claim.replayed,v_claim.operation_status,v_claim.receipt,v_claim.result,v_claim.error;
END;
$$;
ALTER FUNCTION bar_local.claim_operation(bar_local.session_context,jsonb,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.claim_operation(bar_local.session_context,jsonb,text) FROM PUBLIC,bar_local_runtime;

-- Preserve the operator's exact reason and percentage on the immutable saved
-- sale, sourced from the already-claimed command payload.
CREATE FUNCTION bar_local.capture_sale_manual_discount()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_command text;
  v_payload jsonb;
  v_percent numeric(7,4):=0;
  v_amount numeric(14,2):=0;
  v_reason text;
  v_threshold numeric(7,4);
  v_approval_id uuid;
  v_approval bar_local.approvals%ROWTYPE;
BEGIN
  IF NEW.original_sale_id IS NOT NULL THEN RETURN NEW; END IF;
  SELECT command,payload INTO v_command,v_payload FROM bar_local.operations
   WHERE operation_id=NEW.operation_id AND business_id=NEW.business_id AND outlet_id=NEW.outlet_id;
  IF NOT FOUND OR v_command IS DISTINCT FROM 'sale.commit' THEN RETURN NEW; END IF;
  v_percent:=COALESCE(NULLIF(v_payload->>'discount_percent','')::numeric,0);
  v_amount:=COALESCE(NULLIF(v_payload->>'discount_amount','')::numeric,0);
  v_reason:=NULLIF(btrim(COALESCE(v_payload->>'discount_reason','')),'');
  IF v_percent=0 THEN
    IF v_amount<>0 OR v_reason IS NOT NULL THEN
      PERFORM bar_local.raise_business('SALE_DISCOUNT_EVIDENCE_INVALID','A manual discount payload has no matching percentage.');
    END IF;
    RETURN NEW;
  END IF;
  IF v_percent<0 OR v_percent>100 OR v_percent<>round(v_percent,4)
     OR length(v_reason) NOT BETWEEN 1 AND 300
     OR v_amount<>round(NEW.gross_subtotal*v_percent/100,2)
     OR COALESCE(NEW.gross_discount,0)<>v_amount
     OR NEW.promotion_code IS NOT NULL OR COALESCE(NEW.promotion_discount,0)<>0 THEN
    PERFORM bar_local.raise_business('SALE_DISCOUNT_EVIDENCE_INVALID','The saved manual discount does not match its exact quoted percentage, amount and reason.');
  END IF;
  SELECT CASE WHEN jsonb_typeof(value) IN ('number','string') AND (value #>> '{}') ~ '^(0|[1-9][0-9]{0,2})(\.[0-9]{1,4})?$'
    THEN (value #>> '{}')::numeric END
    INTO v_threshold FROM bar_local.settings WHERE key='discount_approval_threshold_percent';
  IF v_threshold IS NULL OR v_threshold<0 OR v_threshold>100 THEN
    PERFORM bar_local.raise_business('LOCAL_CONFIGURATION_UNAVAILABLE','The approval threshold could not be verified while recording the sale.');
  END IF;
  IF NEW.gross_subtotal>0 AND (v_amount/NEW.gross_subtotal)*100>v_threshold THEN
    v_approval_id:=NULLIF(v_payload->>'approval_id','')::uuid;
    SELECT * INTO v_approval FROM bar_local.approvals WHERE id=v_approval_id;
    IF NOT FOUND OR v_approval.business_id<>NEW.business_id OR v_approval.outlet_id<>NEW.outlet_id
       OR v_approval.capability<>'pos.discount' OR v_approval.target_type<>'sale_discount'
       OR v_approval.target_id IS DISTINCT FROM NEW.operation_id
       OR v_approval.approved_by=NEW.actor_staff_id OR v_approval.consumed_at IS NULL THEN
      PERFORM bar_local.raise_business('APPROVAL_SCOPE_MISMATCH','The discount approval is not bound to this exact sale operation and a different manager.');
    END IF;
  END IF;
  NEW.manual_discount_percent:=v_percent;
  NEW.manual_discount_reason:=v_reason;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.capture_sale_manual_discount() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.capture_sale_manual_discount() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER sales_capture_manual_discount BEFORE INSERT ON bar_local.sales
  FOR EACH ROW EXECUTE FUNCTION bar_local.capture_sale_manual_discount();

CREATE FUNCTION bar_local.keep_sale_manual_discount_immutable()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF NEW.manual_discount_percent IS DISTINCT FROM OLD.manual_discount_percent
     OR NEW.manual_discount_reason IS DISTINCT FROM OLD.manual_discount_reason THEN
    PERFORM bar_local.raise_business('SALE_DISCOUNT_IMMUTABLE','The saved manual discount evidence cannot be changed after posting.');
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.keep_sale_manual_discount_immutable() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.keep_sale_manual_discount_immutable() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER sales_manual_discount_immutable BEFORE UPDATE ON bar_local.sales
  FOR EACH ROW EXECUTE FUNCTION bar_local.keep_sale_manual_discount_immutable();

ALTER FUNCTION bar_local.build_receipt(uuid) RENAME TO build_receipt_before_manual_discount;
REVOKE ALL ON FUNCTION bar_local.build_receipt_before_manual_discount(uuid) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.build_receipt(p_sale_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
  SELECT bar_local.build_receipt_before_manual_discount(s.id) || jsonb_build_object(
    'manual_discount_percent',s.manual_discount_percent,
    'manual_discount_reason',s.manual_discount_reason)
  FROM bar_local.sales s WHERE s.id=p_sale_id;
$$;
ALTER FUNCTION bar_local.build_receipt(uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.build_receipt(uuid) FROM PUBLIC,bar_local_runtime;

-- Repeat the exact approval for an in-flight retry rather than creating a new
-- unused approval when the first response was lost.
CREATE OR REPLACE FUNCTION bar_local.service_create_approval(
  p_token_hash text,p_device_id uuid,p_approver_staff_id uuid,p_capability text,
  p_operation_hash text,p_target_type text,p_target_id uuid,p_ttl_seconds integer DEFAULT 300
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context:=bar_local.service_session(p_token_hash,p_device_id);
  v_approver bar_local.staff%ROWTYPE;
  v_existing bar_local.approvals%ROWTYPE;
  v_id uuid;
  v_ttl integer:=GREATEST(30,LEAST(p_ttl_seconds,600));
BEGIN
  SELECT * INTO v_approver FROM bar_local.staff WHERE id=p_approver_staff_id FOR SHARE;
  IF NOT FOUND OR v_approver.status<>'active' OR v_approver.business_id<>v_ctx.business_id THEN
    PERFORM bar_local.raise_business('APPROVAL_INVALID','The approving operator is unavailable.');
  END IF;
  IF v_approver.id<>v_ctx.staff_id THEN
    PERFORM bar_local.raise_business('MAKER_CHECKER_VIOLATION','An approval must be created from the approving operator''s own authenticated session.');
  END IF;
  PERFORM bar_local.assert_capability(v_approver.capabilities,p_capability);
  IF p_operation_hash IS NULL OR p_operation_hash !~ '^[0-9a-f]{64}$' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','A canonical operation hash is required for approval.');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('|',v_ctx.business_id::text,v_ctx.outlet_id::text,
    p_approver_staff_id::text,p_device_id::text,p_capability,p_operation_hash,p_target_type,COALESCE(p_target_id::text,'')),0));
  SELECT * INTO v_existing FROM bar_local.approvals
   WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND approved_by=p_approver_staff_id
     AND device_id=p_device_id AND capability=p_capability AND operation_hash=p_operation_hash
     AND target_type=p_target_type AND target_id IS NOT DISTINCT FROM p_target_id
     AND consumed_at IS NULL AND expires_at>now()
   ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    RETURN jsonb_build_object('approval_id',v_existing.id,
      'expires_in',GREATEST(1,ceil(extract(epoch FROM (v_existing.expires_at-now())))::integer));
  END IF;
  INSERT INTO bar_local.approvals
    (business_id,outlet_id,approved_by,device_id,capability,operation_hash,target_type,target_id,expires_at)
  VALUES (v_ctx.business_id,v_ctx.outlet_id,p_approver_staff_id,p_device_id,p_capability,p_operation_hash,p_target_type,p_target_id,
    now()+make_interval(secs=>v_ttl)) RETURNING id INTO v_id;
  INSERT INTO bar_local.audit_log (business_id,outlet_id,actor_staff_id,device_id,action,after)
  VALUES (v_ctx.business_id,v_ctx.outlet_id,p_approver_staff_id,p_device_id,'approval.created',
    jsonb_build_object('approval_id',v_id,'capability',p_capability,'target_type',p_target_type,'target_id',p_target_id));
  RETURN jsonb_build_object('approval_id',v_id,'expires_in',v_ttl);
END;
$$;
ALTER FUNCTION bar_local.service_create_approval(text,uuid,uuid,text,text,text,uuid,integer) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_create_approval(text,uuid,uuid,text,text,text,uuid,integer) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.service_create_approval(text,uuid,uuid,text,text,text,uuid,integer) TO bar_local_runtime;

COMMIT;
