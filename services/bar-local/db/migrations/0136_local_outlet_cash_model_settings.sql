-- The cash model belongs to an outlet, not to the legacy business-wide
-- settings key. Add the selected outlet's versioned model to bootstrap and
-- expose a base local settings command that does not require the multi-outlet
-- add-on. Changes are fenced by outlet row lock and incomplete cash work.

ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb)
  RENAME TO query_dispatch_before_local_cash_model_settings;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_local_cash_model_settings(text,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text,p_device_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_query text,p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  c bar_local.session_context;
  result jsonb;
  outlet_state jsonb;
BEGIN
  IF p_query IS DISTINCT FROM 'bootstrap' THEN
    RETURN bar_local.query_dispatch_before_local_cash_model_settings(
      p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  END IF;
  result:=bar_local.query_dispatch_before_local_cash_model_settings(
    p_token_hash,p_device_id,p_authority_id,p_authority_epoch,p_query,p_filters);
  c:=bar_local.query_session(p_token_hash,p_device_id,p_authority_id,p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities,'pos.view');
  SELECT jsonb_build_object('cash_model',o.cash_model,'version',o.version)
    INTO outlet_state
    FROM bar_local.outlets o
   WHERE o.id=c.outlet_id AND o.business_id=c.business_id;
  IF outlet_state IS NULL THEN
    PERFORM bar_local.raise_business('TENANT_SCOPE_MISMATCH','The active local outlet could not be verified.');
  END IF;
  RETURN jsonb_set(result,'{data,outlet}',COALESCE(result #> '{data,outlet}','{}'::jsonb)||outlet_state,true);
END;
$$;
ALTER FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text,uuid,uuid,bigint,text,jsonb) TO bar_local_runtime;

CREATE FUNCTION bar_local.cmd_outlet_cash_model_update(
  p_token_hash text,p_device_id uuid,p_envelope jsonb,p_payload_hash text,p_approval_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  c bar_local.session_context;
  claim record;
  seq record;
  p jsonb:=p_envelope->'payload';
  target bar_local.outlets%ROWTYPE;
  before_state jsonb;
  result jsonb;
  code text;
  message text;
  err jsonb;
  op uuid:=(p_envelope->>'operation_id')::uuid;
BEGIN
  c:=bar_local.current_session(p_token_hash,p_device_id,(p_envelope->>'authority_id')::uuid,
    (p_envelope->>'authority_epoch')::bigint,(p_envelope->>'business_id')::uuid,(p_envelope->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'settings.manage');
  SELECT * INTO claim FROM bar_local.claim_operation(c,p_envelope,p_payload_hash);
  IF claim.replayed THEN
    IF claim.operation_status='committed' THEN
      RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',claim.receipt,'result',claim.result);
    END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',claim.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  BEGIN
    IF p->>'cash_model' IS NULL OR p->>'cash_model' NOT IN ('shared_drawer','personal_bank')
      OR COALESCE(p->>'expected_version','') !~ '^[1-9][0-9]{0,8}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED','Choose a supported cash model and refresh the outlet before saving.');
    END IF;
    SELECT * INTO target FROM bar_local.outlets
     WHERE id=c.outlet_id AND business_id=c.business_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM bar_local.raise_business('OUTLET_NOT_FOUND','The selected local outlet could not be found.');
    END IF;
    IF target.version<>(p->>'expected_version')::integer THEN
      PERFORM bar_local.raise_business('OUTLET_VERSION_CONFLICT','The outlet settings changed. Refresh and review them before saving again.');
    END IF;
    before_state:=jsonb_build_object('outlet_id',target.id,'cash_model',target.cash_model,'version',target.version);
    IF target.cash_model IS DISTINCT FROM p->>'cash_model' THEN
      IF EXISTS (SELECT 1 FROM bar_local.shifts
          WHERE business_id=c.business_id AND outlet_id=c.outlet_id AND status='open') THEN
        PERFORM bar_local.raise_business('CASH_MODEL_BLOCKED','Close every open Till shift before changing this outlet’s cash handling.');
      END IF;
      IF EXISTS (SELECT 1 FROM bar_local.drawer_periods
          WHERE business_id=c.business_id AND outlet_id=c.outlet_id
            AND (status IN ('open','submitted','rejected') OR reviewed_at IS NULL)) THEN
        PERFORM bar_local.raise_business('CASH_MODEL_BLOCKED','Settle and review every drawer period before changing this outlet’s cash handling.');
      END IF;
      IF EXISTS (SELECT 1 FROM bar_local.cashups
          WHERE business_id=c.business_id AND outlet_id=c.outlet_id AND reviewed_at IS NULL) THEN
        PERFORM bar_local.raise_business('CASH_MODEL_BLOCKED','Review every pending cash-up before changing this outlet’s cash handling.');
      END IF;
      UPDATE bar_local.outlets SET cash_model=p->>'cash_model',version=version+1,
        updated_by=c.staff_id,updated_operation_id=op,updated_at=now()
       WHERE id=target.id AND business_id=c.business_id RETURNING * INTO target;
    END IF;
    result:=jsonb_build_object('outlet_id',target.id,'cash_model',target.cash_model,
      'version',target.version,'is_current',true);
    PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,
      'outlet.cash_model.updated',op,before_state,result);
    result:=bar_local.finish_committed(op,seq.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type','outlet.cash_model.updated','payload',result)),
      bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',result,'result',result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
    err:=bar_local.record_refusal(op,code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_outlet_cash_model_update(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_outlet_cash_model_update(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.cmd_outlet_cash_model_update(text,uuid,jsonb,text,text) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name)
  VALUES ('cmd_outlet_cash_model_update') ON CONFLICT DO NOTHING;

-- Shift and drawer opening commands allocate the global sequence before
-- inserting their rows. Lock the outlet from that INSERT trigger, giving both
-- paths the same sequence -> outlet order as cash-model changes and avoiding
-- the sequence/outlet deadlock found in the first draft of this migration.
CREATE FUNCTION bar_local.guard_outlet_cash_model_open()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,bar_local AS $$
BEGIN
  PERFORM 1 FROM bar_local.outlets
   WHERE id=NEW.outlet_id AND business_id=NEW.business_id FOR SHARE;
  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('OUTLET_NOT_FOUND','The selected outlet could not be verified before opening cash work.');
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.guard_outlet_cash_model_open() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_outlet_cash_model_open() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER shifts_lock_cash_model
  BEFORE INSERT ON bar_local.shifts
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_outlet_cash_model_open();
CREATE TRIGGER drawer_periods_lock_cash_model
  BEFORE INSERT ON bar_local.drawer_periods
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_outlet_cash_model_open();
-- The multi-outlet Settings command can also edit cash_model. Apply the same
-- server guard to that path so there is only one safe per-outlet transition.
CREATE FUNCTION bar_local.guard_outlet_cash_model_update()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF NEW.cash_model IS DISTINCT FROM OLD.cash_model THEN
    IF EXISTS (SELECT 1 FROM bar_local.shifts
        WHERE business_id=OLD.business_id AND outlet_id=OLD.id AND status='open') THEN
      PERFORM bar_local.raise_business('CASH_MODEL_BLOCKED','Close every open Till shift before changing this outlet’s cash handling.');
    END IF;
    IF EXISTS (SELECT 1 FROM bar_local.drawer_periods
        WHERE business_id=OLD.business_id AND outlet_id=OLD.id
          AND (status IN ('open','submitted','rejected') OR reviewed_at IS NULL)) THEN
      PERFORM bar_local.raise_business('CASH_MODEL_BLOCKED','Settle and review every drawer period before changing this outlet’s cash handling.');
    END IF;
    IF EXISTS (SELECT 1 FROM bar_local.cashups
        WHERE business_id=OLD.business_id AND outlet_id=OLD.id AND reviewed_at IS NULL) THEN
      PERFORM bar_local.raise_business('CASH_MODEL_BLOCKED','Review every pending cash-up before changing this outlet’s cash handling.');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.guard_outlet_cash_model_update() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_outlet_cash_model_update() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER outlets_guard_cash_model_update
  BEFORE UPDATE OF cash_model ON bar_local.outlets
  FOR EACH ROW EXECUTE FUNCTION bar_local.guard_outlet_cash_model_update();
