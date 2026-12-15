-- Durable per-Bar cloud recovery scheduler state. This record contains no
-- bearer tokens, signing keys, encryption keys, database dumps, or artifacts.
BEGIN;

CREATE TABLE bar_local.cloud_recovery_schedule_state (
  business_id uuid NOT NULL REFERENCES bar_local.business(id) ON DELETE RESTRICT,
  authority_id uuid NOT NULL,
  authority_epoch bigint NOT NULL CHECK (authority_epoch >= 0),
  revision bigint NOT NULL CHECK (revision >= 0),
  checkpoint jsonb NOT NULL CHECK (jsonb_typeof(checkpoint) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (business_id, authority_id, authority_epoch)
);

ALTER TABLE bar_local.cloud_recovery_schedule_state OWNER TO bar_local_migrator;
REVOKE ALL ON TABLE bar_local.cloud_recovery_schedule_state FROM PUBLIC, bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.service_cloud_recovery_schedule_read(
  p_business_id uuid,
  p_authority_id uuid,
  p_authority_epoch bigint
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_scope jsonb;
  v_checkpoint jsonb;
BEGIN
  v_scope := bar_local.service_authority();
  IF v_scope IS NULL
     OR COALESCE((v_scope->>'commissioned')::boolean, false) IS NOT TRUE
     OR v_scope->>'business_id' IS DISTINCT FROM p_business_id::text
     OR v_scope->>'authority_id' IS DISTINCT FROM p_authority_id::text
     OR v_scope->>'authority_epoch' IS DISTINCT FROM p_authority_epoch::text THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'AUTHORITY_FENCED: cloud recovery schedule scope is not the current commissioned Bar authority';
  END IF;
  SELECT s.checkpoint INTO v_checkpoint
    FROM bar_local.cloud_recovery_schedule_state AS s
   WHERE s.business_id = p_business_id
     AND s.authority_id = p_authority_id
     AND s.authority_epoch = p_authority_epoch;
  RETURN v_checkpoint;
END;
$$;

ALTER FUNCTION bar_local.service_cloud_recovery_schedule_read(uuid,uuid,bigint) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_cloud_recovery_schedule_read(uuid,uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_cloud_recovery_schedule_read(uuid,uuid,bigint) TO bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.service_cloud_recovery_schedule_cas(
  p_business_id uuid,
  p_authority_id uuid,
  p_authority_epoch bigint,
  p_expected_revision bigint,
  p_checkpoint jsonb
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_scope jsonb;
  v_revision bigint;
  v_saved integer;
  v_attempt jsonb;
  v_ack jsonb;
BEGIN
  v_scope := bar_local.service_authority();
  IF v_scope IS NULL
     OR COALESCE((v_scope->>'commissioned')::boolean, false) IS NOT TRUE
     OR v_scope->>'business_id' IS DISTINCT FROM p_business_id::text
     OR v_scope->>'authority_id' IS DISTINCT FROM p_authority_id::text
     OR v_scope->>'authority_epoch' IS DISTINCT FROM p_authority_epoch::text THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'AUTHORITY_FENCED: cloud recovery schedule scope is not the current commissioned Bar authority';
  END IF;
  IF p_expected_revision IS NOT NULL AND p_expected_revision < 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The expected cloud recovery schedule revision is invalid.';
  END IF;
  IF p_checkpoint IS NULL OR jsonb_typeof(p_checkpoint) IS DISTINCT FROM 'object'
     OR NOT (p_checkpoint ?& ARRAY['schema','business_id','authority_id','authority_epoch','revision','next_due_at','attempt','last_acknowledgement','last_error'])
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_checkpoint) AS k(key)
                 WHERE k.key NOT IN ('schema','business_id','authority_id','authority_epoch','revision','next_due_at','attempt','last_acknowledgement','last_error')) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The cloud recovery schedule checkpoint has unexpected or missing fields.';
  END IF;
  IF jsonb_typeof(p_checkpoint->'schema') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_checkpoint->'business_id') IS DISTINCT FROM 'string'
     OR jsonb_typeof(p_checkpoint->'authority_id') IS DISTINCT FROM 'string'
     OR jsonb_typeof(p_checkpoint->'authority_epoch') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_checkpoint->'revision') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_checkpoint->'next_due_at') IS DISTINCT FROM 'string'
     OR NOT (p_checkpoint->'attempt' = 'null'::jsonb OR jsonb_typeof(p_checkpoint->'attempt') = 'object')
     OR NOT (p_checkpoint->'last_acknowledgement' = 'null'::jsonb OR jsonb_typeof(p_checkpoint->'last_acknowledgement') = 'object')
     OR NOT (p_checkpoint->'last_error' = 'null'::jsonb OR jsonb_typeof(p_checkpoint->'last_error') = 'string')
     OR p_checkpoint->>'schema' IS DISTINCT FROM '1'
     OR p_checkpoint->>'business_id' IS DISTINCT FROM p_business_id::text
     OR p_checkpoint->>'authority_id' IS DISTINCT FROM p_authority_id::text
     OR p_checkpoint->>'authority_epoch' IS DISTINCT FROM p_authority_epoch::text THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The cloud recovery checkpoint does not match its Bar authority scope.';
  END IF;
  BEGIN
    IF COALESCE(p_checkpoint->>'revision','') !~ '^(0|[1-9][0-9]{0,15})$' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The cloud recovery schedule revision must be a non-negative integer.';
    END IF;
    v_revision := (p_checkpoint->>'revision')::bigint;
    IF p_checkpoint->>'next_due_at' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The cloud recovery next-due timestamp is invalid.';
    END IF;
    PERFORM (p_checkpoint->>'next_due_at')::timestamptz;
  EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The cloud recovery checkpoint revision or due timestamp is invalid.';
  END;
  IF v_revision <> (CASE WHEN p_expected_revision IS NULL THEN 0 ELSE p_expected_revision + 1 END)
     OR p_checkpoint->>'last_error' IS NOT NULL AND (jsonb_typeof(p_checkpoint->'last_error') IS DISTINCT FROM 'string' OR length(p_checkpoint->>'last_error') > 500)
     OR NOT (p_checkpoint->'last_error' = 'null'::jsonb OR jsonb_typeof(p_checkpoint->'last_error') = 'string') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The cloud recovery checkpoint revision or error field is invalid.';
  END IF;

  v_attempt := p_checkpoint->'attempt';
  IF v_attempt <> 'null'::jsonb THEN
    IF jsonb_typeof(v_attempt) IS DISTINCT FROM 'object'
       OR NOT (v_attempt ?& ARRAY['request_id','state','selected_at','started_at','attempt_count','manifest_sha256','last_error'])
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_attempt) AS k(key)
                   WHERE k.key NOT IN ('request_id','state','selected_at','started_at','attempt_count','manifest_sha256','last_error'))
       OR jsonb_typeof(v_attempt->'request_id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_attempt->'state') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_attempt->'selected_at') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_attempt->'attempt_count') IS DISTINCT FROM 'number'
       OR v_attempt->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR v_attempt->>'state' NOT IN ('selected','prepared','started','unknown')
       OR v_attempt->>'selected_at' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$'
       OR NOT (v_attempt->'started_at' = 'null'::jsonb OR jsonb_typeof(v_attempt->'started_at') = 'string' AND v_attempt->>'started_at' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$')
       OR COALESCE(v_attempt->>'attempt_count','') !~ '^(0|[1-9][0-9]{0,8})$'
       OR NOT (v_attempt->'manifest_sha256' = 'null'::jsonb OR jsonb_typeof(v_attempt->'manifest_sha256') = 'string' AND v_attempt->>'manifest_sha256' ~ '^[a-f0-9]{64}$')
       OR v_attempt->>'state' IN ('prepared','started','unknown') AND v_attempt->'manifest_sha256' = 'null'::jsonb
       OR NOT (v_attempt->'last_error' = 'null'::jsonb OR jsonb_typeof(v_attempt->'last_error') = 'string' AND length(v_attempt->>'last_error') <= 500) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The cloud recovery checkpoint attempt is malformed or contains unsupported fields.';
    END IF;
    PERFORM (v_attempt->>'selected_at')::timestamptz;
    IF v_attempt->'started_at' <> 'null'::jsonb THEN PERFORM (v_attempt->>'started_at')::timestamptz; END IF;
  END IF;

  v_ack := p_checkpoint->'last_acknowledgement';
  IF v_ack <> 'null'::jsonb THEN
    IF jsonb_typeof(v_ack) IS DISTINCT FROM 'object'
       OR NOT (v_ack ?& ARRAY['acknowledgement_id','request_id','manifest_sha256','recoverable_at','confirmed_at'])
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_ack) AS k(key)
                   WHERE k.key NOT IN ('acknowledgement_id','request_id','manifest_sha256','recoverable_at','confirmed_at'))
       OR jsonb_typeof(v_ack->'acknowledgement_id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_ack->'request_id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_ack->'manifest_sha256') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_ack->'recoverable_at') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_ack->'confirmed_at') IS DISTINCT FROM 'string'
       OR v_ack->>'acknowledgement_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR v_ack->>'request_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR v_ack->>'manifest_sha256' !~ '^[a-f0-9]{64}$'
       OR v_ack->>'recoverable_at' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$'
       OR v_ack->>'confirmed_at' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The cloud recovery checkpoint acknowledgement is incomplete or invalid.';
    END IF;
    PERFORM (v_ack->>'recoverable_at')::timestamptz;
    PERFORM (v_ack->>'confirmed_at')::timestamptz;
  END IF;

  IF p_expected_revision IS NULL THEN
    INSERT INTO bar_local.cloud_recovery_schedule_state(business_id,authority_id,authority_epoch,revision,checkpoint,updated_at)
    VALUES (p_business_id,p_authority_id,p_authority_epoch,v_revision,p_checkpoint,clock_timestamp())
    ON CONFLICT (business_id,authority_id,authority_epoch) DO NOTHING;
    GET DIAGNOSTICS v_saved = ROW_COUNT;
  ELSE
    UPDATE bar_local.cloud_recovery_schedule_state
       SET revision = v_revision, checkpoint = p_checkpoint, updated_at = clock_timestamp()
     WHERE business_id = p_business_id AND authority_id = p_authority_id AND authority_epoch = p_authority_epoch
       AND revision = p_expected_revision;
    GET DIAGNOSTICS v_saved = ROW_COUNT;
  END IF;
  RETURN v_saved = 1;
END;
$$;

ALTER FUNCTION bar_local.service_cloud_recovery_schedule_cas(uuid,uuid,bigint,bigint,jsonb) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.service_cloud_recovery_schedule_cas(uuid,uuid,bigint,bigint,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_cloud_recovery_schedule_cas(uuid,uuid,bigint,bigint,jsonb) TO bar_local_runtime;

COMMIT;
