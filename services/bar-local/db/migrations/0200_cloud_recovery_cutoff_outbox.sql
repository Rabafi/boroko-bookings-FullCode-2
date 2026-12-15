-- Durable local triggers for exact close and shutdown recovery cutoffs.
-- No cloud credential or recovery key is stored here. Upload remains optional.
BEGIN;

CREATE TABLE bar_local.cloud_recovery_cutoff_triggers (
  trigger_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES bar_local.business(id),
  authority_id uuid NOT NULL,
  authority_epoch bigint NOT NULL CHECK (authority_epoch >= 0),
  outlet_id uuid REFERENCES bar_local.outlets(id),
  trigger_kind text NOT NULL CHECK (trigger_kind IN (
    'shift_close','cashup_submit','cashup_handover','cashup_review','drawer_review','day_close_approval','service_shutdown','desktop_quit'
  )),
  operation_id uuid REFERENCES bar_local.operations(operation_id),
  commit_sequence bigint NOT NULL CHECK (commit_sequence >= 0),
  -- Minimum durable WAL position captured with the commit watermark. The
  -- package/acknowledgement must prove coverage at or beyond this position.
  wal_flush_lsn text CHECK (wal_flush_lsn IS NULL OR wal_flush_lsn ~* '^[0-9A-F]{1,8}/[0-9A-F]{1,8}$'),
  committed_at timestamptz NOT NULL,
  request_id uuid NOT NULL DEFAULT gen_random_uuid(),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','prepared','started','unknown','acknowledged')),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  manifest_sha256 text CHECK (manifest_sha256 IS NULL OR manifest_sha256 ~ '^[a-f0-9]{64}$'),
  acknowledgement_id uuid,
  covered_commit_sequence bigint CHECK (covered_commit_sequence IS NULL OR covered_commit_sequence >= 0),
  covered_wal_flush_lsn text CHECK (covered_wal_flush_lsn IS NULL OR covered_wal_flush_lsn ~* '^[0-9A-F]{1,8}/[0-9A-F]{1,8}$'),
  recoverable_at timestamptz,
  confirmed_at timestamptz,
  last_error text CHECK (last_error IS NULL OR length(last_error) <= 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (request_id),
  CHECK ((trigger_kind IN ('service_shutdown','desktop_quit') AND operation_id IS NULL AND outlet_id IS NULL)
      OR (trigger_kind NOT IN ('service_shutdown','desktop_quit') AND operation_id IS NOT NULL AND outlet_id IS NOT NULL)),
  CHECK ((state = 'acknowledged') = (acknowledgement_id IS NOT NULL AND recoverable_at IS NOT NULL AND confirmed_at IS NOT NULL))
);

ALTER TABLE bar_local.cloud_recovery_cutoff_triggers OWNER TO bar_local_migrator;
REVOKE ALL ON TABLE bar_local.cloud_recovery_cutoff_triggers FROM PUBLIC, bar_local_runtime;
CREATE UNIQUE INDEX cloud_recovery_cutoff_operation_uq
  ON bar_local.cloud_recovery_cutoff_triggers(operation_id) WHERE operation_id IS NOT NULL;
CREATE UNIQUE INDEX cloud_recovery_cutoff_shutdown_uq
  ON bar_local.cloud_recovery_cutoff_triggers(business_id,authority_id,authority_epoch,commit_sequence)
  WHERE trigger_kind='service_shutdown';
CREATE UNIQUE INDEX cloud_recovery_cutoff_desktop_quit_uq
  ON bar_local.cloud_recovery_cutoff_triggers(business_id,authority_id,authority_epoch,commit_sequence)
  WHERE trigger_kind='desktop_quit';
CREATE INDEX cloud_recovery_cutoff_pending_idx
  ON bar_local.cloud_recovery_cutoff_triggers(business_id,authority_id,authority_epoch,commit_sequence,created_at)
  WHERE state<>'acknowledged';

CREATE FUNCTION bar_local.capture_cloud_recovery_cutoff_from_operation()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,bar_local
AS $$
DECLARE
  v_kind text;
BEGIN
  IF NEW.status IS DISTINCT FROM 'committed' OR NEW.commit_sequence IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP='UPDATE' AND OLD.status='committed' THEN
    RETURN NEW;
  END IF;
  v_kind:=CASE NEW.command
    WHEN 'shift.close' THEN 'shift_close'
    WHEN 'cashup.submit' THEN 'cashup_submit'
    WHEN 'cashup.handover' THEN 'cashup_handover'
    WHEN 'cashup.delegated_handover' THEN 'cashup_handover'
    WHEN 'cashup.review' THEN 'cashup_review'
    WHEN 'drawer.period.review' THEN 'drawer_review'
    WHEN 'reports.close.approve' THEN 'day_close_approval'
    ELSE NULL END;
  IF v_kind IS NOT NULL THEN
    INSERT INTO bar_local.cloud_recovery_cutoff_triggers(
      business_id,authority_id,authority_epoch,outlet_id,trigger_kind,operation_id,commit_sequence,committed_at
    ) VALUES (
      NEW.business_id,NEW.authority_id,NEW.authority_epoch,NEW.outlet_id,v_kind,NEW.operation_id,
      NEW.commit_sequence,COALESCE(NEW.committed_at,clock_timestamp())
    ) ON CONFLICT (operation_id) WHERE operation_id IS NOT NULL DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.capture_cloud_recovery_cutoff_from_operation() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.capture_cloud_recovery_cutoff_from_operation() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER operations_capture_cloud_recovery_cutoff
  AFTER INSERT OR UPDATE OF status,commit_sequence ON bar_local.operations
  FOR EACH ROW EXECUTE FUNCTION bar_local.capture_cloud_recovery_cutoff_from_operation();

CREATE FUNCTION bar_local.service_cloud_recovery_cutoff_next(
  p_business_id uuid,p_authority_id uuid,p_authority_epoch bigint
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE v_scope jsonb; v_row bar_local.cloud_recovery_cutoff_triggers%ROWTYPE;
BEGIN
  v_scope:=bar_local.service_authority();
  IF v_scope IS NULL OR COALESCE((v_scope->>'commissioned')::boolean,false) IS NOT TRUE
     OR v_scope->>'business_id' IS DISTINCT FROM p_business_id::text
     OR v_scope->>'authority_id' IS DISTINCT FROM p_authority_id::text
     OR v_scope->>'authority_epoch' IS DISTINCT FROM p_authority_epoch::text THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='AUTHORITY_FENCED: cutoff queue scope is not the current commissioned Bar authority';
  END IF;
  SELECT * INTO v_row FROM bar_local.cloud_recovery_cutoff_triggers t
   WHERE t.business_id=p_business_id AND t.authority_id=p_authority_id AND t.authority_epoch=p_authority_epoch
     AND t.state<>'acknowledged'
   ORDER BY t.commit_sequence,t.created_at,t.trigger_id LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('trigger_id',v_row.trigger_id,'business_id',v_row.business_id,
    'authority_id',v_row.authority_id,'authority_epoch',v_row.authority_epoch,'outlet_id',v_row.outlet_id,
    'trigger_kind',v_row.trigger_kind,'operation_id',v_row.operation_id,'commit_sequence',v_row.commit_sequence,
    'wal_flush_lsn',v_row.wal_flush_lsn,'committed_at',v_row.committed_at,'request_id',v_row.request_id,'state',v_row.state,
    'revision',v_row.revision,'attempt_count',v_row.attempt_count,'manifest_sha256',v_row.manifest_sha256,
    'covered_commit_sequence',v_row.covered_commit_sequence,'covered_wal_flush_lsn',v_row.covered_wal_flush_lsn,
    'last_error',v_row.last_error);
END;
$$;
ALTER FUNCTION bar_local.service_cloud_recovery_cutoff_next(uuid,uuid,bigint) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_cloud_recovery_cutoff_next(uuid,uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_cloud_recovery_cutoff_next(uuid,uuid,bigint) TO bar_local_runtime;

CREATE FUNCTION bar_local.service_cloud_recovery_cutoff_read(
  p_business_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_trigger_id uuid
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE v_scope jsonb; v_row bar_local.cloud_recovery_cutoff_triggers%ROWTYPE;
BEGIN
  v_scope:=bar_local.service_authority();
  IF v_scope IS NULL OR COALESCE((v_scope->>'commissioned')::boolean,false) IS NOT TRUE
     OR v_scope->>'business_id' IS DISTINCT FROM p_business_id::text
     OR v_scope->>'authority_id' IS DISTINCT FROM p_authority_id::text
     OR v_scope->>'authority_epoch' IS DISTINCT FROM p_authority_epoch::text THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='AUTHORITY_FENCED: cutoff queue scope is not the current commissioned Bar authority';
  END IF;
  SELECT * INTO v_row FROM bar_local.cloud_recovery_cutoff_triggers t
   WHERE t.trigger_id=p_trigger_id AND t.business_id=p_business_id AND t.authority_id=p_authority_id
     AND t.authority_epoch=p_authority_epoch;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('trigger_id',v_row.trigger_id,'business_id',v_row.business_id,
    'authority_id',v_row.authority_id,'authority_epoch',v_row.authority_epoch,'outlet_id',v_row.outlet_id,
    'trigger_kind',v_row.trigger_kind,'operation_id',v_row.operation_id,'commit_sequence',v_row.commit_sequence,
    'wal_flush_lsn',v_row.wal_flush_lsn,'committed_at',v_row.committed_at,'request_id',v_row.request_id,'state',v_row.state,
    'revision',v_row.revision,'attempt_count',v_row.attempt_count,'manifest_sha256',v_row.manifest_sha256,
    'covered_commit_sequence',v_row.covered_commit_sequence,'covered_wal_flush_lsn',v_row.covered_wal_flush_lsn,
    'last_error',v_row.last_error);
END;
$$;
ALTER FUNCTION bar_local.service_cloud_recovery_cutoff_read(uuid,uuid,bigint,uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_cloud_recovery_cutoff_read(uuid,uuid,bigint,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_cloud_recovery_cutoff_read(uuid,uuid,bigint,uuid) TO bar_local_runtime;

CREATE FUNCTION bar_local.service_cloud_recovery_cutoff_count(
  p_business_id uuid,p_authority_id uuid,p_authority_epoch bigint
) RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE v_scope jsonb; v_count bigint;
BEGIN
  v_scope:=bar_local.service_authority();
  IF v_scope IS NULL OR COALESCE((v_scope->>'commissioned')::boolean,false) IS NOT TRUE
     OR v_scope->>'business_id' IS DISTINCT FROM p_business_id::text
     OR v_scope->>'authority_id' IS DISTINCT FROM p_authority_id::text
     OR v_scope->>'authority_epoch' IS DISTINCT FROM p_authority_epoch::text THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='AUTHORITY_FENCED: cutoff queue scope is not the current commissioned Bar authority';
  END IF;
  SELECT count(*) INTO v_count FROM bar_local.cloud_recovery_cutoff_triggers t
   WHERE t.business_id=p_business_id AND t.authority_id=p_authority_id AND t.authority_epoch=p_authority_epoch
     AND t.state<>'acknowledged';
  RETURN v_count;
END;
$$;
ALTER FUNCTION bar_local.service_cloud_recovery_cutoff_count(uuid,uuid,bigint) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_cloud_recovery_cutoff_count(uuid,uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_cloud_recovery_cutoff_count(uuid,uuid,bigint) TO bar_local_runtime;

CREATE FUNCTION bar_local.service_cloud_recovery_cutoff_mark(
  p_business_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_trigger_id uuid,p_expected_revision bigint,
  p_request_id uuid,p_state text,p_manifest_sha256 text,p_wal_flush_lsn text,p_error text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE v_scope jsonb; v_row bar_local.cloud_recovery_cutoff_triggers%ROWTYPE; v_next_state text;
BEGIN
  v_scope:=bar_local.service_authority();
  IF v_scope IS NULL OR COALESCE((v_scope->>'commissioned')::boolean,false) IS NOT TRUE
     OR v_scope->>'business_id' IS DISTINCT FROM p_business_id::text
     OR v_scope->>'authority_id' IS DISTINCT FROM p_authority_id::text
     OR v_scope->>'authority_epoch' IS DISTINCT FROM p_authority_epoch::text THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='AUTHORITY_FENCED: cutoff queue scope is not the current commissioned Bar authority';
  END IF;
  IF p_state NOT IN ('prepared','started','unknown') OR (p_manifest_sha256 IS NOT NULL AND p_manifest_sha256 !~ '^[a-f0-9]{64}$')
     OR (p_wal_flush_lsn IS NOT NULL AND p_wal_flush_lsn !~* '^[0-9A-F]{1,8}/[0-9A-F]{1,8}$')
     OR (p_state IN ('prepared','started') AND p_manifest_sha256 IS NULL)
     OR (p_error IS NOT NULL AND length(p_error)>500) THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='The cutoff attempt state, digest, WAL position, or error is invalid.';
  END IF;
  SELECT * INTO v_row FROM bar_local.cloud_recovery_cutoff_triggers t
   WHERE t.trigger_id=p_trigger_id AND t.business_id=p_business_id AND t.authority_id=p_authority_id
     AND t.authority_epoch=p_authority_epoch FOR UPDATE;
  IF NOT FOUND OR v_row.revision<>p_expected_revision OR v_row.request_id<>p_request_id
     OR v_row.state='acknowledged' OR (v_row.manifest_sha256 IS NOT NULL AND p_manifest_sha256 IS NOT NULL
       AND v_row.manifest_sha256<>p_manifest_sha256) THEN RETURN NULL; END IF;
  v_next_state:=CASE WHEN v_row.state IN ('started','unknown') AND p_state='prepared' THEN v_row.state ELSE p_state END;
  UPDATE bar_local.cloud_recovery_cutoff_triggers
     SET state=v_next_state,revision=revision+1,
         attempt_count=attempt_count+CASE WHEN p_state='started' THEN 1 ELSE 0 END,
         manifest_sha256=COALESCE(manifest_sha256,p_manifest_sha256),
         wal_flush_lsn=COALESCE(wal_flush_lsn,p_wal_flush_lsn),
         last_error=p_error,updated_at=clock_timestamp()
   WHERE trigger_id=p_trigger_id
   RETURNING * INTO v_row;
  RETURN jsonb_build_object('trigger_id',v_row.trigger_id,'request_id',v_row.request_id,'state',v_row.state,
    'revision',v_row.revision,'attempt_count',v_row.attempt_count,'manifest_sha256',v_row.manifest_sha256,
    'wal_flush_lsn',v_row.wal_flush_lsn,'last_error',v_row.last_error);
END;
$$;
ALTER FUNCTION bar_local.service_cloud_recovery_cutoff_mark(uuid,uuid,bigint,uuid,bigint,uuid,text,text,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_cloud_recovery_cutoff_mark(uuid,uuid,bigint,uuid,bigint,uuid,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_cloud_recovery_cutoff_mark(uuid,uuid,bigint,uuid,bigint,uuid,text,text,text,text) TO bar_local_runtime;

CREATE FUNCTION bar_local.service_cloud_recovery_cutoff_ack(
  p_business_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_trigger_id uuid,p_expected_revision bigint,
  p_request_id uuid,p_manifest_sha256 text,p_acknowledgement_id uuid,p_recoverable_at timestamptz,p_confirmed_at timestamptz,
  p_cutoff_id uuid,p_covered_commit_sequence bigint,p_covered_wal_flush_lsn text
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE v_scope jsonb; v_row bar_local.cloud_recovery_cutoff_triggers%ROWTYPE;
BEGIN
  v_scope:=bar_local.service_authority();
  IF v_scope IS NULL OR COALESCE((v_scope->>'commissioned')::boolean,false) IS NOT TRUE
     OR v_scope->>'business_id' IS DISTINCT FROM p_business_id::text
     OR v_scope->>'authority_id' IS DISTINCT FROM p_authority_id::text
     OR v_scope->>'authority_epoch' IS DISTINCT FROM p_authority_epoch::text THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='AUTHORITY_FENCED: cutoff queue scope is not the current commissioned Bar authority';
  END IF;
  IF p_manifest_sha256 !~ '^[a-f0-9]{64}$' OR p_recoverable_at IS NULL OR p_confirmed_at IS NULL
     OR p_recoverable_at>p_confirmed_at OR p_confirmed_at>clock_timestamp()+interval '5 minutes'
     OR p_covered_commit_sequence IS NULL OR p_covered_commit_sequence<0
     OR p_covered_wal_flush_lsn IS NULL OR p_covered_wal_flush_lsn !~* '^[0-9A-F]{1,8}/[0-9A-F]{1,8}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='The receiver acknowledgement cutoff or coverage is invalid.';
  END IF;
  SELECT * INTO v_row FROM bar_local.cloud_recovery_cutoff_triggers t
   WHERE t.trigger_id=p_trigger_id AND t.business_id=p_business_id AND t.authority_id=p_authority_id
     AND t.authority_epoch=p_authority_epoch FOR UPDATE;
  IF NOT FOUND OR v_row.request_id<>p_request_id OR v_row.manifest_sha256<>p_manifest_sha256 THEN RETURN false; END IF;
  -- The acknowledgement must cover this exact cutoff identity, its commit
  -- sequence and (when recorded) its WAL position.
  IF p_cutoff_id IS DISTINCT FROM v_row.trigger_id
     OR p_covered_commit_sequence<v_row.commit_sequence
     OR (v_row.wal_flush_lsn IS NOT NULL AND p_covered_wal_flush_lsn::pg_lsn<v_row.wal_flush_lsn::pg_lsn) THEN
    RETURN false;
  END IF;
  IF v_row.state='acknowledged' THEN
    RETURN v_row.acknowledgement_id=p_acknowledgement_id AND v_row.recoverable_at=p_recoverable_at
       AND v_row.confirmed_at=p_confirmed_at AND v_row.covered_commit_sequence=p_covered_commit_sequence
       AND v_row.covered_wal_flush_lsn=p_covered_wal_flush_lsn;
  END IF;
  IF v_row.revision<>p_expected_revision OR v_row.state NOT IN ('started','unknown') THEN RETURN false; END IF;
  UPDATE bar_local.cloud_recovery_cutoff_triggers SET state='acknowledged',revision=revision+1,
    acknowledgement_id=p_acknowledgement_id,recoverable_at=p_recoverable_at,confirmed_at=p_confirmed_at,
    covered_commit_sequence=p_covered_commit_sequence,covered_wal_flush_lsn=p_covered_wal_flush_lsn,
    last_error=NULL,updated_at=clock_timestamp() WHERE trigger_id=p_trigger_id;
  RETURN true;
END;
$$;
ALTER FUNCTION bar_local.service_cloud_recovery_cutoff_ack(uuid,uuid,bigint,uuid,bigint,uuid,text,uuid,timestamptz,timestamptz,uuid,bigint,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_cloud_recovery_cutoff_ack(uuid,uuid,bigint,uuid,bigint,uuid,text,uuid,timestamptz,timestamptz,uuid,bigint,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_cloud_recovery_cutoff_ack(uuid,uuid,bigint,uuid,bigint,uuid,text,uuid,timestamptz,timestamptz,uuid,bigint,text) TO bar_local_runtime;

CREATE FUNCTION bar_local.service_cloud_recovery_cutoff_ack_direct(
  p_business_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_trigger_id uuid,
  p_request_id uuid,p_manifest_sha256 text,p_acknowledgement_id uuid,p_recoverable_at timestamptz,p_confirmed_at timestamptz,
  p_cutoff_id uuid,p_covered_commit_sequence bigint,p_covered_wal_flush_lsn text
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE v_scope jsonb; v_row bar_local.cloud_recovery_cutoff_triggers%ROWTYPE;
BEGIN
  v_scope:=bar_local.service_authority();
  IF v_scope IS NULL OR COALESCE((v_scope->>'commissioned')::boolean,false) IS NOT TRUE
     OR v_scope->>'business_id' IS DISTINCT FROM p_business_id::text
     OR v_scope->>'authority_id' IS DISTINCT FROM p_authority_id::text
     OR v_scope->>'authority_epoch' IS DISTINCT FROM p_authority_epoch::text THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='AUTHORITY_FENCED: cutoff queue scope is not the current commissioned Bar authority';
  END IF;
  IF p_manifest_sha256 !~ '^[a-f0-9]{64}$' OR p_recoverable_at IS NULL OR p_confirmed_at IS NULL
     OR p_recoverable_at>p_confirmed_at OR p_confirmed_at>clock_timestamp()+interval '5 minutes'
     OR p_covered_commit_sequence IS NULL OR p_covered_commit_sequence<0
     OR p_covered_wal_flush_lsn IS NULL OR p_covered_wal_flush_lsn !~* '^[0-9A-F]{1,8}/[0-9A-F]{1,8}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='The receiver acknowledgement cutoff or coverage is invalid.';
  END IF;
  SELECT * INTO v_row FROM bar_local.cloud_recovery_cutoff_triggers t
   WHERE t.trigger_id=p_trigger_id AND t.business_id=p_business_id AND t.authority_id=p_authority_id
     AND t.authority_epoch=p_authority_epoch FOR UPDATE;
  IF NOT FOUND OR v_row.request_id<>p_request_id
     OR (v_row.manifest_sha256 IS NOT NULL AND v_row.manifest_sha256<>p_manifest_sha256) THEN RETURN false; END IF;
  IF p_cutoff_id IS DISTINCT FROM v_row.trigger_id
     OR p_covered_commit_sequence<v_row.commit_sequence
     OR (v_row.wal_flush_lsn IS NOT NULL AND p_covered_wal_flush_lsn::pg_lsn<v_row.wal_flush_lsn::pg_lsn) THEN
    RETURN false;
  END IF;
  IF v_row.state='acknowledged' THEN
    RETURN v_row.acknowledgement_id=p_acknowledgement_id AND v_row.recoverable_at=p_recoverable_at
       AND v_row.confirmed_at=p_confirmed_at AND v_row.covered_commit_sequence=p_covered_commit_sequence
       AND v_row.covered_wal_flush_lsn=p_covered_wal_flush_lsn;
  END IF;
  UPDATE bar_local.cloud_recovery_cutoff_triggers SET state='acknowledged',revision=revision+1,
    manifest_sha256=COALESCE(manifest_sha256,p_manifest_sha256),
    acknowledgement_id=p_acknowledgement_id,recoverable_at=p_recoverable_at,confirmed_at=p_confirmed_at,
    covered_commit_sequence=p_covered_commit_sequence,covered_wal_flush_lsn=p_covered_wal_flush_lsn,
    last_error=NULL,updated_at=clock_timestamp() WHERE trigger_id=p_trigger_id;
  RETURN FOUND;
END;
$$;
ALTER FUNCTION bar_local.service_cloud_recovery_cutoff_ack_direct(uuid,uuid,bigint,uuid,uuid,text,uuid,timestamptz,timestamptz,uuid,bigint,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_cloud_recovery_cutoff_ack_direct(uuid,uuid,bigint,uuid,uuid,text,uuid,timestamptz,timestamptz,uuid,bigint,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_cloud_recovery_cutoff_ack_direct(uuid,uuid,bigint,uuid,uuid,text,uuid,timestamptz,timestamptz,uuid,bigint,text) TO bar_local_runtime;

CREATE FUNCTION bar_local.service_cloud_recovery_cutoff_enqueue_shutdown()
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE v_scope jsonb; v_sequence bigint; v_lsn text; v_row bar_local.cloud_recovery_cutoff_triggers%ROWTYPE;
BEGIN
  v_scope:=bar_local.service_authority();
  IF v_scope IS NULL OR COALESCE((v_scope->>'commissioned')::boolean,false) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='AUTHORITY_FENCED: shutdown cutoff requires the current commissioned Bar authority';
  END IF;
  SELECT commit_sequence INTO v_sequence FROM bar_local.authority_counter WHERE singleton FOR UPDATE;
  IF v_sequence IS NULL THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='The authority commit watermark is unavailable.'; END IF;
  v_lsn:=pg_catalog.pg_current_wal_flush_lsn()::text;
  IF v_lsn IS NULL THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='The durable WAL flush position is unavailable.'; END IF;
  INSERT INTO bar_local.cloud_recovery_cutoff_triggers(
    business_id,authority_id,authority_epoch,outlet_id,trigger_kind,operation_id,commit_sequence,wal_flush_lsn,committed_at
  ) VALUES ((v_scope->>'business_id')::uuid,(v_scope->>'authority_id')::uuid,
    (v_scope->>'authority_epoch')::bigint,NULL,'service_shutdown',NULL,v_sequence,v_lsn,clock_timestamp())
  ON CONFLICT (business_id,authority_id,authority_epoch,commit_sequence)
    WHERE trigger_kind='service_shutdown' DO NOTHING;
  SELECT * INTO v_row FROM bar_local.cloud_recovery_cutoff_triggers t
   WHERE t.business_id=(v_scope->>'business_id')::uuid AND t.authority_id=(v_scope->>'authority_id')::uuid
     AND t.authority_epoch=(v_scope->>'authority_epoch')::bigint AND t.trigger_kind='service_shutdown'
     AND t.commit_sequence=v_sequence;
  RETURN jsonb_build_object('trigger_id',v_row.trigger_id,'request_id',v_row.request_id,
    'business_id',v_row.business_id,'authority_id',v_row.authority_id,'authority_epoch',v_row.authority_epoch,
    'commit_sequence',v_row.commit_sequence,'wal_flush_lsn',v_row.wal_flush_lsn,'committed_at',v_row.committed_at,
    'state',v_row.state,'revision',v_row.revision);
END;
$$;
ALTER FUNCTION bar_local.service_cloud_recovery_cutoff_enqueue_shutdown() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_cloud_recovery_cutoff_enqueue_shutdown() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_cloud_recovery_cutoff_enqueue_shutdown() TO bar_local_runtime;

CREATE FUNCTION bar_local.service_cloud_recovery_cutoff_enqueue_desktop_quit()
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE v_scope jsonb; v_sequence bigint; v_lsn text; v_row bar_local.cloud_recovery_cutoff_triggers%ROWTYPE;
BEGIN
  v_scope:=bar_local.service_authority();
  IF v_scope IS NULL OR COALESCE((v_scope->>'commissioned')::boolean,false) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='AUTHORITY_FENCED: desktop-close cutoff requires the current commissioned Bar authority';
  END IF;
  -- Serialize with business mutations so the captured flush position is a true
  -- lower bound for the recorded commit sequence.
  SELECT commit_sequence INTO v_sequence FROM bar_local.authority_counter WHERE singleton FOR UPDATE;
  IF v_sequence IS NULL THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='The authority commit watermark is unavailable.'; END IF;
  v_lsn:=pg_catalog.pg_current_wal_flush_lsn()::text;
  IF v_lsn IS NULL THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='The durable WAL flush position is unavailable.'; END IF;
  INSERT INTO bar_local.cloud_recovery_cutoff_triggers(
    business_id,authority_id,authority_epoch,outlet_id,trigger_kind,operation_id,commit_sequence,wal_flush_lsn,committed_at
  ) VALUES ((v_scope->>'business_id')::uuid,(v_scope->>'authority_id')::uuid,
    (v_scope->>'authority_epoch')::bigint,NULL,'desktop_quit',NULL,v_sequence,v_lsn,clock_timestamp())
  ON CONFLICT (business_id,authority_id,authority_epoch,commit_sequence)
    WHERE trigger_kind='desktop_quit' DO NOTHING;
  SELECT * INTO v_row FROM bar_local.cloud_recovery_cutoff_triggers t
   WHERE t.business_id=(v_scope->>'business_id')::uuid AND t.authority_id=(v_scope->>'authority_id')::uuid
     AND t.authority_epoch=(v_scope->>'authority_epoch')::bigint AND t.trigger_kind='desktop_quit'
     AND t.commit_sequence=v_sequence;
  RETURN jsonb_build_object('trigger_id',v_row.trigger_id,'request_id',v_row.request_id,
    'business_id',v_row.business_id,'authority_id',v_row.authority_id,'authority_epoch',v_row.authority_epoch,
    'commit_sequence',v_row.commit_sequence,'wal_flush_lsn',v_row.wal_flush_lsn,'committed_at',v_row.committed_at,
    'state',v_row.state,'revision',v_row.revision);
END;
$$;
ALTER FUNCTION bar_local.service_cloud_recovery_cutoff_enqueue_desktop_quit() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_cloud_recovery_cutoff_enqueue_desktop_quit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_cloud_recovery_cutoff_enqueue_desktop_quit() TO bar_local_runtime;

COMMIT;
