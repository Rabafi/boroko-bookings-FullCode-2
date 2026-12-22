-- Prices are shared by the business. Preview and apply use the same calculation,
-- with the tax setting and every product revision checked again on commit.
CREATE FUNCTION bar_local.catalogue_price_preview_rows(b uuid, ids jsonb, method text, amount numeric)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE data jsonb;
BEGIN
  SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id',i.id,'name',p.name,'version',p.version,
    'old_price',p.price::text,'new_price',CASE WHEN p.id IS NOT NULL THEN round(CASE WHEN method='fixed' THEN p.price+amount ELSE p.price*(1+amount/100) END,2)::text END,
    'tax_rate',p.tax_rate::text,'unit_cost',CASE WHEN NOT EXISTS (SELECT 1 FROM bar_local.product_recipes r WHERE r.business_id=b AND r.product_id=p.id)
      THEN ((CASE WHEN l.stock_product_id IS NOT NULL THEN s.unit_cost ELSE p.unit_cost END)*COALESCE(l.depletion_qty,1))::text END,
    'excluded',CASE WHEN p.id IS NULL THEN 'Unavailable in this business' WHEN NOT p.active OR NOT p.sellable THEN 'Archived or not sellable'
      WHEN round(CASE WHEN method='fixed' THEN p.price+amount ELSE p.price*(1+amount/100) END,2)<=0 THEN 'New price must be positive' END,
    'pack_variants',COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id',v.pack_product_id,'pack_size',v.pack_size,'price',vp.price::text) ORDER BY v.pack_size)
      FROM bar_local.bar_product_packs v JOIN bar_local.products vp ON vp.id=v.pack_product_id AND vp.business_id=b
      WHERE v.business_id=b AND v.menu_product_id=p.id),'[]'::jsonb)) ORDER BY i.id),'[]'::jsonb) INTO data
  FROM (SELECT value::uuid AS id FROM jsonb_array_elements_text(ids)) i
  LEFT JOIN bar_local.products p ON p.id=i.id AND p.business_id=b
  LEFT JOIN bar_local.bar_product_stock_links l ON l.business_id=b AND l.menu_product_id=p.id
  LEFT JOIN bar_local.products s ON s.id=l.stock_product_id AND s.business_id=b;
  RETURN data;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.catalogue_price_preview_rows(uuid,jsonb,text,numeric) FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.catalogue_price_preview_hash(rows jsonb, request jsonb, tax_version integer)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT encode(sha256(convert_to(jsonb_build_object('rows',rows,'ids',request->'ids','method',request->>'method',
    'amount',request->>'amount','effective_date',request->>'effective_date','tax_basis',request->>'tax_basis',
    'rounding',request->>'rounding','tax_version',tax_version)::text,'UTF8')),'hex')
$$;
REVOKE ALL ON FUNCTION bar_local.catalogue_price_preview_hash(jsonb,jsonb,integer) FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.check_catalogue_price_request(p jsonb, tax_inclusive boolean, tax_version integer)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF jsonb_typeof(p->'ids') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'ids') NOT BETWEEN 1 AND 200
    OR (SELECT count(*)<>count(DISTINCT value) FROM jsonb_array_elements_text(p->'ids'))
    OR p->>'method' NOT IN ('fixed','percent') OR p->>'method' IS NULL
    OR COALESCE(p->>'amount','') !~ '^-?(0|[1-9][0-9]{0,5})(\.[0-9]{1,4})?$'
    OR (p->>'amount')::numeric=0 OR abs((p->>'amount')::numeric)>100000
    OR (p->>'method'='percent' AND (p->>'amount')::numeric<=-100)
    OR p->>'effective_date' IS DISTINCT FROM bar_local.current_business_date()::text
    OR p->>'tax_basis' IS DISTINCT FROM (CASE WHEN tax_inclusive THEN 'inclusive' ELSE 'exclusive' END)
    OR p->>'rounding' IS DISTINCT FROM 'half_up' OR tax_inclusive IS NULL OR tax_version IS NULL THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Use a valid price change for the current business date and configured tax basis.');
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.check_catalogue_price_request(jsonb,boolean,integer) FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.cmd_catalogue_price_batch(t text,d uuid,e jsonb,h text,a text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; cl record; seq record; p jsonb:=e->'payload'; rows jsonb; row jsonb; before_rows jsonb:='[]'::jsonb;
  after_rows jsonb:='[]'::jsonb; inclusive boolean; tax_version integer; receipt jsonb; result jsonb; err jsonb; code text; message text;
BEGIN
  c:=bar_local.current_session(t,d,(e->>'authority_id')::uuid,(e->>'authority_epoch')::bigint,(e->>'business_id')::uuid,(e->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'pos.menu_manage');
  IF c.role<>'owner' THEN PERFORM bar_local.raise_business('ENTITLEMENT_DENIED','Only the owner can change business-wide prices.'); END IF;
  SELECT * INTO cl FROM bar_local.claim_operation(c,e,h);
  IF cl.replayed THEN
    IF cl.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',cl.receipt,'result',cl.result); END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',cl.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  BEGIN
    SELECT (value#>>'{}')::boolean,version INTO inclusive,tax_version FROM bar_local.settings WHERE key='tax_inclusive' FOR SHARE;
    PERFORM bar_local.check_catalogue_price_request(p,inclusive,tax_version);
    IF (p->>'tax_version')::integer IS DISTINCT FROM tax_version OR jsonb_typeof(p->'rows') IS DISTINCT FROM 'array'
      OR jsonb_array_length(p->'rows')<>jsonb_array_length(p->'ids') OR length(btrim(COALESCE(p->>'reason',''))) NOT BETWEEN 1 AND 500 THEN
      PERFORM bar_local.raise_business('STALE_VERSION','The preview or tax settings changed. Refresh and review the batch.');
    END IF;
    PERFORM 1 FROM bar_local.products WHERE business_id=c.business_id AND (
      id IN (SELECT value::uuid FROM jsonb_array_elements_text(p->'ids')) OR
      id IN (SELECT stock_product_id FROM bar_local.bar_product_stock_links WHERE business_id=c.business_id AND menu_product_id IN (SELECT value::uuid FROM jsonb_array_elements_text(p->'ids'))) OR
      id IN (SELECT pack_product_id FROM bar_local.bar_product_packs WHERE business_id=c.business_id AND menu_product_id IN (SELECT value::uuid FROM jsonb_array_elements_text(p->'ids')))
    ) ORDER BY id FOR UPDATE;
    rows:=bar_local.catalogue_price_preview_rows(c.business_id,p->'ids',p->>'method',(p->>'amount')::numeric);
    IF p->>'preview_hash' IS DISTINCT FROM bar_local.catalogue_price_preview_hash(rows,p,tax_version) THEN
      PERFORM bar_local.raise_business('STALE_VERSION','The reviewed price, cost or pack context changed. Refresh the preview.');
    END IF;
    FOR row IN SELECT value FROM jsonb_array_elements(rows) LOOP
      IF row->>'excluded' IS NOT NULL OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p->'rows') x
        WHERE x->>'product_id'=row->>'product_id' AND (x->>'expected_version')::integer=(row->>'version')::integer
          AND (x->>'old_price')::numeric=(row->>'old_price')::numeric AND (x->>'new_price')::numeric=(row->>'new_price')::numeric) THEN
        PERFORM bar_local.raise_business('STALE_VERSION','A selected price or product changed. Nothing was applied. Refresh and review the batch.');
      END IF;
    END LOOP;
    PERFORM bar_local.consume_approval((p->>'approval_id')::uuid,a,'pos.discount',c.business_id,c.outlet_id,c.staff_id);
    FOR row IN SELECT value FROM jsonb_array_elements(rows) LOOP
      UPDATE bar_local.products SET price=(row->>'new_price')::numeric,version=version+1,updated_at=now()
        WHERE id=(row->>'product_id')::uuid AND business_id=c.business_id;
      before_rows:=before_rows||jsonb_build_array(jsonb_build_object('product_id',row->>'product_id','price',row->>'old_price','version',row->>'version'));
      after_rows:=after_rows||jsonb_build_array(jsonb_build_object('product_id',row->>'product_id','price',row->>'new_price','version',(row->>'version')::integer+1));
    END LOOP;
    UPDATE bar_local.authority SET catalogue_version=catalogue_version+1 WHERE singleton;
    result:=jsonb_build_object('rows',after_rows,'effective_date',p->>'effective_date','reason',p->>'reason');
    PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,'catalogue.price.batch',(e->>'operation_id')::uuid,
      before_rows,result);
    receipt:=bar_local.finish_committed((e->>'operation_id')::uuid,seq.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type','catalogue.price.batch','payload',result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',receipt,'result',result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
    err:=bar_local.record_refusal((e->>'operation_id')::uuid,code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  WHEN invalid_text_representation OR numeric_value_out_of_range OR check_violation THEN
    err:=bar_local.record_refusal((e->>'operation_id')::uuid,'VALIDATION_FAILED','Invalid price preview. Refresh and review.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.cmd_catalogue_price_batch(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_catalogue_price_batch(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES ('cmd_catalogue_price_batch') ON CONFLICT DO NOTHING;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_bulk_prices;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_bulk_prices(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(t text,d uuid,aid uuid,epoch bigint,q text,f jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; inclusive boolean; tax_version integer; data jsonb; watermark bigint;
BEGIN
  IF q IS DISTINCT FROM 'catalogue.price_preview' THEN RETURN bar_local.query_dispatch_before_bulk_prices(t,d,aid,epoch,q,f); END IF;
  c:=bar_local.query_session(t,d,aid,epoch); PERFORM bar_local.assert_capability(c.capabilities,'pos.menu_manage');
  IF c.role<>'owner' THEN PERFORM bar_local.raise_business('ENTITLEMENT_DENIED','Only the owner can review business-wide price changes.'); END IF;
  SELECT (value#>>'{}')::boolean,version INTO inclusive,tax_version FROM bar_local.settings WHERE key='tax_inclusive';
  IF f->>'effective_date' IS NULL THEN f:=jsonb_set(f,'{effective_date}',to_jsonb(bar_local.current_business_date()::text)); END IF;
  PERFORM bar_local.check_catalogue_price_request(f,inclusive,tax_version);
  data:=bar_local.catalogue_price_preview_rows(c.business_id,f->'ids',f->>'method',(f->>'amount')::numeric);
  SELECT commit_sequence INTO watermark FROM bar_local.authority_counter WHERE singleton;
  RETURN jsonb_build_object('data',jsonb_build_object('rows',data,'tax_version',tax_version,'tax_basis',f->>'tax_basis',
    'effective_date',f->>'effective_date','rounding','half_up','scope','business_wide',
    'preview_hash',bar_local.catalogue_price_preview_hash(data,f,tax_version)),'pagination',jsonb_build_object('has_more',false,'next_cursor',NULL),
    'snapshot_watermark',COALESCE(watermark,0),'scope',jsonb_build_object('business_id',c.business_id,'outlet_id',c.outlet_id,
      'device_id',c.device_id,'actor_staff_id',c.staff_id,'role',c.role),'complete',true,'unavailable','[]'::jsonb,
    'as_of',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
