-- Keep customer display state bounded and outside the financial operation
-- journal, including after a committed sale. The only authority for receipt
-- identity, totals and item prices is the scoped completed sale row.

ALTER TABLE bar_local.customer_display_live_state
  ADD COLUMN source text NOT NULL DEFAULT 'live_basket'
    CHECK (source IN ('live_basket','committed_sale')),
  ADD COLUMN estimated boolean NOT NULL DEFAULT true,
  ADD COLUMN sale_id uuid REFERENCES bar_local.sales(id),
  ADD COLUMN subtotal numeric(14,2),
  ADD COLUMN discount_total numeric(14,2),
  ADD COLUMN tax_total numeric(14,2),
  ADD COLUMN tip_total numeric(14,2),
  ADD COLUMN total numeric(14,2),
  ADD COLUMN cash_received numeric(14,2),
  ADD COLUMN change_due numeric(14,2),
  ADD COLUMN message text,
  ADD CONSTRAINT customer_display_live_state_source_consistency CHECK (
    (source='live_basket' AND estimated AND sale_id IS NULL
      AND subtotal IS NULL AND discount_total IS NULL AND tax_total IS NULL
      AND tip_total IS NULL AND total IS NULL AND cash_received IS NULL
      AND change_due IS NULL AND message IS NULL)
    OR
    (source='committed_sale' AND NOT estimated AND sale_id IS NOT NULL
      AND subtotal IS NOT NULL AND discount_total IS NOT NULL AND tax_total IS NOT NULL
      AND tip_total IS NOT NULL AND total IS NOT NULL)
  );

-- Preview replacement and receipt publication both use the same one-row per
-- device feed. Live writes delegate to the already scoped/validated ephemeral
-- handler, then clear receipt fields so a preview can never inherit money.
-- A committed receipt event is explicitly identified and rebuilt from the
-- authoritative sale/line/tender rows; it never claims an operation journal
-- slot or advances the financial sequence.
ALTER FUNCTION bar_local.cmd_customer_display_write(text,uuid,jsonb,text,text)
  RENAME TO cmd_customer_display_write_before_receipt_isolation;
REVOKE ALL ON FUNCTION bar_local.cmd_customer_display_write_before_receipt_isolation(text,uuid,jsonb,text,text)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.cmd_customer_display_write(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_payload jsonb:=p_envelope->'payload';
  v_source text:=COALESCE(v_payload->>'source','');
  v_ctx bar_local.session_context;
  v_sale bar_local.sales%ROWTYPE;
  v_sale_id uuid;
  v_items jsonb;
  v_cash_received numeric(14,2);
  v_change_due numeric(14,2);
  v_table text:=NULLIF(btrim(COALESCE(v_payload->>'table_name','')),'');
  v_staff text:=NULLIF(btrim(COALESCE(v_payload->>'staff_name','')),'');
  v_display_id uuid;
  v_updated_at timestamptz;
  v_result jsonb;
  v_response jsonb;
  v_error jsonb;
  v_code text;
  v_message text;
BEGIN
  IF v_source='live_basket' THEN
    v_response:=bar_local.cmd_customer_display_write_before_receipt_isolation(
      p_token_hash,p_device_id,p_envelope,p_payload_hash,p_approval_hash);
    IF v_response->>'ok'='true' AND v_response->>'outcome'='presentation_updated' THEN
      v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
        (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
      UPDATE bar_local.customer_display_live_state
         SET source='live_basket',estimated=true,sale_id=NULL,subtotal=NULL,discount_total=NULL,
             tax_total=NULL,tip_total=NULL,total=NULL,cash_received=NULL,change_due=NULL,message=NULL
       WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND device_id=v_ctx.device_id;
    END IF;
    RETURN v_response;
  END IF;
  IF v_source<>'committed_sale' THEN
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',jsonb_build_object(
      'code','DISPLAY_SOURCE_INVALID','message','Choose a live preview or a committed sale identity.'));
  END IF;

  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.view');
  BEGIN
    IF jsonb_typeof(v_payload) IS DISTINCT FROM 'object'
       OR COALESCE(v_payload->>'sale_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
      PERFORM bar_local.raise_business('DISPLAY_SOURCE_INVALID','A committed receipt identity is required before showing sale totals.');
    END IF;
    v_sale_id:=(v_payload->>'sale_id')::uuid;
    IF COALESCE(length(v_table),0)>120 OR COALESCE(length(v_staff),0)>120
       OR COALESCE(v_table,'') ~ '[[:cntrl:]]' OR COALESCE(v_staff,'') ~ '[[:cntrl:]]' THEN
      PERFORM bar_local.raise_business('DISPLAY_ITEMS_INVALID','The display table or staff label is not valid.');
    END IF;
    SELECT * INTO v_sale FROM bar_local.sales
     WHERE id=v_sale_id AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND status='completed';
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('DISPLAY_SOURCE_INVALID','That sale is not a completed receipt in this local outlet. No totals were shown.');
    END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'item_name',l.name_snapshot,'quantity',l.quantity,'unit_price',l.unit_price,
        'modifiers',COALESCE(l.modifier_snapshot,'[]'::jsonb),'item_notes',l.notes
      ) ORDER BY l.line_number),'[]'::jsonb)
      INTO v_items FROM bar_local.sale_lines l WHERE l.sale_id=v_sale.id;
    SELECT CASE WHEN count(*) FILTER (WHERE t.method='cash')>0
                  THEN COALESCE(sum(t.tendered) FILTER (WHERE t.method='cash'),0)::numeric(14,2) END,
           CASE WHEN count(*) FILTER (WHERE t.method='cash')>0
                  THEN COALESCE(sum(t.change_amount) FILTER (WHERE t.method='cash'),0)::numeric(14,2) END
      INTO v_cash_received,v_change_due FROM bar_local.sale_tenders t WHERE t.sale_id=v_sale.id;

    INSERT INTO bar_local.customer_display_live_state (
      business_id,outlet_id,device_id,display_id,source,estimated,sale_id,table_name,staff_name,items,
      subtotal,discount_total,tax_total,tip_total,total,cash_received,change_due,message,updated_at
    ) VALUES (
      v_ctx.business_id,v_ctx.outlet_id,v_ctx.device_id,gen_random_uuid(),'committed_sale',false,v_sale.id,
      v_table,v_staff,v_items,v_sale.subtotal,v_sale.discount,v_sale.tax,v_sale.tip,v_sale.total,
      v_cash_received,v_change_due,CASE WHEN COALESCE(v_change_due,0)>0 THEN 'Please take your change.' END,clock_timestamp()
    )
    ON CONFLICT (business_id,outlet_id,device_id) DO UPDATE SET
      display_id=EXCLUDED.display_id,source=EXCLUDED.source,estimated=false,sale_id=EXCLUDED.sale_id,
      table_name=EXCLUDED.table_name,staff_name=EXCLUDED.staff_name,items=EXCLUDED.items,
      subtotal=EXCLUDED.subtotal,discount_total=EXCLUDED.discount_total,tax_total=EXCLUDED.tax_total,
      tip_total=EXCLUDED.tip_total,total=EXCLUDED.total,cash_received=EXCLUDED.cash_received,
      change_due=EXCLUDED.change_due,message=EXCLUDED.message,updated_at=EXCLUDED.updated_at
    RETURNING display_id,updated_at INTO v_display_id,v_updated_at;

    v_result:=jsonb_build_object('authority_id',(p_envelope->>'authority_id')::uuid,
      'authority_epoch',(p_envelope->>'authority_epoch')::bigint,
      'business_id',v_ctx.business_id,'outlet_id',v_ctx.outlet_id,
      'device_id',v_ctx.device_id,'display_id',v_display_id,'sale_id',v_sale.id,
      'updated_at',to_char(v_updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
    RETURN jsonb_build_object('ok',true,'outcome','presentation_updated','result',v_result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=jsonb_build_object('code',v_code,'message',v_message,'retry_same_operation',false,'requires_manager',false);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_customer_display_write(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_customer_display_write(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_customer_display_write(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_customer_display_write(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_customer_display_write(text,uuid,jsonb,text,text) TO bar_local_runtime;

-- Prefer the newest row for this device. Historical operation-backed display
-- snapshots remain readable, but all new previews and committed-receipt
-- projections use the bounded presentation row above.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_receipt_isolation;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_receipt_isolation(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_outlet uuid;
  v_device uuid;
  v_watermark bigint;
  v_data jsonb;
BEGIN
  IF p_query IS DISTINCT FROM 'pos.customer_display' THEN
    RETURN bar_local.query_dispatch_before_receipt_isolation(
      p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  v_ctx:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.view');
  v_outlet:=bar_local.query_outlet(v_ctx,COALESCE(p_filters,'{}'::jsonb));
  v_device:=COALESCE(NULLIF(p_filters->>'device_id','')::uuid,v_ctx.device_id);
  IF v_device<>v_ctx.device_id THEN
    PERFORM bar_local.raise_business('DEVICE_SCOPE_MISMATCH','A display may only read its own device snapshot.');
  END IF;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  SELECT jsonb_build_object('id',feed.display_id,'source',feed.source,'estimated',feed.estimated,
      'table_name',feed.table_name,'staff_name',feed.staff_name,'items',feed.items,
      'subtotal',CASE WHEN feed.subtotal IS NULL THEN NULL ELSE feed.subtotal::text END,
      'discount_total',CASE WHEN feed.discount_total IS NULL THEN NULL ELSE feed.discount_total::text END,
      'tax_total',CASE WHEN feed.tax_total IS NULL THEN NULL ELSE feed.tax_total::text END,
      'tip_total',CASE WHEN feed.tip_total IS NULL THEN NULL ELSE feed.tip_total::text END,
      'total',CASE WHEN feed.total IS NULL THEN NULL ELSE feed.total::text END,
      'cash_received',CASE WHEN feed.cash_received IS NULL THEN NULL ELSE feed.cash_received::text END,
      'change_due',CASE WHEN feed.change_due IS NULL THEN NULL ELSE feed.change_due::text END,
      'message',feed.message,'sale_id',feed.sale_id,
      'created_at',to_char(feed.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    INTO v_data
    FROM (
      SELECT s.id AS display_id,s.source,s.estimated,s.table_name,s.staff_name,s.items,s.subtotal,
        s.discount_total,s.tax_total,s.tip_total,s.total,s.cash_received,s.change_due,s.message,s.sale_id,
        s.created_at,CASE WHEN s.source='committed_sale' THEN 2 ELSE 0 END AS priority
        FROM bar_local.customer_display_snapshots s
       WHERE s.business_id=v_ctx.business_id AND s.outlet_id=v_outlet AND s.device_id=v_device
      UNION ALL
      SELECT l.display_id,l.source,l.estimated,l.table_name,l.staff_name,l.items,l.subtotal,
        l.discount_total,l.tax_total,l.tip_total,l.total,l.cash_received,l.change_due,l.message,l.sale_id,
        l.updated_at,CASE WHEN l.source='committed_sale' THEN 2 ELSE 1 END AS priority
        FROM bar_local.customer_display_live_state l
       WHERE l.business_id=v_ctx.business_id AND l.outlet_id=v_outlet AND l.device_id=v_device
    ) feed
   ORDER BY feed.created_at DESC,feed.priority DESC,feed.display_id DESC LIMIT 1;
  RETURN jsonb_build_object('data',COALESCE(v_data,'null'::jsonb),
    'pagination',jsonb_build_object('next_cursor',NULL,'has_more',false),
    'snapshot_watermark',COALESCE(v_watermark,0),
    'scope',jsonb_build_object('business_id',v_ctx.business_id,'outlet_id',v_outlet,
      'actor_staff_id',v_ctx.staff_id,'role',v_ctx.role,'device_id',v_device),
    'as_of',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'complete',true,'unavailable','[]'::jsonb);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) SECURITY DEFINER;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
