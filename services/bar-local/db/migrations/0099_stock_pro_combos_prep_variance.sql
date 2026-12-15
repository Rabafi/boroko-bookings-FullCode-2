-- Stock Pro completion for the local Bar authority: combo configuration,
-- preparation items/batches and recipe variance. Every mutation is one
-- operation inside one transaction. A prep batch post consumes ingredients and
-- increases produced stock atomically, or refuses the whole batch.

CREATE TABLE bar_local.combos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description text,
  base_price numeric(14,2) NOT NULL DEFAULT 0 CHECK (base_price >= 0),
  category text,
  active boolean NOT NULL DEFAULT true,
  available_from text CHECK (available_from IS NULL OR available_from ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  available_to text CHECK (available_to IS NULL OR available_to ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  days_of_week smallint[] NOT NULL DEFAULT ARRAY[0,1,2,3,4,5,6]::smallint[]
    CHECK (days_of_week <@ ARRAY[0,1,2,3,4,5,6]::smallint[]),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  updated_by uuid NOT NULL REFERENCES bar_local.staff(id),
  created_operation_id uuid NOT NULL,
  updated_operation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE bar_local.combos OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.combos FROM PUBLIC,bar_local_runtime;
CREATE INDEX combos_business_idx ON bar_local.combos (business_id, active, id);

CREATE TABLE bar_local.combo_slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  combo_id uuid NOT NULL REFERENCES bar_local.combos(id) ON DELETE CASCADE,
  slot_name text NOT NULL CHECK (length(btrim(slot_name)) BETWEEN 1 AND 80),
  min_selections integer NOT NULL DEFAULT 0 CHECK (min_selections >= 0),
  max_selections integer NOT NULL DEFAULT 1 CHECK (max_selections >= 1),
  required boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL CHECK (sort_order >= 0),
  UNIQUE (combo_id, sort_order),
  CHECK (max_selections >= min_selections)
);
ALTER TABLE bar_local.combo_slots OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.combo_slots FROM PUBLIC,bar_local_runtime;
CREATE INDEX combo_slots_combo_idx ON bar_local.combo_slots (combo_id, sort_order);

CREATE TABLE bar_local.combo_slot_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_id uuid NOT NULL REFERENCES bar_local.combo_slots(id) ON DELETE CASCADE,
  menu_product_id uuid NOT NULL REFERENCES bar_local.products(id),
  price_delta numeric(14,2) NOT NULL DEFAULT 0,
  default_selected boolean NOT NULL DEFAULT false,
  UNIQUE (slot_id, menu_product_id)
);
ALTER TABLE bar_local.combo_slot_items OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.combo_slot_items FROM PUBLIC,bar_local_runtime;
CREATE INDEX combo_slot_items_slot_idx ON bar_local.combo_slot_items (slot_id);

CREATE TABLE bar_local.prep_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  produced_product_id uuid NOT NULL REFERENCES bar_local.products(id),
  default_yield_quantity numeric(18,6) NOT NULL CHECK (default_yield_quantity > 0),
  yield_unit text NOT NULL CHECK (length(btrim(yield_unit)) BETWEEN 1 AND 20),
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  updated_by uuid NOT NULL REFERENCES bar_local.staff(id),
  created_operation_id uuid NOT NULL,
  updated_operation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE bar_local.prep_items OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.prep_items FROM PUBLIC,bar_local_runtime;
CREATE INDEX prep_items_business_idx ON bar_local.prep_items (business_id, active, id);

CREATE TABLE bar_local.prep_item_ingredients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prep_item_id uuid NOT NULL REFERENCES bar_local.prep_items(id) ON DELETE CASCADE,
  line_number integer NOT NULL CHECK (line_number > 0),
  ingredient_product_id uuid NOT NULL REFERENCES bar_local.products(id),
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
  unit text,
  waste_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (waste_percent >= 0 AND waste_percent <= 100),
  unit_cost numeric(14,4) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  UNIQUE (prep_item_id, line_number),
  UNIQUE (prep_item_id, ingredient_product_id)
);
ALTER TABLE bar_local.prep_item_ingredients OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.prep_item_ingredients FROM PUBLIC,bar_local_runtime;
CREATE INDEX prep_item_ingredients_item_idx ON bar_local.prep_item_ingredients (prep_item_id);

CREATE TABLE bar_local.prep_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  outlet_id uuid NOT NULL REFERENCES bar_local.outlets(id),
  prep_item_id uuid NOT NULL REFERENCES bar_local.prep_items(id),
  batch_code text NOT NULL CHECK (length(btrim(batch_code)) BETWEEN 1 AND 40),
  produced_product_id uuid NOT NULL REFERENCES bar_local.products(id),
  planned_yield_quantity numeric(18,6) NOT NULL CHECK (planned_yield_quantity > 0),
  actual_yield_quantity numeric(18,6) NOT NULL CHECK (actual_yield_quantity > 0),
  unit text NOT NULL CHECK (length(btrim(unit)) BETWEEN 1 AND 20),
  notes text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','voided')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL REFERENCES bar_local.staff(id),
  posted_by uuid REFERENCES bar_local.staff(id),
  posted_at timestamptz,
  created_operation_id uuid NOT NULL,
  posted_operation_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, batch_code)
);
ALTER TABLE bar_local.prep_batches OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.prep_batches FROM PUBLIC,bar_local_runtime;
CREATE INDEX prep_batches_scope_idx ON bar_local.prep_batches (business_id, outlet_id, status, id);

CREATE TABLE bar_local.prep_batch_consumptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES bar_local.prep_batches(id) ON DELETE CASCADE,
  line_number integer NOT NULL CHECK (line_number > 0),
  ingredient_product_id uuid NOT NULL REFERENCES bar_local.products(id),
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
  unit_cost numeric(14,4) NOT NULL CHECK (unit_cost >= 0),
  UNIQUE (batch_id, line_number),
  UNIQUE (batch_id, ingredient_product_id)
);
ALTER TABLE bar_local.prep_batch_consumptions OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.prep_batch_consumptions FROM PUBLIC,bar_local_runtime;
CREATE INDEX prep_batch_consumptions_batch_idx ON bar_local.prep_batch_consumptions (batch_id);

-- ---------------------------------------------------------------------------
-- Commands
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION bar_local.cmd_catalogue_combo_save(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_ctx bar_local.session_context; v_claim record; v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_id uuid:=NULLIF(v_payload->>'combo_id','')::uuid;
  v_expected integer:=NULLIF(v_payload->>'expected_version','')::integer;
  v_combo bar_local.combos%ROWTYPE; v_slot jsonb; v_item jsonb;
  v_slot_id uuid; v_count integer; v_product bar_local.products%ROWTYPE;
  v_before jsonb; v_result jsonb; v_receipt jsonb; v_code text; v_message text; v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.menu_manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    PERFORM bar_local.assert_feature('inventory_advanced');
    IF length(btrim(COALESCE(v_payload->>'name',''))) NOT BETWEEN 1 AND 120
       OR COALESCE((v_payload->>'base_price')::numeric,-1)<0
       OR length(COALESCE(v_payload->>'description',''))>500
       OR length(COALESCE(v_payload->>'category',''))>80 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter a combo name, non-negative base price and valid description.');
    END IF;
    IF v_id IS NULL THEN
      IF jsonb_typeof(v_payload->'slots') IS DISTINCT FROM 'array' OR jsonb_array_length(v_payload->'slots') NOT BETWEEN 1 AND 20 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','A new combo needs between 1 and 20 choice slots.');
      END IF;
      v_id:=gen_random_uuid();
      INSERT INTO bar_local.combos(id,business_id,name,description,base_price,category,active,
        available_from,available_to,days_of_week,created_by,updated_by,created_operation_id,updated_operation_id)
      VALUES(v_id,v_ctx.business_id,v_payload->>'name',NULLIF(v_payload->>'description',''),
        COALESCE((v_payload->>'base_price')::numeric,0),NULLIF(v_payload->>'category',''),
        COALESCE((v_payload->>'active')::boolean,true),NULLIF(v_payload->>'available_from',''),
        NULLIF(v_payload->>'available_to',''),
        COALESCE((SELECT array_agg(value::smallint ORDER BY value) FROM jsonb_array_elements_text(COALESCE(v_payload->'days_of_week','[0,1,2,3,4,5,6]'::jsonb)) value),ARRAY[0,1,2,3,4,5,6]::smallint[]),
        v_ctx.staff_id,v_ctx.staff_id,(p_envelope->>'operation_id')::uuid,(p_envelope->>'operation_id')::uuid)
      RETURNING * INTO v_combo;
    ELSE
      SELECT * INTO v_combo FROM bar_local.combos WHERE id=v_id AND business_id=v_ctx.business_id FOR UPDATE;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('COMBO_NOT_FOUND','This combo was not found in the Bar. Refresh before editing.');
      END IF;
      IF v_expected IS NULL OR v_expected<>v_combo.version THEN
        PERFORM bar_local.raise_business('COMBO_VERSION_CONFLICT','The combo changed on another till. Refresh and review before saving.');
      END IF;
      v_before:=jsonb_build_object('id',v_combo.id,'name',v_combo.name,'description',v_combo.description,
        'base_price',v_combo.base_price,'category',v_combo.category,'active',v_combo.active,
        'available_from',v_combo.available_from,'available_to',v_combo.available_to,
        'days_of_week',to_jsonb(v_combo.days_of_week),'version',v_combo.version);
      UPDATE bar_local.combos SET name=v_payload->>'name',description=NULLIF(v_payload->>'description',''),
        base_price=COALESCE((v_payload->>'base_price')::numeric,base_price),category=NULLIF(v_payload->>'category',''),
        active=COALESCE((v_payload->>'active')::boolean,active),
        available_from=CASE WHEN v_payload ? 'available_from' THEN NULLIF(v_payload->>'available_from','') ELSE available_from END,
        available_to=CASE WHEN v_payload ? 'available_to' THEN NULLIF(v_payload->>'available_to','') ELSE available_to END,
        days_of_week=CASE WHEN v_payload ? 'days_of_week' THEN COALESCE((SELECT array_agg(value::smallint ORDER BY value) FROM jsonb_array_elements_text(v_payload->'days_of_week') value),ARRAY[]::smallint[]) ELSE days_of_week END,
        updated_by=v_ctx.staff_id,updated_operation_id=(p_envelope->>'operation_id')::uuid,
        version=version+1,updated_at=now()
       WHERE id=v_id AND business_id=v_ctx.business_id RETURNING * INTO v_combo;
    END IF;

    IF v_payload ? 'slots' THEN
      DELETE FROM bar_local.combo_slots WHERE combo_id=v_combo.id;
      v_count:=jsonb_array_length(v_payload->'slots');
      IF v_count NOT BETWEEN 0 AND 20 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','A combo can contain between 0 and 20 choice slots.');
      END IF;
      FOR v_slot IN SELECT value FROM jsonb_array_elements(v_payload->'slots') LOOP
        IF length(btrim(COALESCE(v_slot->>'slot_name',''))) NOT BETWEEN 1 AND 80
           OR COALESCE((v_slot->>'min_selections')::integer,-1)<0
           OR COALESCE((v_slot->>'max_selections')::integer,0)<1
           OR (v_slot->>'max_selections')::integer<(v_slot->>'min_selections')::integer
           OR jsonb_typeof(v_slot->'items') IS DISTINCT FROM 'array'
           OR jsonb_array_length(v_slot->'items') NOT BETWEEN 1 AND 50 THEN
          PERFORM bar_local.raise_business('VALIDATION_FAILED','Every combo slot needs a name, valid selection limits and at least one menu item.');
        END IF;
        INSERT INTO bar_local.combo_slots(combo_id,slot_name,min_selections,max_selections,required,sort_order)
        VALUES(v_combo.id,v_slot->>'slot_name',(v_slot->>'min_selections')::integer,(v_slot->>'max_selections')::integer,
          COALESCE((v_slot->>'required')::boolean,true),COALESCE((v_slot->>'sort_order')::integer,0))
        RETURNING id INTO v_slot_id;
        FOR v_item IN SELECT value FROM jsonb_array_elements(v_slot->'items') LOOP
          SELECT * INTO v_product FROM bar_local.products
           WHERE id=(v_item->>'menu_item_id')::uuid AND business_id=v_ctx.business_id AND sellable AND active FOR SHARE;
          IF NOT FOUND THEN
            PERFORM bar_local.raise_business('MENU_ITEM_NOT_FOUND','A combo choice refers to an unavailable menu item. Refresh Menu and review the combo.');
          END IF;
          INSERT INTO bar_local.combo_slot_items(slot_id,menu_product_id,price_delta,default_selected)
          VALUES(v_slot_id,v_product.id,COALESCE((v_item->>'price_delta')::numeric,0),COALESCE((v_item->>'default_selected')::boolean,false));
        END LOOP;
      END LOOP;
    END IF;

    UPDATE bar_local.authority SET catalogue_version=catalogue_version+1 WHERE singleton;
    v_result:=jsonb_build_object('combo_id',v_combo.id,'version',v_combo.version,'name',v_combo.name,
      'active',v_combo.active,'base_price',v_combo.base_price,'category',v_combo.category);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,'catalogue.combo.save',
      (p_envelope->>'operation_id')::uuid,v_before,v_result);
    v_receipt:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','catalogue.combo.save','payload',v_result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','result',v_result,'receipt',v_receipt);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN invalid_text_representation OR numeric_value_out_of_range OR check_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'VALIDATION_FAILED','The combo contains an invalid value. Refresh and review it.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cmd_catalogue_combo_delete(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_ctx bar_local.session_context; v_claim record; v_seq record;
  v_payload jsonb:=p_envelope->'payload'; v_combo bar_local.combos%ROWTYPE;
  v_before jsonb; v_result jsonb; v_receipt jsonb; v_code text; v_message text; v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'pos.menu_manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    PERFORM bar_local.assert_feature('inventory_advanced');
    SELECT * INTO v_combo FROM bar_local.combos WHERE id=(v_payload->>'combo_id')::uuid AND business_id=v_ctx.business_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('COMBO_NOT_FOUND','This combo was not found in the Bar. Refresh before deleting.');
    END IF;
    IF NULLIF(v_payload->>'expected_version','') IS NULL OR (v_payload->>'expected_version')::integer<>v_combo.version THEN
      PERFORM bar_local.raise_business('COMBO_VERSION_CONFLICT','The combo changed on another till. Refresh and review before deleting.');
    END IF;
    v_before:=jsonb_build_object('id',v_combo.id,'name',v_combo.name,'base_price',v_combo.base_price,'version',v_combo.version);
    DELETE FROM bar_local.combos WHERE id=v_combo.id;
    UPDATE bar_local.authority SET catalogue_version=catalogue_version+1 WHERE singleton;
    v_result:=jsonb_build_object('combo_id',v_before->>'id','deleted',true);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,'catalogue.combo.delete',
      (p_envelope->>'operation_id')::uuid,v_before,v_result);
    v_receipt:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','catalogue.combo.delete','payload',v_result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','result',v_result,'receipt',v_receipt);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cmd_catalogue_prep_item_save(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_ctx bar_local.session_context; v_claim record; v_seq record;
  v_payload jsonb:=p_envelope->'payload';
  v_id uuid:=NULLIF(v_payload->>'prep_item_id','')::uuid;
  v_expected integer:=NULLIF(v_payload->>'expected_version','')::integer;
  v_prep bar_local.prep_items%ROWTYPE; v_product bar_local.products%ROWTYPE;
  v_ingredient jsonb; v_line integer:=0; v_before jsonb; v_result jsonb; v_receipt jsonb;
  v_code text; v_message text; v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'inventory.manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    PERFORM bar_local.assert_feature('inventory_advanced');
    IF length(btrim(COALESCE(v_payload->>'name',''))) NOT BETWEEN 1 AND 120
       OR length(btrim(COALESCE(v_payload->>'yield_unit',''))) NOT BETWEEN 1 AND 20
       OR COALESCE((v_payload->>'default_yield_quantity')::numeric,0)<=0
       OR jsonb_typeof(v_payload->'ingredients') IS DISTINCT FROM 'array'
       OR jsonb_array_length(v_payload->'ingredients') NOT BETWEEN 1 AND 100 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter a prep item name, positive yield and at least one ingredient.');
    END IF;
    SELECT * INTO v_product FROM bar_local.products
     WHERE id=(v_payload->>'produced_product_id')::uuid AND business_id=v_ctx.business_id AND track_stock AND active FOR SHARE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('STOCK_ITEM_NOT_FOUND','The produced stock item is not an active counted item in this Bar. Refresh Stock.');
    END IF;
    IF (SELECT count(*) FROM jsonb_array_elements(v_payload->'ingredients')) <>
       (SELECT count(DISTINCT x->>'product_id') FROM jsonb_array_elements(v_payload->'ingredients') x) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Each ingredient may appear only once in a prep item.');
    END IF;
    IF v_id IS NULL THEN
      v_id:=gen_random_uuid();
      INSERT INTO bar_local.prep_items(id,business_id,name,produced_product_id,default_yield_quantity,yield_unit,active,
        created_by,updated_by,created_operation_id,updated_operation_id)
      VALUES(v_id,v_ctx.business_id,v_payload->>'name',v_product.id,(v_payload->>'default_yield_quantity')::numeric,
        v_payload->>'yield_unit',COALESCE((v_payload->>'active')::boolean,true),v_ctx.staff_id,v_ctx.staff_id,
        (p_envelope->>'operation_id')::uuid,(p_envelope->>'operation_id')::uuid)
      RETURNING * INTO v_prep;
    ELSE
      SELECT * INTO v_prep FROM bar_local.prep_items WHERE id=v_id AND business_id=v_ctx.business_id FOR UPDATE;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('PREP_ITEM_NOT_FOUND','This prep item was not found in the Bar. Refresh before editing.');
      END IF;
      IF v_expected IS NULL OR v_expected<>v_prep.version THEN
        PERFORM bar_local.raise_business('PREP_ITEM_VERSION_CONFLICT','The prep item changed on another till. Refresh and review before saving.');
      END IF;
      v_before:=jsonb_build_object('id',v_prep.id,'name',v_prep.name,'produced_product_id',v_prep.produced_product_id,
        'default_yield_quantity',v_prep.default_yield_quantity,'yield_unit',v_prep.yield_unit,'active',v_prep.active,'version',v_prep.version);
      UPDATE bar_local.prep_items SET name=v_payload->>'name',produced_product_id=v_product.id,
        default_yield_quantity=(v_payload->>'default_yield_quantity')::numeric,yield_unit=v_payload->>'yield_unit',
        active=COALESCE((v_payload->>'active')::boolean,active),updated_by=v_ctx.staff_id,
        updated_operation_id=(p_envelope->>'operation_id')::uuid,version=version+1,updated_at=now()
       WHERE id=v_id AND business_id=v_ctx.business_id RETURNING * INTO v_prep;
      DELETE FROM bar_local.prep_item_ingredients WHERE prep_item_id=v_id;
    END IF;

    FOR v_ingredient IN SELECT value FROM jsonb_array_elements(v_payload->'ingredients') LOOP
      v_line:=v_line+1;
      SELECT * INTO v_product FROM bar_local.products
       WHERE id=(v_ingredient->>'product_id')::uuid AND business_id=v_ctx.business_id AND track_stock AND active FOR SHARE;
      IF NOT FOUND THEN
        PERFORM bar_local.raise_business('STOCK_ITEM_NOT_FOUND','A prep ingredient is not an active counted item. Refresh Stock and review the ingredients.');
      END IF;
      IF COALESCE((v_ingredient->>'quantity')::numeric,0)<=0
         OR COALESCE((v_ingredient->>'waste_percent')::numeric,0)<0
         OR COALESCE((v_ingredient->>'waste_percent')::numeric,0)>100 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','Every ingredient needs a positive quantity and waste between 0 and 100 percent.');
      END IF;
      INSERT INTO bar_local.prep_item_ingredients(prep_item_id,line_number,ingredient_product_id,quantity,unit,waste_percent,unit_cost)
      VALUES(v_prep.id,v_line,v_product.id,(v_ingredient->>'quantity')::numeric,NULLIF(v_ingredient->>'unit',''),
        COALESCE((v_ingredient->>'waste_percent')::numeric,0),v_product.unit_cost);
    END LOOP;

    v_result:=jsonb_build_object('prep_item_id',v_prep.id,'version',v_prep.version,'name',v_prep.name,
      'produced_product_id',v_prep.produced_product_id,'ingredient_count',v_line);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,'catalogue.prep_item.save',
      (p_envelope->>'operation_id')::uuid,v_before,v_result);
    v_receipt:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','catalogue.prep_item.save','payload',v_result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','result',v_result,'receipt',v_receipt);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN unique_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'PREP_ITEM_CONFLICT','The prep item or an ingredient is duplicated. Refresh and review it.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN invalid_text_representation OR numeric_value_out_of_range OR check_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'VALIDATION_FAILED','The prep item contains an invalid quantity or value.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cmd_stock_prep_batch_create(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_ctx bar_local.session_context; v_claim record; v_seq record;
  v_payload jsonb:=p_envelope->'payload'; v_prep bar_local.prep_items%ROWTYPE;
  v_product bar_local.products%ROWTYPE; v_batch bar_local.prep_batches%ROWTYPE;
  v_result jsonb; v_receipt jsonb; v_code text; v_message text; v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'inventory.manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    PERFORM bar_local.assert_feature('inventory_advanced');
    IF length(btrim(COALESCE(v_payload->>'batch_code',''))) NOT BETWEEN 1 AND 40
       OR COALESCE((v_payload->>'planned_yield_quantity')::numeric,0)<=0
       OR COALESCE((v_payload->>'actual_yield_quantity')::numeric,0)<=0
       OR length(btrim(COALESCE(v_payload->>'unit',''))) NOT BETWEEN 1 AND 20 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Enter a batch code, positive planned/actual yield and a yield unit.');
    END IF;
    SELECT * INTO v_prep FROM bar_local.prep_items WHERE id=(v_payload->>'prep_item_id')::uuid AND business_id=v_ctx.business_id FOR SHARE;
    IF NOT FOUND OR NOT v_prep.active THEN
      PERFORM bar_local.raise_business('PREP_ITEM_NOT_FOUND','The prep item is not active in this Bar. Refresh before starting a batch.');
    END IF;
    SELECT * INTO v_product FROM bar_local.products WHERE id=v_prep.produced_product_id AND business_id=v_ctx.business_id FOR SHARE;
    IF NOT FOUND OR NOT v_product.track_stock OR NOT v_product.active THEN
      PERFORM bar_local.raise_business('STOCK_ITEM_NOT_FOUND','The produced stock item is not active. Refresh Stock before starting a batch.');
    END IF;
    INSERT INTO bar_local.prep_batches(business_id,outlet_id,prep_item_id,batch_code,produced_product_id,
      planned_yield_quantity,actual_yield_quantity,unit,notes,status,created_by,created_operation_id)
    VALUES(v_ctx.business_id,v_ctx.outlet_id,v_prep.id,v_payload->>'batch_code',v_product.id,
      (v_payload->>'planned_yield_quantity')::numeric,(v_payload->>'actual_yield_quantity')::numeric,
      v_payload->>'unit',NULLIF(v_payload->>'notes',''),'draft',v_ctx.staff_id,(p_envelope->>'operation_id')::uuid)
    RETURNING * INTO v_batch;
    v_result:=jsonb_build_object('batch_id',v_batch.id,'batch_code',v_batch.batch_code,'status',v_batch.status,
      'version',v_batch.version,'prep_item_id',v_batch.prep_item_id);
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,'stock.prep_batch.create',
      (p_envelope->>'operation_id')::uuid,NULL,v_result);
    v_receipt:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      jsonb_build_array(jsonb_build_object('event_type','stock.prep_batch.create','payload',v_result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','result',v_result,'receipt',v_receipt);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN unique_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'BATCH_CODE_CONFLICT','This batch code is already used in the Bar. Choose a unique code.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

CREATE OR REPLACE FUNCTION bar_local.cmd_stock_prep_batch_post(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_ctx bar_local.session_context; v_claim record; v_seq record;
  v_payload jsonb:=p_envelope->'payload'; v_batch bar_local.prep_batches%ROWTYPE;
  v_prep bar_local.prep_items%ROWTYPE; v_ingredient record; v_product bar_local.products%ROWTYPE;
  v_scale numeric(18,6); v_required numeric(18,6); v_current numeric(18,6); v_cost numeric(18,6):=0;
  v_unit_cost numeric(14,4); v_produced_cost numeric(14,4); v_line_cost numeric(18,6);
  v_lot_remaining numeric(18,6); v_lot_take numeric(18,6); v_lot record; v_line integer:=0;
  v_business_date date;
  v_before jsonb; v_result jsonb; v_receipt jsonb; v_events jsonb:='[]'::jsonb;
  v_code text; v_message text; v_error jsonb;
BEGIN
  v_ctx:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(v_ctx.capabilities,'inventory.manage');
  SELECT * INTO v_claim FROM bar_local.claim_operation(v_ctx,p_envelope,p_payload_hash);
  IF v_claim.replayed THEN
    IF v_claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',v_claim.receipt,'result',v_claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',v_claim.error);
  END IF;
  SELECT * INTO v_seq FROM bar_local.allocate_sequence();
  BEGIN
    PERFORM bar_local.assert_feature('inventory_advanced');
    SELECT * INTO v_batch FROM bar_local.prep_batches
     WHERE id=(v_payload->>'batch_id')::uuid AND business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('BATCH_NOT_FOUND','This batch was not found in this Bar outlet. Refresh before posting.');
    END IF;
    IF NULLIF(v_payload->>'expected_version','') IS NULL OR (v_payload->>'expected_version')::integer<>v_batch.version THEN
      PERFORM bar_local.raise_business('BATCH_VERSION_CONFLICT','The batch changed on another till. Refresh and review it before posting.');
    END IF;
    IF v_batch.status<>'draft' THEN
      PERFORM bar_local.raise_business('BATCH_ALREADY_POSTED','This batch is no longer a draft. Refresh the batch list.');
    END IF;
    SELECT * INTO v_prep FROM bar_local.prep_items WHERE id=v_batch.prep_item_id AND business_id=v_ctx.business_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('PREP_ITEM_NOT_FOUND','The prep item for this batch no longer exists.');
    END IF;
    IF v_prep.default_yield_quantity<=0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','The prep item has an invalid default yield. Correct it before posting.');
    END IF;
    v_scale:=v_batch.actual_yield_quantity/v_prep.default_yield_quantity;
    v_business_date:=bar_local.current_business_date();
    v_before:=jsonb_build_object('id',v_batch.id,'status',v_batch.status,'version',v_batch.version,
      'planned_yield_quantity',v_batch.planned_yield_quantity,'actual_yield_quantity',v_batch.actual_yield_quantity);

    FOR v_ingredient IN
        SELECT pi.ingredient_product_id,pi.quantity,pi.waste_percent,pi.unit_cost,
               p.name,p.track_stock,p.active,p.unit_cost AS current_unit_cost
        FROM bar_local.prep_item_ingredients pi JOIN bar_local.products p ON p.id=pi.ingredient_product_id
       WHERE pi.prep_item_id=v_prep.id ORDER BY pi.ingredient_product_id
    LOOP
      v_line:=v_line+1;
      IF NOT v_ingredient.track_stock OR NOT v_ingredient.active THEN
        PERFORM bar_local.raise_business('STOCK_ITEM_NOT_FOUND','An ingredient is no longer an active counted item. Correct the prep item before posting.');
      END IF;
      v_required:=round(v_ingredient.quantity*v_scale*(1+v_ingredient.waste_percent/100),6);
      IF v_required<=0 THEN
        PERFORM bar_local.raise_business('VALIDATION_FAILED','The scaled ingredient quantity must be greater than zero.');
      END IF;
      INSERT INTO bar_local.stock_balances(business_id,outlet_id,product_id,quantity)
      VALUES(v_ctx.business_id,v_ctx.outlet_id,v_ingredient.ingredient_product_id,0)
      ON CONFLICT DO NOTHING;
      SELECT quantity INTO v_current FROM bar_local.stock_balances
       WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_ingredient.ingredient_product_id FOR UPDATE;
      IF v_current IS NULL OR v_current<v_required THEN
        PERFORM bar_local.raise_business('INSUFFICIENT_STOCK','Not enough ' || v_ingredient.name || ' to post this batch. No ingredient was consumed and no stock was produced.');
      END IF;
      -- Lock and cost the exact in-date, sale-eligible lots in the same FEFO
      -- order used by stock_lot_movement_trigger. The movement trigger performs
      -- the one authoritative lot allocation; this read only derives its cost.
      v_lot_remaining:=v_required;
      v_line_cost:=0;
      FOR v_lot IN
        SELECT l.id,l.remaining_quantity,
               COALESCE(origin.unit_cost,v_ingredient.unit_cost,v_ingredient.current_unit_cost) AS unit_cost
          FROM bar_local.stock_lots l
          LEFT JOIN bar_local.stock_movements origin ON origin.id=l.origin_movement_id
         WHERE l.business_id=v_ctx.business_id AND l.outlet_id=v_ctx.outlet_id
           AND l.product_id=v_ingredient.ingredient_product_id AND l.remaining_quantity>0
           AND l.sale_eligible AND (l.expires_on IS NULL OR l.expires_on>=v_business_date)
         ORDER BY l.expires_on ASC NULLS LAST,l.created_at,l.id
         FOR UPDATE OF l
      LOOP
        EXIT WHEN v_lot_remaining<=0;
        v_lot_take:=LEAST(v_lot_remaining,v_lot.remaining_quantity);
        IF v_lot.unit_cost IS NULL OR v_lot.unit_cost<0 THEN
          PERFORM bar_local.raise_business('STOCK_COST_UNAVAILABLE','The FEFO lot cost for ' || v_ingredient.name || ' is unavailable. Record its unit cost before posting this batch.');
        END IF;
        v_line_cost:=v_line_cost+(v_lot_take*v_lot.unit_cost);
        v_lot_remaining:=v_lot_remaining-v_lot_take;
      END LOOP;
      IF v_lot_remaining>0 THEN
        PERFORM bar_local.raise_business('INSUFFICIENT_LOT_STOCK','In-date, sale-eligible lots do not cover ' || v_ingredient.name || '. Review expired or quarantined stock before posting this batch.');
      END IF;
      v_unit_cost:=round(v_line_cost/v_required,4);
      UPDATE bar_local.stock_balances SET quantity=quantity-v_required,version=version+1,updated_at=now()
       WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_ingredient.ingredient_product_id;
      INSERT INTO bar_local.stock_movements(business_id,outlet_id,product_id,delta,reason,operation_id,business_date,unit_cost,reference)
      VALUES(v_ctx.business_id,v_ctx.outlet_id,v_ingredient.ingredient_product_id,-v_required,'prep.consumption',
        (p_envelope->>'operation_id')::uuid,v_business_date,v_unit_cost,v_batch.batch_code);
      INSERT INTO bar_local.prep_batch_consumptions(batch_id,line_number,ingredient_product_id,quantity,unit_cost)
      VALUES(v_batch.id,v_line,v_ingredient.ingredient_product_id,v_required,v_unit_cost);
      v_cost:=v_cost+(v_required*v_unit_cost);
      v_events:=v_events||jsonb_build_array(jsonb_build_object('event_type','stock.prep_batch.consume','payload',
        jsonb_build_object('product_id',v_ingredient.ingredient_product_id,'delta',(-v_required)::text,
          'unit_cost',v_unit_cost::text,'cost_source','fefo_lot_weighted_with_catalogue_fallback','batch_code',v_batch.batch_code)));
    END LOOP;

    IF v_line=0 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','This prep item has no ingredients to consume.');
    END IF;
    INSERT INTO bar_local.stock_balances(business_id,outlet_id,product_id,quantity)
    VALUES(v_ctx.business_id,v_ctx.outlet_id,v_batch.produced_product_id,0)
    ON CONFLICT DO NOTHING;
    UPDATE bar_local.stock_balances SET quantity=quantity+v_batch.actual_yield_quantity,version=version+1,updated_at=now()
     WHERE business_id=v_ctx.business_id AND outlet_id=v_ctx.outlet_id AND product_id=v_batch.produced_product_id;
    v_produced_cost:=round(v_cost/v_batch.actual_yield_quantity,4);
    INSERT INTO bar_local.stock_movements(business_id,outlet_id,product_id,delta,reason,operation_id,business_date,unit_cost,reference)
    VALUES(v_ctx.business_id,v_ctx.outlet_id,v_batch.produced_product_id,v_batch.actual_yield_quantity,'prep.production',
      (p_envelope->>'operation_id')::uuid,v_business_date,v_produced_cost,v_batch.batch_code);
    UPDATE bar_local.prep_batches SET status='posted',posted_by=v_ctx.staff_id,posted_at=now(),
      posted_operation_id=(p_envelope->>'operation_id')::uuid,version=version+1,updated_at=now()
     WHERE id=v_batch.id RETURNING * INTO v_batch;
    v_result:=jsonb_build_object('batch_id',v_batch.id,'batch_code',v_batch.batch_code,'status',v_batch.status,
      'version',v_batch.version,'produced_product_id',v_batch.produced_product_id,
      'produced_quantity',v_batch.actual_yield_quantity::text,'produced_unit_cost',v_produced_cost::text,
      'total_ingredient_cost',v_cost::text,'ingredient_lines',v_line);
    v_events:=v_events||jsonb_build_array(jsonb_build_object('event_type','stock.prep_batch.post','payload',v_result));
    PERFORM bar_local.audit_row(v_ctx.business_id,v_ctx.outlet_id,v_ctx.staff_id,v_ctx.device_id,'stock.prep_batch.post',
      (p_envelope->>'operation_id')::uuid,v_before,v_result);
    v_receipt:=bar_local.finish_committed((p_envelope->>'operation_id')::uuid,v_seq.commit_sequence,v_result,v_result,
      v_events,v_business_date);
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','result',v_result,'receipt',v_receipt);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS v_code=PG_EXCEPTION_DETAIL,v_message=MESSAGE_TEXT;
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,v_code,v_message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  WHEN invalid_text_representation OR numeric_value_out_of_range OR check_violation THEN
    v_error:=bar_local.record_refusal((p_envelope->>'operation_id')::uuid,'VALIDATION_FAILED','The batch contains an invalid quantity or version. Refresh and review it.');
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',v_error);
  END;
END;
$$;

ALTER FUNCTION bar_local.cmd_catalogue_combo_save(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_catalogue_combo_save(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_catalogue_combo_save(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_catalogue_combo_save(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_catalogue_combo_save(text,uuid,jsonb,text,text) TO bar_local_runtime;
ALTER FUNCTION bar_local.cmd_catalogue_combo_delete(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_catalogue_combo_delete(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_catalogue_combo_delete(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_catalogue_combo_delete(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_catalogue_combo_delete(text,uuid,jsonb,text,text) TO bar_local_runtime;
ALTER FUNCTION bar_local.cmd_catalogue_prep_item_save(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_catalogue_prep_item_save(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_catalogue_prep_item_save(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_catalogue_prep_item_save(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_catalogue_prep_item_save(text,uuid,jsonb,text,text) TO bar_local_runtime;
ALTER FUNCTION bar_local.cmd_stock_prep_batch_create(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_stock_prep_batch_create(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_stock_prep_batch_create(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_prep_batch_create(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_stock_prep_batch_create(text,uuid,jsonb,text,text) TO bar_local_runtime;
ALTER FUNCTION bar_local.cmd_stock_prep_batch_post(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.cmd_stock_prep_batch_post(text,uuid,jsonb,text,text) SECURITY DEFINER;
ALTER FUNCTION bar_local.cmd_stock_prep_batch_post(text,uuid,jsonb,text,text) SET search_path=pg_catalog,bar_local;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_prep_batch_post(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_stock_prep_batch_post(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
VALUES('cmd_catalogue_combo_save'),('cmd_catalogue_combo_delete'),('cmd_catalogue_prep_item_save'),
  ('cmd_stock_prep_batch_create'),('cmd_stock_prep_batch_post')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Queries
-- ---------------------------------------------------------------------------

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) RENAME TO query_dispatch_before_stock_pro;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_stock_pro(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC,bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  c bar_local.session_context; v_outlet uuid; v_limit integer; v_data jsonb:='[]'::jsonb;
  v_more boolean:=false; v_next text; v_watermark bigint; v_scope jsonb; v_as_of text;
  v_from date; v_to date; v_status text; v_cursor text;
BEGIN
  IF p_query NOT IN ('menu.combos','menu.prep_items','menu.prep_batches',
    'reports.recipe_variance','reports.prep_yield_variance',
    'reports.preparation_loss','reports.preparation_loss_by_ingredient') THEN
    RETURN bar_local.query_dispatch_before_stock_pro(p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  c:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_feature('inventory_advanced');
  v_outlet:=bar_local.query_outlet(c,COALESCE(p_filters,'{}'::jsonb));
  v_limit:=bar_local.query_limit(COALESCE(p_filters,'{}'::jsonb),200,200);
  v_cursor:=NULLIF(p_filters->>'cursor','');
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  v_as_of:=to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_scope:=jsonb_build_object('business_id',c.business_id,'outlet_id',v_outlet,'actor_staff_id',c.staff_id,
    'role',c.role,'device_id',c.device_id);

  IF p_query='menu.combos' THEN
    PERFORM bar_local.assert_capability(c.capabilities,'pos.view');
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.cursor_key),'[]'::jsonb) INTO v_data FROM (
      SELECT cmb.id::text AS cursor_key,cmb.id,cmb.name,cmb.description,cmb.base_price::text AS base_price,
        cmb.category,cmb.active,cmb.available_from,cmb.available_to,to_jsonb(cmb.days_of_week) AS days_of_week,
        cmb.version,cmb.created_at,cmb.updated_at,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'slot_name',s.slot_name,
          'min_selections',s.min_selections,'max_selections',s.max_selections,'required',s.required,'sort_order',s.sort_order,
          'items',COALESCE((SELECT jsonb_agg(jsonb_build_object('menu_item_id',si.menu_product_id,
            'price_delta',si.price_delta::text,'default_selected',si.default_selected) ORDER BY si.menu_product_id)
            FROM bar_local.combo_slot_items si WHERE si.slot_id=s.id),'[]'::jsonb))
          ORDER BY s.sort_order) FROM bar_local.combo_slots s WHERE s.combo_id=cmb.id),'[]'::jsonb) AS slots
      FROM bar_local.combos cmb
      WHERE cmb.business_id=c.business_id
        AND (COALESCE((p_filters->>'include_inactive')::boolean,false) OR cmb.active)
        AND (v_cursor IS NULL OR cmb.id::text>v_cursor)
      ORDER BY cmb.id LIMIT v_limit+1
    ) x;
  ELSIF p_query='menu.prep_items' THEN
    PERFORM bar_local.assert_capability(c.capabilities,'inventory.view');
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.cursor_key),'[]'::jsonb) INTO v_data FROM (
      SELECT pi.id::text AS cursor_key,pi.id,pi.name,pi.produced_product_id,pi.produced_product_id AS produced_inventory_item_id,
        pi.default_yield_quantity::text AS default_yield_quantity,pi.yield_unit,pi.active,pi.version,pi.created_at,pi.updated_at,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id',i.ingredient_product_id,
          'inventory_item_id',i.ingredient_product_id,'name',p.name,'quantity',i.quantity::text,
          'unit',i.unit,'waste_percent',i.waste_percent::text,'unit_cost',i.unit_cost::text) ORDER BY i.line_number)
          FROM bar_local.prep_item_ingredients i JOIN bar_local.products p ON p.id=i.ingredient_product_id
         WHERE i.prep_item_id=pi.id),'[]'::jsonb) AS ingredients
      FROM bar_local.prep_items pi
      WHERE pi.business_id=c.business_id
        AND (COALESCE((p_filters->>'include_inactive')::boolean,false) OR pi.active)
        AND (v_cursor IS NULL OR pi.id::text>v_cursor)
      ORDER BY pi.id LIMIT v_limit+1
    ) x;
  ELSIF p_query='menu.prep_batches' THEN
    PERFORM bar_local.assert_capability(c.capabilities,'inventory.view');
    v_status:=NULLIF(p_filters->>'status','');
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.cursor_key),'[]'::jsonb) INTO v_data FROM (
      SELECT b.id::text AS cursor_key,b.id,b.batch_code,b.prep_item_id,pi.name AS prep_item_name,
        b.status,b.planned_yield_quantity::text AS planned_yield_quantity,b.actual_yield_quantity::text AS actual_yield_quantity,
        b.unit,b.notes,b.version,b.created_at,b.posted_at,
        COALESCE((SELECT j.build->>'produced_unit_cost' FROM bar_local.stock_movements m
          JOIN LATERAL (SELECT jsonb_build_object('produced_unit_cost',m.unit_cost::text) AS build) j ON true
          WHERE m.business_id=b.business_id AND m.outlet_id=b.outlet_id AND m.product_id=b.produced_product_id
            AND m.reason='prep.production' AND m.reference=b.batch_code LIMIT 1),'0') AS produced_unit_cost
      FROM bar_local.prep_batches b JOIN bar_local.prep_items pi ON pi.id=b.prep_item_id
      WHERE b.business_id=c.business_id AND b.outlet_id=v_outlet
        AND (v_status IS NULL OR b.status=v_status)
        AND (v_cursor IS NULL OR b.id::text>v_cursor)
      ORDER BY b.id LIMIT v_limit+1
    ) x;
  ELSIF p_query='reports.recipe_variance' THEN
    PERFORM bar_local.assert_capability(c.capabilities,'inventory.view');
    v_from:=COALESCE(NULLIF(p_filters->>'from','')::date,bar_local.current_business_date()-7);
    v_to:=COALESCE(NULLIF(p_filters->>'to','')::date,bar_local.current_business_date());
    IF v_to<v_from THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','The variance end date must be on or after the start date.');
    END IF;
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.cursor_key),'[]'::jsonb) INTO v_data FROM (
      SELECT p.id::text AS cursor_key,p.id AS product_id,p.name AS inventory_item_name,p.unit,
        COALESCE(sb.quantity,0) AS current_stock,
        COALESCE(t.theoretical,0) AS theoretical_quantity,
        COALESCE(a.actual,0) AS actual_quantity,
        (COALESCE(t.theoretical,0)-COALESCE(a.actual,0)) AS variance_quantity,
        round((COALESCE(t.theoretical,0)-COALESCE(a.actual,0))*p.unit_cost,2) AS variance_value,
        CASE
          WHEN COALESCE(t.theoretical,0)=0 THEN CASE WHEN COALESCE(a.actual,0)=0 THEN 'ok' ELSE 'watch' END
          WHEN abs(COALESCE(t.theoretical,0)-COALESCE(a.actual,0))/greatest(abs(t.theoretical),0.000001)>=0.15 THEN 'critical'
          WHEN abs(COALESCE(t.theoretical,0)-COALESCE(a.actual,0))/greatest(abs(t.theoretical),0.000001)>=0.08 THEN 'high'
          WHEN abs(COALESCE(t.theoretical,0)-COALESCE(a.actual,0))/greatest(abs(t.theoretical),0.000001)>=0.03 THEN 'watch'
          ELSE 'ok' END AS severity,
        p.unit_cost::text AS unit_cost,
        COALESCE((SELECT jsonb_agg(DISTINCT jsonb_build_object('recipe_name',mp.name,'menu_item',mp.name))
          FROM bar_local.product_recipes pr JOIN bar_local.product_recipe_lines rl ON rl.recipe_id=pr.id
          JOIN bar_local.products mp ON mp.id=pr.product_id
         WHERE pr.business_id=c.business_id AND rl.ingredient_product_id=p.id),'[]'::jsonb) AS linked_recipes
      FROM bar_local.products p
      JOIN (SELECT DISTINCT rl.ingredient_product_id FROM bar_local.product_recipes pr
             JOIN bar_local.product_recipe_lines rl ON rl.recipe_id=pr.id WHERE pr.business_id=c.business_id) ing
        ON ing.ingredient_product_id=p.id
      LEFT JOIN bar_local.stock_balances sb ON sb.business_id=p.business_id AND sb.outlet_id=v_outlet AND sb.product_id=p.id
      LEFT JOIN LATERAL (
        SELECT sum(rl.quantity*greatest(sl.quantity-sl.returned_quantity,0)) AS theoretical
        FROM bar_local.sale_lines sl JOIN bar_local.sales s ON s.id=sl.sale_id
        JOIN bar_local.product_recipes pr ON pr.product_id=sl.product_id AND pr.business_id=s.business_id
        JOIN bar_local.product_recipe_lines rl ON rl.recipe_id=pr.id AND rl.ingredient_product_id=p.id
        WHERE s.business_id=c.business_id AND s.outlet_id=v_outlet AND s.status='completed'
          AND s.business_date BETWEEN v_from AND v_to
      ) t ON true
      LEFT JOIN LATERAL (
        SELECT -sum(m.delta) AS actual FROM bar_local.stock_movements m
        WHERE m.business_id=c.business_id AND m.outlet_id=v_outlet AND m.product_id=p.id
          AND m.business_date BETWEEN v_from AND v_to AND m.delta<0 AND m.reason='sale.recipe.depletion'
      ) a ON true
      WHERE p.business_id=c.business_id AND p.track_stock
        AND (v_cursor IS NULL OR p.id::text>v_cursor)
      ORDER BY p.id LIMIT v_limit+1
    ) x;
  ELSIF p_query='reports.prep_yield_variance' THEN
    PERFORM bar_local.assert_capability(c.capabilities,'inventory.view');
    v_from:=COALESCE(NULLIF(p_filters->>'from','')::date,bar_local.current_business_date()-7);
    v_to:=COALESCE(NULLIF(p_filters->>'to','')::date,bar_local.current_business_date());
    IF v_to<v_from THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','The preparation end date must be on or after the start date.');
    END IF;
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.cursor_key),'[]'::jsonb) INTO v_data FROM (
      SELECT b.id::text AS cursor_key,b.id AS batch_id,
        pi.name||' — '||b.batch_code AS inventory_item_name,b.unit,
        COALESCE(sb.quantity,0) AS current_stock,
        b.planned_yield_quantity AS theoretical_quantity,b.actual_yield_quantity AS actual_quantity,
        (b.planned_yield_quantity-b.actual_yield_quantity) AS variance_quantity,
        round((b.planned_yield_quantity-b.actual_yield_quantity)*m.unit_cost,2) AS variance_value,
        CASE
          WHEN b.planned_yield_quantity<=0 THEN 'watch'
          WHEN abs(b.planned_yield_quantity-b.actual_yield_quantity)/b.planned_yield_quantity>=0.15 THEN 'critical'
          WHEN abs(b.planned_yield_quantity-b.actual_yield_quantity)/b.planned_yield_quantity>=0.08 THEN 'high'
          WHEN abs(b.planned_yield_quantity-b.actual_yield_quantity)/b.planned_yield_quantity>=0.03 THEN 'watch'
          ELSE 'ok' END AS severity,
        m.unit_cost::text AS unit_cost,'prep_yield'::text AS variance_kind,
        jsonb_build_array(jsonb_build_object('recipe_name','Prep batch','menu_item',b.batch_code)) AS linked_recipes
      FROM bar_local.prep_batches b
      JOIN bar_local.prep_items pi ON pi.id=b.prep_item_id AND pi.business_id=b.business_id
      JOIN bar_local.products p ON p.id=b.produced_product_id AND p.business_id=b.business_id
      JOIN bar_local.stock_movements m ON m.operation_id=b.posted_operation_id
        AND m.business_id=b.business_id AND m.outlet_id=b.outlet_id
        AND m.product_id=b.produced_product_id AND m.reason='prep.production'
      LEFT JOIN bar_local.stock_balances sb ON sb.business_id=b.business_id
        AND sb.outlet_id=b.outlet_id AND sb.product_id=b.produced_product_id
      WHERE b.business_id=c.business_id AND b.outlet_id=v_outlet AND b.status='posted'
        AND m.business_date BETWEEN v_from AND v_to
        AND (v_cursor IS NULL OR b.id::text>v_cursor)
      ORDER BY b.id LIMIT v_limit+1
    ) x;
  ELSIF p_query='reports.preparation_loss' THEN
    PERFORM bar_local.assert_capability(c.capabilities,'inventory.view');
    v_from:=COALESCE(NULLIF(p_filters->>'from','')::date,bar_local.current_business_date()-7);
    v_to:=COALESCE(NULLIF(p_filters->>'to','')::date,bar_local.current_business_date());
    IF v_to<v_from THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','The preparation-loss end date must be on or after the start date.');
    END IF;
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.cursor_key),'[]'::jsonb) INTO v_data FROM (
      SELECT s.business_date::text||'|'||s.id::text AS cursor_key,s.business_date,s.receipt_number::text AS receipt_number,
        NULL::text AS order_number,string_agg(DISTINCT sl.name_snapshot,', ') AS item_names,
        COALESCE(NULLIF(s.note,''),'Returned after preparation without restock') AS reason,
        COALESCE(st.display_name,'Unknown operator') AS operator_name,'Not recorded' AS approved_by_name,
        round(sum(COALESCE((line.value->>'quantity_per_unit')::numeric,0)*sl.returned_quantity*
          COALESCE((line.value->>'unit_cost')::numeric,0)),2) AS preparation_loss_cost
      FROM bar_local.sales s
      JOIN bar_local.sale_lines sl ON sl.sale_id=s.id
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(sl.recipe_snapshot,'[]'::jsonb)) line(value)
      LEFT JOIN bar_local.staff st ON st.id=s.actor_staff_id AND st.business_id=s.business_id
      WHERE s.business_id=c.business_id AND s.outlet_id=v_outlet AND s.status IN ('voided','returned')
        AND s.business_date BETWEEN v_from AND v_to AND sl.returned_quantity>0
        AND jsonb_typeof(sl.recipe_snapshot)='array' AND jsonb_array_length(sl.recipe_snapshot)>0
        AND NOT EXISTS (SELECT 1 FROM bar_local.stock_movements m
          WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id
            AND m.reason='sale.return.restock' AND m.reference LIKE s.id::text||':line:%')
        AND (v_cursor IS NULL OR s.business_date::text||'|'||s.id::text>v_cursor)
      GROUP BY s.id,s.business_date,s.receipt_number,s.note,st.display_name
      ORDER BY s.business_date,s.id LIMIT v_limit+1
    ) x;
  ELSE
    PERFORM bar_local.assert_capability(c.capabilities,'inventory.view');
    v_from:=COALESCE(NULLIF(p_filters->>'from','')::date,bar_local.current_business_date()-7);
    v_to:=COALESCE(NULLIF(p_filters->>'to','')::date,bar_local.current_business_date());
    IF v_to<v_from THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','The preparation-loss end date must be on or after the start date.');
    END IF;
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.cursor_key),'[]'::jsonb) INTO v_data FROM (
      WITH loss AS (
        SELECT p.id AS product_id,p.name AS inventory_item_name,p.unit,
          sum(COALESCE((line.value->>'quantity_per_unit')::numeric,0)*sl.returned_quantity) AS lost
        FROM bar_local.sale_lines sl
        JOIN bar_local.sales s ON s.id=sl.sale_id AND s.business_id=c.business_id AND s.outlet_id=v_outlet
          AND s.status IN ('voided','returned') AND s.business_date BETWEEN v_from AND v_to
        JOIN bar_local.product_recipes pr ON pr.business_id=c.business_id AND pr.product_id=sl.product_id
        JOIN bar_local.product_recipe_lines rl ON rl.recipe_id=pr.id
        JOIN bar_local.products p ON p.id=rl.ingredient_product_id AND p.business_id=c.business_id AND p.track_stock
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(sl.recipe_snapshot,'[]'::jsonb)) line(value)
        WHERE sl.returned_quantity>0 AND (line.value->>'ingredient_product_id')::uuid=p.id
          AND NOT EXISTS (SELECT 1 FROM bar_local.stock_movements m
            WHERE m.business_id=s.business_id AND m.outlet_id=s.outlet_id
              AND m.reason='sale.return.restock' AND m.reference LIKE s.id::text||':line:%')
        GROUP BY p.id,p.name,p.unit
      ), usage AS (
        SELECT m.product_id,-sum(m.delta) AS total_used
        FROM bar_local.stock_movements m
        WHERE m.business_id=c.business_id AND m.outlet_id=v_outlet
          AND m.business_date BETWEEN v_from AND v_to AND m.delta<0 AND m.reason='sale.recipe.depletion'
        GROUP BY m.product_id
      )
      SELECT l.product_id::text AS cursor_key,l.inventory_item_name,l.unit,
        round(l.lost,6) AS preparation_loss_quantity,
        COALESCE(u.total_used,0) AS total_recipe_quantity,
        CASE WHEN COALESCE(u.total_used,0)>0 THEN round(l.lost*100/u.total_used,2) ELSE 0 END AS loss_percentage
      FROM loss l LEFT JOIN usage u ON u.product_id=l.product_id
      WHERE (v_cursor IS NULL OR l.product_id::text>v_cursor)
      ORDER BY l.product_id LIMIT v_limit+1
    ) x;
  END IF;

  IF jsonb_array_length(v_data)>v_limit THEN
    v_data:=v_data-v_limit; v_more:=true; v_next:=v_data->-1->>'cursor_key';
  END IF;
  RETURN jsonb_build_object('data',v_data,'pagination',jsonb_build_object('has_more',v_more,'next_cursor',v_next),
    'snapshot_watermark',COALESCE(v_watermark,0),'scope',v_scope,'as_of',v_as_of,'complete',true,'unavailable','[]'::jsonb);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;
