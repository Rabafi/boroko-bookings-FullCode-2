-- A reversal is a new, independently approved price revision. The original
-- operation and receipt remain immutable. The unique link prevents a second
-- reversal even when two tills submit different operation IDs concurrently.
CREATE TABLE bar_local.catalogue_price_reversals (
  source_operation_id uuid PRIMARY KEY REFERENCES bar_local.operations(operation_id),
  reversal_operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  business_id uuid NOT NULL,
  outlet_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON bar_local.catalogue_price_reversals FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.catalogue_price_reversal_data(
  c bar_local.session_context, aid uuid, source_id uuid
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE src bar_local.operations%ROWTYPE; original jsonb; applied jsonb; p bar_local.products%ROWTYPE;
  rows jsonb:='[]'::jsonb; tax_version integer; inclusive boolean; hash text; day date:=bar_local.current_business_date();
BEGIN
  SELECT * INTO src FROM bar_local.operations WHERE operation_id=source_id
    AND authority_id=aid AND business_id=c.business_id AND outlet_id=c.outlet_id
    AND command='catalogue.price.batch' AND status='committed';
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The original committed price batch was not found in this outlet.');
  END IF;
  IF EXISTS (SELECT 1 FROM bar_local.catalogue_price_reversals WHERE source_operation_id=source_id) THEN
    PERFORM bar_local.raise_business('STALE_VERSION','This price batch has already been reversed.');
  END IF;
  IF jsonb_typeof(src.payload->'rows') IS DISTINCT FROM 'array'
     OR jsonb_typeof(src.result->'rows') IS DISTINCT FROM 'array' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The original price evidence is incomplete.');
  END IF;
  IF jsonb_array_length(src.payload->'rows') NOT BETWEEN 1 AND 200
    OR jsonb_array_length(src.payload->'rows')<>jsonb_array_length(src.result->'rows')
    OR (SELECT count(*)<>count(DISTINCT value->>'product_id') FROM jsonb_array_elements(src.payload->'rows')) THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The original price evidence is incomplete.');
  END IF;
  FOR original IN SELECT value FROM jsonb_array_elements(src.payload->'rows') ORDER BY value->>'product_id' LOOP
    SELECT value INTO applied FROM jsonb_array_elements(src.result->'rows')
      WHERE value->>'product_id'=original->>'product_id';
    IF NOT FOUND OR (applied->>'version')::integer IS DISTINCT FROM (original->>'expected_version')::integer+1
       OR (applied->>'price')::numeric IS DISTINCT FROM (original->>'new_price')::numeric
       OR (original->>'old_price')::numeric IS NULL OR (original->>'old_price')::numeric<=0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','The original price cannot be safely restored.');
    END IF;
    SELECT * INTO p FROM bar_local.products WHERE business_id=c.business_id AND id=(original->>'product_id')::uuid;
    IF NOT FOUND OR NOT p.active OR NOT p.sellable OR p.version IS DISTINCT FROM (applied->>'version')::integer
       OR p.price IS DISTINCT FROM (applied->>'price')::numeric THEN
      PERFORM bar_local.raise_business('STALE_VERSION','A product changed after the original batch. Review a new price adjustment.');
    END IF;
    rows:=rows||jsonb_build_array(jsonb_build_object('product_id',p.id,'name',p.name,'expected_version',p.version,
      'old_price',p.price::text,'new_price',original->>'old_price'));
  END LOOP;
  SELECT (value#>>'{}')::boolean,version INTO inclusive,tax_version FROM bar_local.settings WHERE key='tax_inclusive';
  IF inclusive IS NULL OR tax_version IS NULL THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The current tax basis could not be verified.');
  END IF;
  hash:=encode(sha256(convert_to(jsonb_build_object('source_operation_id',source_id,'source_hash',src.payload_hash,
    'authority_id',aid,'business_id',c.business_id,'outlet_id',c.outlet_id,'actor_staff_id',c.staff_id,
    'device_id',c.device_id,'effective_date',day,'tax_inclusive',inclusive,'tax_version',tax_version,'rows',rows)::text,'UTF8')),'hex');
  RETURN jsonb_build_object('source_operation_id',source_id,'effective_date',day,'scope','business_wide',
    'tax_basis',CASE WHEN inclusive THEN 'inclusive' ELSE 'exclusive' END,'tax_version',tax_version,
    'preview_hash',hash,'rows',rows);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.catalogue_price_reversal_data(bar_local.session_context,uuid,uuid) FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.cmd_catalogue_price_reverse(t text,d uuid,e jsonb,h text,a text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; cl record; seq record; p jsonb:=e->'payload'; data jsonb; row jsonb;
  source_id uuid; before_rows jsonb:='[]'::jsonb; after_rows jsonb:='[]'::jsonb; result jsonb; receipt jsonb;
  err jsonb; code text; message text;
BEGIN
  c:=bar_local.current_session(t,d,(e->>'authority_id')::uuid,(e->>'authority_epoch')::bigint,
    (e->>'business_id')::uuid,(e->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'pos.menu_manage');
  IF c.role<>'owner' THEN PERFORM bar_local.raise_business('ENTITLEMENT_DENIED','Only the owner can reverse business-wide prices.'); END IF;
  SELECT * INTO cl FROM bar_local.claim_operation(c,e,h);
  IF cl.replayed THEN
    IF cl.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',cl.receipt,'result',cl.result); END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',cl.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  BEGIN
    IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR
       EXISTS (SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('source_operation_id','preview_hash','reason','approval_id'))
       OR COALESCE(p->>'preview_hash','') !~ '^[0-9a-f]{64}$'
       OR length(btrim(COALESCE(p->>'reason',''))) NOT BETWEEN 1 AND 500 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Use the reviewed original batch and enter a reason.');
    END IF;
    source_id:=(p->>'source_operation_id')::uuid;
    -- Serialize distinct reversal IDs for the same source, then lock all
    -- affected products in stable order before rechecking the preview.
    PERFORM 1 FROM bar_local.operations WHERE operation_id=source_id AND business_id=c.business_id
      AND outlet_id=c.outlet_id AND authority_id=(e->>'authority_id')::uuid AND command='catalogue.price.batch'
      AND status='committed' FOR UPDATE;
    IF NOT FOUND THEN PERFORM bar_local.raise_business('VALIDATION_FAILED','The original committed price batch was not found in this outlet.'); END IF;
    PERFORM 1 FROM bar_local.settings WHERE key='tax_inclusive' FOR SHARE;
    PERFORM 1 FROM bar_local.products WHERE business_id=c.business_id AND id IN (
      SELECT (r->>'product_id')::uuid FROM bar_local.operations s, jsonb_array_elements(s.payload->'rows') r
      WHERE s.operation_id=source_id) ORDER BY id FOR UPDATE;
    data:=bar_local.catalogue_price_reversal_data(c,(e->>'authority_id')::uuid,source_id);
    IF p->>'preview_hash' IS DISTINCT FROM data->>'preview_hash' THEN
      PERFORM bar_local.raise_business('STALE_VERSION','The price reversal preview changed. Refresh and review it again.');
    END IF;
    PERFORM bar_local.consume_approval((p->>'approval_id')::uuid,a,'pos.discount',c.business_id,c.outlet_id,c.staff_id);
    FOR row IN SELECT value FROM jsonb_array_elements(data->'rows') LOOP
      UPDATE bar_local.products SET price=(row->>'new_price')::numeric,version=version+1,updated_at=now()
        WHERE business_id=c.business_id AND id=(row->>'product_id')::uuid;
      before_rows:=before_rows||jsonb_build_array(jsonb_build_object('product_id',row->>'product_id',
        'price',row->>'old_price','version',row->'expected_version'));
      after_rows:=after_rows||jsonb_build_array(jsonb_build_object('product_id',row->>'product_id',
        'price',row->>'new_price','version',(row->>'expected_version')::integer+1));
    END LOOP;
    INSERT INTO bar_local.catalogue_price_reversals(source_operation_id,reversal_operation_id,business_id,outlet_id)
      VALUES(source_id,(e->>'operation_id')::uuid,c.business_id,c.outlet_id);
    UPDATE bar_local.authority SET catalogue_version=catalogue_version+1 WHERE singleton;
    result:=jsonb_build_object('source_operation_id',source_id,'effective_date',data->>'effective_date',
      'rows',after_rows,'reason',btrim(p->>'reason'));
    PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,'catalogue.price.reverse',
      (e->>'operation_id')::uuid,before_rows,result);
    receipt:=bar_local.finish_committed((e->>'operation_id')::uuid,seq.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type','catalogue.price.reverse','payload',result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',receipt,'result',result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
    err:=bar_local.record_refusal((e->>'operation_id')::uuid,code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  WHEN invalid_text_representation OR numeric_value_out_of_range OR check_violation THEN
    err:=bar_local.record_refusal((e->>'operation_id')::uuid,'VALIDATION_FAILED','Invalid price reversal. Refresh and review.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.cmd_catalogue_price_reverse(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_catalogue_price_reverse(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES ('cmd_catalogue_price_reverse') ON CONFLICT DO NOTHING;

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_price_reversal;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_price_reversal(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(t text,d uuid,aid uuid,epoch bigint,q text,f jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; data jsonb; watermark bigint;
BEGIN
  IF q IS DISTINCT FROM 'catalogue.price_reversal_preview' THEN
    RETURN bar_local.query_dispatch_before_price_reversal(t,d,aid,epoch,q,f);
  END IF;
  c:=bar_local.query_session(t,d,aid,epoch);
  PERFORM bar_local.assert_capability(c.capabilities,'pos.menu_manage');
  IF c.role<>'owner' THEN PERFORM bar_local.raise_business('ENTITLEMENT_DENIED','Only the owner can review business-wide price reversals.'); END IF;
  data:=bar_local.catalogue_price_reversal_data(c,aid,(f->>'source_operation_id')::uuid);
  SELECT commit_sequence INTO watermark FROM bar_local.authority_counter WHERE singleton;
  RETURN jsonb_build_object('data',data,'pagination',jsonb_build_object('has_more',false,'next_cursor',NULL),
    'snapshot_watermark',COALESCE(watermark,0),'scope',jsonb_build_object('business_id',c.business_id,
      'outlet_id',c.outlet_id,'device_id',c.device_id,'actor_staff_id',c.staff_id,'role',c.role),
    'complete',true,'unavailable','[]'::jsonb,'as_of',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
