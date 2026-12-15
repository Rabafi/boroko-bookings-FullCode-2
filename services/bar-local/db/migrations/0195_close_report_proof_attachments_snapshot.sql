-- Bind submitted cash-up proof metadata to the same immutable close-report
-- snapshot that managers review and export. File bytes remain available only
-- through the scoped proof-content query; the report contains their digests.
DO $migration$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  v_old := $old$      'decision_reason',q.decision_reason
    ) ORDER BY q.submitted_at,q.id),'[]'::jsonb)$old$;
  v_new := $new$      'decision_reason',q.decision_reason,
      'proof_attachments',COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'attachment_id',a.id,
          'file_name',a.file_name,
          'mime_type',a.mime_type,
          'byte_count',a.byte_count,
          'sha256',a.sha256,
          'uploaded_by',a.uploaded_by,
          'operation_id',a.operation_id,
          'created_at',a.created_at
        ) ORDER BY a.created_at,a.id)
          FROM bar_local.cashup_proof_attachments a
         WHERE a.business_id=q.business_id
           AND a.outlet_id=q.outlet_id
           AND a.cashup_id=q.id
      ),'[]'::jsonb)
    ) ORDER BY q.submitted_at,q.id),'[]'::jsonb)$new$;

  -- 0154 keeps the original JSON-producing function under this name. Later
  -- migrations rename only successive wrappers that call it, so amend the
  -- core projection before those wrappers compute the final content hash.
  v_definition:=pg_get_functiondef(
    'bar_local.close_of_night_report_before_manager_approval(text,uuid,uuid,bigint,jsonb)'::regprocedure);
  IF position(v_old in v_definition)=0 THEN
    RAISE EXCEPTION 'close-report cash-up proof projection source was not found in the 0154 core';
  END IF;
  IF length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'close-report cash-up proof projection substring is not unique';
  END IF;
  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
END;
$migration$;

-- The transformed function retains its original owner, volatility and grants.
