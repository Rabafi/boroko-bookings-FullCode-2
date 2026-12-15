-- Post the frozen inventory cost of a complimentary sale through the existing
-- General Ledger workflow. Never infer account codes or estimate stock cost.

ALTER TABLE bar_local.pos_gl_mappings
  DROP CONSTRAINT IF EXISTS pos_gl_mappings_mapping_type_check;
ALTER TABLE bar_local.pos_gl_mappings
  ADD CONSTRAINT pos_gl_mappings_mapping_type_check
  CHECK (mapping_type IN ('category','tender','discount','tax','tips','comp_cost'));

ALTER FUNCTION bar_local.cmd_accounting_pos_mapping_upsert(text,uuid,jsonb,text,text)
  RENAME TO cmd_accounting_pos_mapping_upsert_before_comp_cost;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_pos_mapping_upsert_before_comp_cost(text,uuid,jsonb,text,text)
  FROM PUBLIC,bar_local_runtime;

-- Keep all existing POS mapping semantics. The new mapping type accepts only
-- two explicit source keys and enforces the account type in the service.
CREATE FUNCTION bar_local.cmd_accounting_pos_mapping_upsert(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_payload jsonb:=p_envelope->'payload';
  v_type text:=v_payload->>'mapping_type';
  v_key text:=lower(btrim(COALESCE(v_payload->>'source_key','')));
  v_code text:=btrim(COALESCE(v_payload->>'account_code',''));
  v_active boolean:=COALESCE((v_payload->>'active')::boolean,true);
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_existing bar_local.pos_gl_mappings%ROWTYPE;
  v_account_type text;
  v_expected_type text;
  v_expected_version integer;
  v_mapping jsonb;
  v_before jsonb;
  v_result jsonb;
  v_error jsonb;
  v_code_error text;
  v_message text;
BEGIN
  IF v_type IS DISTINCT FROM 'comp_cost' THEN
    RETURN bar_local.cmd_accounting_pos_mapping_upsert_before_comp_cost(
      p_token_hash,p_device_id,p_envelope,p_payload_hash,p_approval_hash);
  END IF;
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'accounting.manage');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,
        'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF jsonb_typeof(v_payload) IS DISTINCT FROM 'object'
       OR v_key NOT IN ('cogs','inventory') OR v_code=''
       OR length(v_code)>32 OR v_code !~ '^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED',
        'Choose comp cost mapping key cogs or inventory and an active local chart account.');
    END IF;
    v_expected_type:=CASE v_key WHEN 'cogs' THEN 'expense' WHEN 'inventory' THEN 'asset' END;
    SELECT type INTO v_account_type FROM bar_local.accounting_accounts
     WHERE code=v_code AND active FOR SHARE;
    IF NOT FOUND OR v_account_type IS DISTINCT FROM v_expected_type THEN
      PERFORM bar_local.raise_business('SOURCE_POSTING_ACCOUNT_MISSING',
        CASE v_key WHEN 'cogs' THEN 'Comp COGS must map to an active expense account.'
          ELSE 'Comp inventory must map to an active asset account.' END);
    END IF;
    SELECT * INTO v_existing FROM bar_local.pos_gl_mappings
     WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
       AND mapping_type='comp_cost' AND lower(source_key)=v_key FOR UPDATE;
    IF FOUND THEN
      IF COALESCE(v_payload->>'expected_version','') !~ '^[1-9][0-9]{0,8}$' THEN
        PERFORM bar_local.raise_business('POS_MAPPING_VERSION_CONFLICT',
          'This comp cost mapping changed on another till. Refresh before saving again.');
      END IF;
      v_expected_version:=(v_payload->>'expected_version')::integer;
      IF v_existing.version IS DISTINCT FROM v_expected_version THEN
        PERFORM bar_local.raise_business('POS_MAPPING_VERSION_CONFLICT',
          'This comp cost mapping changed on another till. Refresh before saving again.');
      END IF;
      v_before:=to_jsonb(v_existing);
      UPDATE bar_local.pos_gl_mappings
         SET account_code=v_code,active=v_active,version=version+1,
             updated_by=v_ctx.staff_id,updated_operation_id=(p_envelope->>'operation_id')::uuid,updated_at=now()
       WHERE id=v_existing.id RETURNING to_jsonb(pos_gl_mappings.*) INTO v_mapping;
    ELSE
      IF NULLIF(v_payload->>'expected_version','') IS NOT NULL THEN
        PERFORM bar_local.raise_business('POS_MAPPING_VERSION_CONFLICT',
          'No comp cost mapping exists for that version. Refresh before saving again.');
      END IF;
      INSERT INTO bar_local.pos_gl_mappings(business_id,outlet_id,mapping_type,source_key,
        account_code,active,created_by,create_operation_id)
      VALUES(v_ctx.business_id,v_ctx.outlet_id,'comp_cost',v_key,v_code,v_active,
        v_ctx.staff_id,(p_envelope->>'operation_id')::uuid)
      RETURNING to_jsonb(pos_gl_mappings.*) INTO v_mapping;
      v_before:=NULL;
    END IF;
    v_result:=jsonb_build_object('id',v_mapping->>'id','mapping_type','comp_cost','source_key',v_key,
      'account_code',v_code,'active',v_active,'version',v_mapping->>'version');
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'accounting.pos_mapping.upsert',(p_envelope->>'operation_id')::uuid,v_before,v_result);
    v_result:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,
      v_result,v_result,jsonb_build_array(jsonb_build_object('event_type','accounting.pos_mapping.upsert','payload',v_result)),
      bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_result,'result',v_result);
  EXCEPTION WHEN unique_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'DUPLICATE_RECORD',
      'A comp cost mapping with this source key already exists.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code_error=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code_error,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_pos_mapping_upsert(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_pos_mapping_upsert(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_pos_mapping_upsert(text,uuid,jsonb,text,text) TO bar_local_runtime;

CREATE FUNCTION bar_local.comp_cost_mapping_account(
  p_business_id uuid,p_outlet_id uuid,p_source_key text,p_expected_type text
) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_code text;
  v_type text;
BEGIN
  SELECT m.account_code,a.type INTO v_code,v_type
    FROM bar_local.pos_gl_mappings m
    JOIN bar_local.accounting_accounts a ON a.code=m.account_code
   WHERE m.business_id=p_business_id AND m.outlet_id=p_outlet_id
     AND m.mapping_type='comp_cost' AND lower(m.source_key)=lower(p_source_key)
     AND m.active AND a.active
   FOR SHARE OF m,a;
  IF NOT FOUND OR v_type IS DISTINCT FROM p_expected_type THEN
    PERFORM bar_local.raise_business('SOURCE_POSTING_ACCOUNT_MISSING',
      CASE p_source_key WHEN 'cogs' THEN 'Map comp COGS to an active expense account in the original General Ledger before posting.'
        ELSE 'Map comp inventory to an active asset account in the original General Ledger before posting.' END);
  END IF;
  RETURN v_code;
END;
$$;
ALTER FUNCTION bar_local.comp_cost_mapping_account(uuid,uuid,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.comp_cost_mapping_account(uuid,uuid,text,text) FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.cmd_accounting_pos_comp_cost_post(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_claim record;
  v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_sale bar_local.sales%ROWTYPE;
  v_comp bar_local.sale_comps%ROWTYPE;
  v_line bar_local.sale_lines%ROWTYPE;
  v_approval bar_local.approvals%ROWTYPE;
  v_sale_id uuid;
  v_period text;
  v_movement_count integer;
  v_raw_movement_count integer;
  v_unpriced_count integer;
  v_positive_count integer;
  v_movement_total numeric(18,6);
  v_cost numeric(14,2);
  v_cost_basis text;
  v_cogs_account text;
  v_inventory_account text;
  v_entry uuid;
  v_posting jsonb;
  v_error jsonb;
  v_code text;
  v_message text;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'accounting.manage');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,
        'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    IF jsonb_typeof(v_payload) IS DISTINCT FROM 'object'
       OR EXISTS(SELECT 1 FROM jsonb_object_keys(v_payload) supplied(key) WHERE key<>'sale_id')
       OR COALESCE(v_payload->>'sale_id','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Select one saved complimentary sale from the current local outlet.');
    END IF;
    v_sale_id:=(v_payload->>'sale_id')::uuid;
    SELECT * INTO v_sale FROM bar_local.sales
     WHERE id=v_sale_id AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND OR v_sale.status<>'completed' OR v_sale.total<>0 OR v_sale.subtotal<>0
       OR v_sale.tax<>0 OR v_sale.tip<>0 OR v_sale.original_sale_id IS NOT NULL THEN
      PERFORM bar_local.raise_business('POS_ORDER_NOT_FOUND','The completed zero-tender comp sale was not found in this outlet.');
    END IF;
    SELECT * INTO v_comp FROM bar_local.sale_comps
     WHERE sale_id=v_sale.id AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id FOR SHARE;
    IF NOT FOUND OR v_comp.operation_id<>v_sale.operation_id OR v_comp.actor_staff_id<>v_sale.actor_staff_id
       OR v_comp.approved_by_staff_id=v_comp.actor_staff_id OR NOT v_comp.tax_removed THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE','The saved comp authorization or scope is incomplete. No COGS journal was posted.');
    END IF;
    SELECT * INTO v_line FROM bar_local.sale_lines
     WHERE id=v_comp.sale_line_id AND sale_id=v_sale.id AND operation_id=v_sale.operation_id
       AND product_id=v_comp.product_id FOR SHARE;
    IF NOT FOUND OR (SELECT count(*) FROM bar_local.sale_lines WHERE sale_id=v_sale.id)<>1
       OR (SELECT count(*) FROM bar_local.sale_tenders WHERE sale_id=v_sale.id)<>0
       OR v_line.line_total<>0 OR v_line.line_tax<>0
       OR v_line.gross_subtotal<>v_comp.menu_value_discount
       OR v_line.gross_discount<>v_comp.menu_value_discount
       OR v_line.line_discount<>v_comp.menu_value_discount THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE','The comp is not one exact 100% discounted zero-tax line with no tender. No COGS journal was posted.');
    END IF;
    SELECT * INTO v_approval FROM bar_local.approvals
     WHERE id=v_comp.approval_id AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id FOR SHARE;
    IF NOT FOUND OR v_approval.capability<>'pos.discount' OR v_approval.target_type<>'sale_comp'
       OR v_approval.target_id<>v_comp.operation_id OR v_approval.approved_by<>v_comp.approved_by_staff_id
       OR v_approval.approved_by=v_comp.actor_staff_id OR v_approval.consumed_at IS NULL THEN
      PERFORM bar_local.raise_business('APPROVAL_SCOPE_MISMATCH','The saved different-manager approval does not match this exact comp. No COGS journal was posted.');
    END IF;
    IF EXISTS(SELECT 1 FROM bar_local.pos_order_postings WHERE sale_id=v_sale.id) THEN
      PERFORM bar_local.raise_business('POS_ORDER_ALREADY_POSTED','This comp already has a ledger posting. Refresh its original journal evidence.');
    END IF;

    -- The frozen attribution is accounting evidence. Check that every linked
    -- movement still carries the exact immutable source values and that no
    -- source movement for this comp operation is omitted from the attribution.
    IF EXISTS (
      SELECT 1
        FROM bar_local.sale_comp_stock_movements linked
        LEFT JOIN bar_local.stock_movements movement
          ON movement.id=linked.stock_movement_id
         AND movement.business_id=linked.business_id
         AND movement.outlet_id=linked.outlet_id
         AND movement.product_id=linked.product_id
         AND movement.operation_id=linked.operation_id
       WHERE linked.comp_id=v_comp.id
         AND linked.business_id=v_ctx.business_id
         AND linked.outlet_id=v_ctx.outlet_id
         AND linked.operation_id=v_comp.operation_id
         AND (movement.id IS NULL
           OR linked.movement_delta IS DISTINCT FROM movement.delta
           OR linked.movement_reason IS DISTINCT FROM movement.reason
           OR linked.unit_cost IS DISTINCT FROM movement.unit_cost)
    ) OR EXISTS (
      SELECT 1
        FROM bar_local.stock_movements movement
       WHERE movement.operation_id=v_comp.operation_id
         AND movement.business_id=v_ctx.business_id
         AND movement.outlet_id=v_ctx.outlet_id
         AND NOT EXISTS (
           SELECT 1
             FROM bar_local.sale_comp_stock_movements linked
            WHERE linked.comp_id=v_comp.id
              AND linked.stock_movement_id=movement.id
              AND linked.business_id=movement.business_id
              AND linked.outlet_id=movement.outlet_id
              AND linked.product_id=movement.product_id
              AND linked.operation_id=movement.operation_id
              AND linked.movement_delta IS NOT DISTINCT FROM movement.delta
              AND linked.movement_reason IS NOT DISTINCT FROM movement.reason
              AND linked.unit_cost IS NOT DISTINCT FROM movement.unit_cost
         )
    ) THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE',
        'The comp stock movement links do not exactly match the source stock records. No COGS journal was posted.');
    END IF;

    SELECT count(*)::integer,
           count(*) FILTER(WHERE unit_cost IS NULL OR unit_cost<0)::integer,
           count(*) FILTER(WHERE movement_delta>=0)::integer,
           sum(abs(movement_delta)*unit_cost)
      INTO v_movement_count,v_unpriced_count,v_positive_count,v_movement_total
      FROM bar_local.sale_comp_stock_movements
     WHERE comp_id=v_comp.id AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id
       AND operation_id=v_comp.operation_id;
    SELECT count(*)::integer INTO v_raw_movement_count
      FROM bar_local.stock_movements
     WHERE operation_id=v_comp.operation_id AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id;
    IF v_movement_count<>v_raw_movement_count THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE','The comp stock movements are not fully linked to their frozen cost evidence. No COGS journal was posted.');
    END IF;
    IF v_movement_count>0 THEN
      IF v_unpriced_count>0 OR v_positive_count>0 THEN
        PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE','The comp has incomplete or inconsistent frozen stock-movement cost evidence. No COGS journal was posted.');
      END IF;
      v_cost:=round(v_movement_total,2);
      v_cost_basis:='frozen_stock_movements';
    ELSIF v_raw_movement_count=0 AND v_line.recipe_cost>0 THEN
      v_cost:=round(v_line.recipe_cost,2);
      v_cost_basis:='frozen_recipe_snapshot';
    ELSE
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE','The comp has no complete positive frozen stock-cost basis. No COGS journal was posted.');
    END IF;
    IF v_cost IS NULL OR v_cost<=0 THEN
      PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE','The comp frozen stock cost is not a positive bookable amount. No COGS journal was posted.');
    END IF;

    v_cogs_account:=bar_local.comp_cost_mapping_account(v_ctx.business_id,v_ctx.outlet_id,'cogs','expense');
    v_inventory_account:=bar_local.comp_cost_mapping_account(v_ctx.business_id,v_ctx.outlet_id,'inventory','asset');
    v_period:=to_char(v_sale.business_date,'YYYY-MM');
    PERFORM 1 FROM bar_local.accounting_periods WHERE period=v_period FOR UPDATE;
    PERFORM bar_local.assert_period_open(v_sale.business_date);

    INSERT INTO bar_local.journal_entries(business_id,entry_date,period,memo,source_type,source_id,operation_id)
    VALUES(v_ctx.business_id,v_sale.business_date,v_period,
      'Comp stock cost '||v_sale.receipt_series||'-'||v_sale.receipt_number,
      'pos.comp_cost',v_sale.id,(p_envelope->>'operation_id')::uuid)
    RETURNING id INTO v_entry;
    INSERT INTO bar_local.journal_lines(entry_id,account_code,debit,credit,description)
    VALUES(v_entry,v_cogs_account,v_cost,0,'Cost of complimentary item stock consumed'),
          (v_entry,v_inventory_account,0,v_cost,'Inventory consumed by complimentary item');
    INSERT INTO bar_local.pos_order_postings(sale_id,business_id,outlet_id,journal_entry_id,operation_id,payload_hash)
    VALUES(v_sale.id,v_ctx.business_id,v_ctx.outlet_id,v_entry,(p_envelope->>'operation_id')::uuid,p_payload_hash);

    v_posting:=jsonb_build_object('sale_id',v_sale.id,'comp_id',v_comp.id,'journal_entry_id',v_entry,
      'operation_id',(p_envelope->>'operation_id')::uuid,'source_type','pos.comp_cost',
      'business_date',v_sale.business_date,'stock_cost',v_cost::text,'stock_cost_basis',v_cost_basis,
      'debit_account_code',v_cogs_account,'credit_account_code',v_inventory_account,
      'debits',v_cost::text,'credits',v_cost::text);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,
      'accounting.pos_order.post',(p_envelope->>'operation_id')::uuid,NULL,v_posting);
    v_posting:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,
      v_posting,v_posting,jsonb_build_array(jsonb_build_object('event_type','accounting.pos_order.post','payload',v_posting)),
      v_sale.business_date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',v_posting,'result',v_posting);
  EXCEPTION WHEN unique_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'POS_ORDER_ALREADY_POSTED',
      'This complimentary sale already has a ledger posting. Refresh the original journal evidence.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_pos_comp_cost_post(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_pos_comp_cost_post(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;

ALTER FUNCTION bar_local.cmd_accounting_pos_order_post(text,uuid,jsonb,text,text)
  RENAME TO cmd_accounting_pos_order_post_before_comp_cost;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_pos_order_post_before_comp_cost(text,uuid,jsonb,text,text)
  FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.cmd_accounting_pos_order_post(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_ctx bar_local.session_context;
  v_sale_id uuid;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'accounting.manage');
  PERFORM bar_local.assert_feature('bar_accounting_workforce');
  IF lower(COALESCE(p_envelope->'payload'->>'sale_id',''))
       ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    v_sale_id:=(p_envelope->'payload'->>'sale_id')::uuid;
    IF EXISTS(SELECT 1 FROM bar_local.sale_comps c
      WHERE c.sale_id=v_sale_id AND c.business_id=v_ctx.business_id AND c.outlet_id=v_ctx.outlet_id) THEN
      RETURN bar_local.cmd_accounting_pos_comp_cost_post(p_token_hash,p_device_id,p_envelope,p_payload_hash,p_approval_hash);
    END IF;
  END IF;
  RETURN bar_local.cmd_accounting_pos_order_post_before_comp_cost(
    p_token_hash,p_device_id,p_envelope,p_payload_hash,p_approval_hash);
END;
$$;
ALTER FUNCTION bar_local.cmd_accounting_pos_order_post(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_accounting_pos_order_post(text,uuid,jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.cmd_accounting_pos_order_post(text,uuid,jsonb,text,text) TO bar_local_runtime;

-- Enrich the existing close report from the exact posted journal. Unknown or
-- malformed postings stay unavailable and appear as manager-review gaps.
ALTER FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb)
  RENAME TO close_of_night_report_before_comp_cost_posting;
REVOKE ALL ON FUNCTION bar_local.close_of_night_report_before_comp_cost_posting(text,uuid,uuid,bigint,jsonb)
  FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.close_of_night_report(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_result jsonb;
  v_data jsonb;
  v_sale jsonb;
  v_sale_id uuid;
  v_comp jsonb;
  v_sales jsonb:='[]'::jsonb;
  v_journal_entries jsonb;
  v_lines jsonb;
  v_post record;
  v_line_count integer;
  v_expense_debits integer;
  v_inventory_credits integer;
  v_debits numeric(14,2);
  v_credits numeric(14,2);
  v_cost numeric(14,2);
  v_posted boolean;
  v_unposted_count integer:=0;
  v_comp_without_journal integer:=0;
  v_gaps jsonb;
  v_has_unposted boolean:=false;
  v_external_only boolean;
  v_counts jsonb;
  v_hash text;
  v_report_id text;
  v_approval_row bar_local.close_report_approvals%ROWTYPE;
  v_approval jsonb;
  v_approval_status text;
BEGIN
  v_result:=bar_local.close_of_night_report_before_comp_cost_posting(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_filters);
  v_data:=v_result->'data';
  IF jsonb_typeof(v_data) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_data->'sales') IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_data->'manager_review_gaps') IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_data->'counts') IS DISTINCT FROM 'object' THEN
    RETURN v_result;
  END IF;
  FOR v_sale IN SELECT value FROM jsonb_array_elements(v_data->'sales')
  LOOP
    v_comp:=v_sale->'comp';
    IF jsonb_typeof(v_comp)='object' THEN
      v_posted:=false;
      v_lines:='[]'::jsonb;
      v_sale_id:=(v_sale->>'sale_id')::uuid;
      v_cost:=NULLIF(v_comp->>'stock_cost','')::numeric;
      SELECT p.journal_entry_id,p.operation_id,p.payload_hash,je.source_type,je.source_id,
             je.operation_id AS entry_operation_id,je.entry_date,je.period
        INTO v_post
        FROM bar_local.pos_order_postings p
        LEFT JOIN bar_local.journal_entries je ON je.id=p.journal_entry_id
          AND je.business_id=p.business_id
       WHERE p.sale_id=v_sale_id AND p.business_id=(v_data->>'business_id')::uuid
         AND p.outlet_id=(v_data->>'outlet_id')::uuid;
      IF FOUND THEN
        SELECT count(*)::integer,
               count(*) FILTER(WHERE a.type='expense' AND l.debit=v_cost AND l.credit=0)::integer,
               count(*) FILTER(WHERE a.type='asset' AND l.credit=v_cost AND l.debit=0)::integer,
               COALESCE(sum(l.debit),0),COALESCE(sum(l.credit),0),
               COALESCE(jsonb_agg(jsonb_build_object('account_code',l.account_code,
                 'account_type',a.type,'debit',l.debit::text,'credit',l.credit::text,
                 'description',l.description) ORDER BY l.account_code),'[]'::jsonb)
          INTO v_line_count,v_expense_debits,v_inventory_credits,v_debits,v_credits,v_lines
          FROM bar_local.journal_lines l
          JOIN bar_local.accounting_accounts a ON a.code=l.account_code
         WHERE l.entry_id=v_post.journal_entry_id;
        v_posted:=COALESCE(v_post.source_type='pos.comp_cost' AND v_post.source_id=v_sale_id
          AND v_post.operation_id=v_post.entry_operation_id
          AND v_post.entry_date=(v_data->>'business_date')::date
          AND v_post.period=to_char((v_data->>'business_date')::date,'YYYY-MM')
          AND v_cost IS NOT NULL AND v_cost>0 AND v_line_count=2
          AND v_expense_debits=1 AND v_inventory_credits=1
          AND v_debits=v_cost AND v_credits=v_cost,false);
        IF NOT v_posted THEN
          v_comp:=v_comp||jsonb_build_object('stock_cost_posting',jsonb_build_object(
            'status','unavailable','reason','A saved comp journal does not match the exact frozen cost, source, date and typed accounts. Have an accounting manager reconcile it.',
            'journal_entries','[]'::jsonb));
        END IF;
      END IF;
      IF v_posted THEN
        v_comp:=v_comp||jsonb_build_object('stock_cost_posting',jsonb_build_object(
          'status','posted','reason','Frozen stock cost is posted to the mapped COGS expense and inventory asset accounts.',
          'journal_entries',jsonb_build_array(jsonb_build_object(
            'journal_entry_id',v_post.journal_entry_id,'source_type',v_post.source_type,
            'entry_date',v_post.entry_date,'operation_id',v_post.operation_id,
            'amount',v_cost::text,'debit_account_code',
              (SELECT account_code FROM bar_local.journal_lines WHERE entry_id=v_post.journal_entry_id AND debit=v_cost AND credit=0),
            'credit_account_code',
              (SELECT account_code FROM bar_local.journal_lines WHERE entry_id=v_post.journal_entry_id AND credit=v_cost AND debit=0)))));
        v_journal_entries:=COALESCE(v_sale->'journal_entries','[]'::jsonb);
        IF jsonb_typeof(v_journal_entries) IS DISTINCT FROM 'array' THEN
          PERFORM bar_local.raise_business('REPORT_EVIDENCE_INCOMPLETE','The saved sale journal projection is malformed. Refresh before relying on the close report.');
        END IF;
        IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v_journal_entries) entry(value)
          WHERE value->>'journal_entry_id'=v_post.journal_entry_id::text) THEN
          v_journal_entries:=v_journal_entries||jsonb_build_array(jsonb_build_object(
            'journal_entry_id',v_post.journal_entry_id,'source_type',v_post.source_type,
            'entry_date',v_post.entry_date,'operation_id',v_post.operation_id));
        END IF;
        v_sale:=jsonb_set(v_sale,'{journal_entries}',v_journal_entries,true);
      ELSIF NOT FOUND THEN
        v_comp:=v_comp||jsonb_build_object('stock_cost_posting',jsonb_build_object(
          'status','not_posted','reason','No COGS journal is linked to this comp. Configure both comp-cost mappings in the original General Ledger and post this sale there.',
          'journal_entries','[]'::jsonb));
      END IF;
      IF NOT v_posted THEN
        v_unposted_count:=v_unposted_count+1;
        IF v_comp->>'stock_cost_complete'='true' THEN v_has_unposted:=true; END IF;
      END IF;
      v_sale:=v_sale||jsonb_build_object('comp',v_comp);
      IF jsonb_array_length(COALESCE(v_sale->'journal_entries','[]'::jsonb))=0 THEN
        v_comp_without_journal:=v_comp_without_journal+1;
      END IF;
    END IF;
    v_sales:=v_sales||jsonb_build_array(v_sale);
  END LOOP;
  v_data:=jsonb_set(v_data,'{sales}',v_sales,true);
  v_counts:=v_data->'counts';
  v_counts:=v_counts||jsonb_build_object('comps_without_journal',v_comp_without_journal,
    'comps_without_cogs_journal',v_unposted_count);
  v_data:=jsonb_set(v_data,'{counts}',v_counts,true);
  SELECT COALESCE(jsonb_agg(value),'[]'::jsonb) INTO v_gaps
    FROM jsonb_array_elements_text(v_data->'manager_review_gaps') AS gap(value)
   WHERE value<>'comp_stock_cost_journal_not_posted';
  IF v_has_unposted THEN v_gaps:=v_gaps||jsonb_build_array('comp_stock_cost_journal_not_posted'); END IF;
  v_data:=jsonb_set(v_data,'{manager_review_gaps}',v_gaps,true);
  v_external_only:=NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements_text(v_gaps) AS gap(value)
     WHERE value<>'external_card_mobile_settlement_unverified');
  IF v_external_only AND v_data->>'report_state'='pending_review_or_reconciliation' THEN
    v_data:=jsonb_set(v_data,'{report_state}',to_jsonb('manager_reviews_complete'::text),true);
  ELSIF NOT v_external_only AND v_data->>'report_state'='manager_reviews_complete' THEN
    v_data:=jsonb_set(v_data,'{report_state}',to_jsonb('pending_review_or_reconciliation'::text),true);
  END IF;

  -- The report content changed; recompute its exact approval hash and mark any
  -- earlier sign-off stale instead of carrying success across new evidence.
  v_data:=v_data-'content_sha256'-'report_approval';
  v_hash:=bar_local.close_report_content_sha256(v_data);
  v_report_id:=v_data->>'report_id';
  SELECT * INTO v_approval_row FROM bar_local.close_report_approvals approval
   WHERE approval.business_id=(v_data->>'business_id')::uuid
     AND approval.outlet_id=(v_data->>'outlet_id')::uuid
     AND approval.business_date=(v_data->>'business_date')::date
     AND approval.report_id=v_report_id
   ORDER BY approval.commit_sequence DESC,approval.id DESC LIMIT 1;
  v_approval:=COALESCE(v_result->'data'->'report_approval','{}'::jsonb);
  IF FOUND THEN
    v_approval_status:=CASE WHEN v_approval_row.content_sha256=v_hash
       AND v_approval_row.commit_sequence=(v_data->>'snapshot_watermark')::bigint
      THEN 'manager_approved' ELSE 'stale' END;
    v_approval:=v_approval||jsonb_build_object('status',v_approval_status,
      'report_id',v_report_id,'content_sha256',v_approval_row.content_sha256,
      'snapshot_watermark',v_approval_row.snapshot_watermark,
      'approval_id',v_approval_row.approval_id,'approved_by_staff_id',v_approval_row.approved_by_staff_id,
      'approved_at',v_approval_row.approved_at,'operation_id',v_approval_row.operation_id,
      'commit_sequence',v_approval_row.commit_sequence,'cryptographic_signature',false,
      'mobile_money_count_evidence_status',CASE
        WHEN v_approval_row.operator_counted_mobile_money IS NULL THEN 'not_recorded'
        WHEN v_approval_status='manager_approved' THEN 'manager_approved_operator_count' ELSE 'stale_approval' END,
      'card_count_evidence_status',CASE
        WHEN v_approval_row.operator_counted_card IS NULL THEN 'not_recorded'
        WHEN v_approval_status='manager_approved' THEN 'manager_approved_operator_count' ELSE 'stale_approval' END);
  ELSE
    v_approval:=v_approval||jsonb_build_object('status','unsigned','report_id',v_report_id,
      'business_id',v_data->>'business_id','outlet_id',v_data->>'outlet_id',
      'business_date',v_data->>'business_date','snapshot_watermark',(v_data->>'snapshot_watermark')::bigint,
      'content_sha256',v_hash,'cryptographic_signature',false);
  END IF;
  v_data:=v_data||jsonb_build_object('content_sha256',v_hash,'report_approval',v_approval);
  RETURN jsonb_set(v_result,'{data}',v_data,true);
END;
$$;
ALTER FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.close_of_night_report(text,uuid,uuid,bigint,jsonb) TO bar_local_runtime;
