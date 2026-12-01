-- Persist preferred suppliers per Bar outlet and tracked product. A preference
-- is operational purchasing metadata; the purchase order command remains the
-- financial/stock authority when goods are actually ordered and received.
CREATE TABLE bar_local.supplier_items (
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  product_id uuid NOT NULL REFERENCES bar_local.products(id),
  supplier_id uuid NOT NULL REFERENCES bar_local.suppliers(id),
  last_unit_cost numeric(14,4) CHECK (last_unit_cost IS NULL OR last_unit_cost >= 0),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  updated_by uuid NOT NULL REFERENCES bar_local.staff(id),
  created_operation_id uuid NOT NULL,
  updated_operation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id,outlet_id,product_id)
);
ALTER TABLE bar_local.supplier_items OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.supplier_items FROM PUBLIC,bar_local_runtime;
CREATE INDEX supplier_items_supplier_idx ON bar_local.supplier_items (business_id,outlet_id,supplier_id,product_id);

CREATE OR REPLACE FUNCTION bar_local.cmd_supplier_item_set(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb := p_envelope->'payload';
  v_product bar_local.products%ROWTYPE;
  v_supplier bar_local.suppliers%ROWTYPE;
  v_preference bar_local.supplier_items%ROWTYPE;
  v_before jsonb;
  v_result jsonb;
  v_version integer;
  v_code text;
  v_message text;
  v_error jsonb;
BEGIN
  v_ctx := bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'inventory.manage');
  PERFORM bar_local.assert_feature('inventory_advanced');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM bar_local.outlets o
      WHERE o.id=v_ctx.outlet_id AND o.business_id=v_ctx.business_id AND o.active) THEN
      PERFORM bar_local.raise_business('OUTLET_NOT_FOUND','The selected outlet is not active in this Bar business.');
    END IF;

    -- Lock the product first. This also serializes first-time inserts for the
    -- same outlet/product so a competing preference cannot race the version.
    SELECT * INTO v_product FROM bar_local.products
      WHERE id=(v_payload->>'product_id')::uuid AND business_id=v_ctx.business_id
      FOR UPDATE;
    IF NOT FOUND OR NOT v_product.track_stock OR NOT v_product.active THEN
      PERFORM bar_local.raise_business('PRODUCT_NOT_FOUND','Choose an active tracked stock product in this Bar business.');
    END IF;
    IF v_product.version<>(v_payload->>'expected_product_version')::integer THEN
      PERFORM bar_local.raise_business('PRODUCT_VERSION_CONFLICT','The stock product changed. Refresh suggestions and try again.');
    END IF;

    SELECT * INTO v_supplier FROM bar_local.suppliers
      WHERE id=(v_payload->>'supplier_id')::uuid AND business_id=v_ctx.business_id
      FOR UPDATE;
    IF NOT FOUND OR NOT v_supplier.active THEN
      PERFORM bar_local.raise_business('SUPPLIER_NOT_FOUND','Choose an active supplier in this Bar business.');
    END IF;
    IF v_supplier.version<>(v_payload->>'expected_supplier_version')::integer THEN
      PERFORM bar_local.raise_business('SUPPLIER_VERSION_CONFLICT','The supplier changed. Refresh the supplier list and try again.');
    END IF;

    SELECT * INTO v_preference FROM bar_local.supplier_items
      WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
        AND product_id=v_product.id
      FOR UPDATE;
    IF FOUND THEN
      IF NULLIF(v_payload->>'expected_version','') IS NULL
         OR v_preference.version<>(v_payload->>'expected_version')::integer THEN
        PERFORM bar_local.raise_business('PRODUCT_VERSION_CONFLICT','The preferred supplier changed. Refresh suggestions and try again.');
      END IF;
      v_before := to_jsonb(v_preference);
      UPDATE bar_local.supplier_items
         SET supplier_id=v_supplier.id,
             last_unit_cost=NULLIF(v_payload->>'unit_cost','')::numeric,
             version=version+1,updated_by=v_ctx.staff_id,
             updated_operation_id=(p_envelope->>'operation_id')::uuid,updated_at=now()
       WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_product.id
       RETURNING version INTO v_version;
    ELSE
      IF NULLIF(v_payload->>'expected_version','') IS NOT NULL THEN
        PERFORM bar_local.raise_business('PRODUCT_VERSION_CONFLICT','The preferred supplier changed. Refresh suggestions and try again.');
      END IF;
      INSERT INTO bar_local.supplier_items
        (business_id,outlet_id,product_id,supplier_id,last_unit_cost,version,created_by,updated_by,created_operation_id,updated_operation_id)
      VALUES
        (v_ctx.business_id,v_ctx.outlet_id,v_product.id,v_supplier.id,
         NULLIF(v_payload->>'unit_cost','')::numeric,1,v_ctx.staff_id,v_ctx.staff_id,
         (p_envelope->>'operation_id')::uuid,(p_envelope->>'operation_id')::uuid)
      RETURNING version INTO v_version;
      v_before := NULL;
    END IF;

    v_result := jsonb_build_object(
      'product_id',v_product.id,'supplier_id',v_supplier.id,'supplier_name',v_supplier.name,
      'supplier_active',v_supplier.active,'product_version',v_product.version,
      'supplier_version',v_supplier.version,'version',v_version,
      'last_unit_cost',NULLIF(v_payload->>'unit_cost','')::numeric
    );
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'supplier_item.set',(p_envelope->>'operation_id')::uuid,v_before,v_result);
    v_result := bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,
      v_result,v_result,jsonb_build_array(jsonb_build_object('event_type','supplier_item.set','payload',v_result)),
      bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_result,'result',v_result);
  EXCEPTION
    WHEN unique_violation THEN
      v_code := 'PRODUCT_VERSION_CONFLICT';
      v_message := 'The preferred supplier changed concurrently. Refresh suggestions and try again.';
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
      RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
    WHEN SQLSTATE 'BL001' THEN
      GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
      v_error := bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
      RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_supplier_item_set(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_supplier_item_set(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_supplier_item_set(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES ('cmd_supplier_item_set') ON CONFLICT DO NOTHING;

-- Add the preference read on the current query dispatcher; all other query
-- contracts continue through the prior chain, including the 0123 frozen-cost
-- variance reports.
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_supplier_items;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_supplier_items(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  c bar_local.session_context;
  v_outlet uuid;
  v_limit integer;
  v_data jsonb := '[]'::jsonb;
  v_more boolean := false;
  v_next text;
  v_watermark bigint;
  v_scope jsonb;
  v_as_of text;
  v_cursor text;
BEGIN
  IF p_query<>'supplier_items.list' THEN
    RETURN bar_local.query_dispatch_before_supplier_items(
      p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;

  c := bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_feature('inventory_advanced');
  PERFORM bar_local.assert_capability(c.capabilities,'inventory.view');
  v_outlet := bar_local.query_outlet(c,COALESCE(p_filters,'{}'::jsonb));
  v_limit := bar_local.query_limit(COALESCE(p_filters,'{}'::jsonb),200,200);
  v_cursor := NULLIF(p_filters->>'cursor','');
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of := to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope := jsonb_build_object('business_id',c.business_id,'outlet_id',v_outlet,
    'actor_staff_id',c.staff_id,'role',c.role,'device_id',c.device_id);

  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.product_id),'[]'::jsonb) INTO v_data
  FROM (
    SELECT si.product_id::text AS cursor_key,si.product_id,si.supplier_id,s.name AS supplier_name,
      s.active AS supplier_active,si.last_unit_cost::text AS last_unit_cost,
      si.version,p.version AS product_version,s.version AS supplier_version
    FROM bar_local.supplier_items si
    JOIN bar_local.products p ON p.id=si.product_id AND p.business_id=si.business_id
    JOIN bar_local.suppliers s ON s.id=si.supplier_id AND s.business_id=si.business_id
    WHERE si.business_id=c.business_id AND si.outlet_id=v_outlet
      AND (v_cursor IS NULL OR si.product_id::text>v_cursor)
    ORDER BY si.product_id LIMIT v_limit+1
  ) x;

  IF jsonb_array_length(v_data)>v_limit THEN
    v_data:=v_data-v_limit;v_more:=true;v_next:=v_data->-1->>'product_id';
  END IF;
  RETURN jsonb_build_object('data',v_data,'pagination',jsonb_build_object('has_more',v_more,'next_cursor',v_next),
    'snapshot_watermark',COALESCE(v_watermark,0),'scope',v_scope,'as_of',v_as_of,'complete',true,'unavailable','[]'::jsonb);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
