-- Authoritative pre-tender quote over saved tab-line tax snapshots. Settlement
-- verifies this exact hash again before applying tenders.
CREATE FUNCTION bar_local.calculate_tab_settlement_quote(
  p_ctx bar_local.session_context,p_tab_id uuid,p_expected_version integer,p_tip numeric
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local
AS $$
DECLARE
  v_tab bar_local.tabs%ROWTYPE;
  v_lines jsonb:='[]'::jsonb;
  v_line record;
  v_allocation jsonb;
  v_subtotal numeric(14,2):=0;
  v_tax numeric(14,2):=0;
  v_gross numeric(14,2):=0;
  v_total numeric(14,2):=0;
  v_inclusive_count integer:=0;
  v_exclusive_count integer:=0;
  v_tax_mode text;
  v_tax_version integer;
  v_quote_basis jsonb;
  v_quote_hash text;
  v_watermark bigint;
BEGIN
  IF p_tab_id IS NULL OR p_expected_version IS NULL OR p_expected_version<1
     OR p_tip IS NULL OR p_tip<0 OR p_tip<>round(p_tip,2) THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','A saved-tab quote requires the current tab version and a tip in whole cents.');
  END IF;
  PERFORM bar_local.assert_capability(p_ctx.capabilities,'pos.manage');
  SELECT * INTO v_tab FROM bar_local.tabs
   WHERE id=p_tab_id AND business_id=p_ctx.business_id AND outlet_id=p_ctx.outlet_id FOR SHARE;
  IF NOT FOUND OR v_tab.status<>'open' THEN
    PERFORM bar_local.raise_business('TAB_NOT_OPEN','The open tab could not be verified in this outlet. Refresh Open tabs.');
  END IF;
  IF v_tab.version<>p_expected_version THEN
    PERFORM bar_local.raise_business('TAB_VERSION_CONFLICT','The tab changed on another till. Refresh before quoting settlement.');
  END IF;
  IF v_tab.owner_staff_id<>p_ctx.staff_id AND p_ctx.role NOT IN ('owner','manager') THEN
    PERFORM bar_local.raise_business('TAB_NOT_OWNED','This tab belongs to another operator.');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM bar_local.shifts s WHERE s.business_id=p_ctx.business_id
      AND s.outlet_id=p_ctx.outlet_id AND s.staff_id=p_ctx.staff_id AND s.status='open') THEN
    PERFORM bar_local.raise_business('SHIFT_REQUIRED','Open a local shift before settling a tab.');
  END IF;
  PERFORM 1 FROM bar_local.tab_lines tl WHERE tl.tab_id=v_tab.id AND tl.status='open'
   ORDER BY tl.id FOR SHARE;

  FOR v_line IN SELECT * FROM bar_local.tab_lines tl
    WHERE tl.tab_id=v_tab.id AND tl.status='open' ORDER BY tl.line_number
  LOOP
    IF v_line.tax_included IS NULL OR v_line.tax_config_version IS NULL
       OR v_line.tax_config_version<1 OR v_line.gross_subtotal IS NULL OR v_line.gross_discount IS NULL
       OR v_line.gross_discount<>0 THEN
      PERFORM bar_local.raise_business('TAX_ALLOCATION_UNAVAILABLE','A saved tab line has no complete tax snapshot. Reconcile it before settlement.');
    END IF;
    IF v_line.tax_included THEN
      v_allocation:=bar_local.allocate_tax_snapshot(v_line.gross_subtotal,0,v_line.tax_rate,true,v_line.tax_config_version);
      IF v_line.line_subtotal IS DISTINCT FROM (v_allocation->>'net_subtotal')::numeric
         OR v_line.line_tax IS DISTINCT FROM (v_allocation->>'tax')::numeric
         OR v_line.line_total IS DISTINCT FROM (v_allocation->>'total')::numeric THEN
        PERFORM bar_local.raise_business('TAX_ALLOCATION_UNAVAILABLE','A saved tab line does not match its frozen included-tax calculation. Reconcile it before settlement.');
      END IF;
      v_inclusive_count:=v_inclusive_count+1;
      v_gross:=v_gross+v_line.gross_subtotal;
    ELSE
      IF v_line.line_total IS DISTINCT FROM round(v_line.line_subtotal+v_line.line_tax,2)
         OR v_line.gross_subtotal IS DISTINCT FROM v_line.line_subtotal THEN
        PERFORM bar_local.raise_business('TAX_ALLOCATION_UNAVAILABLE','A saved tab line does not match its frozen exclusive-tax calculation. Reconcile it before settlement.');
      END IF;
      v_exclusive_count:=v_exclusive_count+1;
      v_gross:=v_gross+v_line.line_subtotal;
    END IF;
    v_subtotal:=v_subtotal+v_line.line_subtotal;
    v_tax:=v_tax+v_line.line_tax;
    v_lines:=v_lines||jsonb_build_array(jsonb_build_object(
      'tab_line_id',v_line.id,'line_number',v_line.line_number,'product_id',v_line.product_id,
      'quantity',v_line.quantity::text,'unit_price',v_line.unit_price::text,'tax_rate',v_line.tax_rate::text,
      'tax_included',v_line.tax_included,'tax_config_version',v_line.tax_config_version,
      'gross_subtotal',v_line.gross_subtotal::text,'gross_discount',v_line.gross_discount::text,
      'line_subtotal',v_line.line_subtotal::text,'line_discount','0.00',
      'line_tax',v_line.line_tax::text,'line_total',v_line.line_total::text));
  END LOOP;
  IF jsonb_array_length(v_lines)=0 THEN
    PERFORM bar_local.raise_business('TAB_NOT_OPEN','This tab has no open lines to settle.');
  END IF;
  v_tax_mode:=CASE WHEN v_inclusive_count>0 AND v_exclusive_count>0 THEN 'mixed'
    WHEN v_inclusive_count>0 THEN 'inclusive' ELSE 'exclusive' END;
  SELECT CASE WHEN count(DISTINCT tl.tax_config_version)=1 THEN max(tl.tax_config_version) END
    INTO v_tax_version FROM bar_local.tab_lines tl WHERE tl.tab_id=v_tab.id AND tl.status='open';
  v_total:=v_subtotal+v_tax+p_tip;
  IF v_total<0 OR v_total>999999999999.99 THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The saved-tab settlement is outside the supported local receipt range.');
  END IF;
  v_quote_basis:=jsonb_build_object('contract','bar-local-tab-settlement-quote-v1',
    'scope',jsonb_build_object('business_id',p_ctx.business_id,'outlet_id',p_ctx.outlet_id,
      'device_id',p_ctx.device_id,'actor_staff_id',p_ctx.staff_id),
    'tab_id',v_tab.id,'tab_version',v_tab.version,'tax_mode',v_tax_mode,
    'tax_config_version',v_tax_version,'lines',v_lines,
    'totals',jsonb_build_object('subtotal_cents',(v_subtotal*100)::bigint,
      'gross_subtotal_cents',(v_gross*100)::bigint,'gross_discount_cents',0,
      'tax_cents',(v_tax*100)::bigint,'tip_cents',(p_tip*100)::bigint,
      'total_cents',(v_total*100)::bigint));
  v_quote_hash:=bar_local.sha256_hex(bar_local.canonical_jsonb_text(v_quote_basis));
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  RETURN jsonb_build_object('quote_hash',v_quote_hash,'quote_version',1,'tax_mode',v_tax_mode,
    'tax_config_version',v_tax_version,'tab_id',v_tab.id,'tab_version',v_tab.version,
    'subtotal_cents',(v_subtotal*100)::bigint,'gross_subtotal_cents',(v_gross*100)::bigint,
    'gross_discount_cents',0,'net_discount_cents',0,'discount_cents',0,
    'promotion_discount_cents',0,'tax_cents',(v_tax*100)::bigint,'tip_cents',(p_tip*100)::bigint,
    'total_cents',(v_total*100)::bigint,'lines',v_lines,'snapshot_watermark',COALESCE(v_watermark,0));
END;
$$;
ALTER FUNCTION bar_local.calculate_tab_settlement_quote(bar_local.session_context,uuid,integer,numeric) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.calculate_tab_settlement_quote(bar_local.session_context,uuid,integer,numeric) FROM PUBLIC,bar_local_runtime;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_tab_settlement_quote;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_tab_settlement_quote(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_filters jsonb:=COALESCE(p_filters,'{}'::jsonb);
  v_raw_tip text;
  v_tip numeric(14,2):=0;
  v_quote jsonb;
  v_watermark bigint;
  v_as_of text;
BEGIN
  IF p_query IS DISTINCT FROM 'tabs.settlement_quote' THEN
    RETURN bar_local.query_dispatch_before_tab_settlement_quote(
      p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  IF jsonb_typeof(v_filters) IS DISTINCT FROM 'object'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_filters) AS fields(key)
        WHERE key NOT IN ('tab_id','expected_version','tip_amount'))
     OR COALESCE(v_filters->>'tab_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR COALESCE(v_filters->>'expected_version','') !~ '^[1-9][0-9]{0,8}$' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The saved-tab quote request is invalid. Refresh Open tabs and try again.');
  END IF;
  v_raw_tip:=COALESCE(v_filters->>'tip_amount','0');
  IF v_raw_tip !~ '^(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The tip must be a non-negative amount in whole cents.');
  END IF;
  v_tip:=v_raw_tip::numeric;
  v_ctx:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.manage');
  v_quote:=bar_local.calculate_tab_settlement_quote(v_ctx,(v_filters->>'tab_id')::uuid,
    (v_filters->>'expected_version')::integer,v_tip);
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of:=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  RETURN jsonb_build_object('data',v_quote,'pagination',jsonb_build_object('next_cursor',NULL,'has_more',false),
    'snapshot_watermark',COALESCE(v_watermark,0),'scope',jsonb_build_object(
      'business_id',v_ctx.business_id,'outlet_id',v_ctx.outlet_id,'actor_staff_id',v_ctx.staff_id,
      'role',v_ctx.role,'device_id',v_ctx.device_id),'as_of',v_as_of,'complete',true,'unavailable','[]'::jsonb);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
