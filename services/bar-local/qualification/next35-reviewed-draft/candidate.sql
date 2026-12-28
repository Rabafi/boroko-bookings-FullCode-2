-- UNINSTALLED NEXT35 overlay. Requires the forecast integration and its
-- observation candidates. The live-till fence remains fail-closed.
CREATE TABLE bar_local.stock_forecast_draft_revisions (
  draft_id uuid NOT NULL REFERENCES bar_local.stock_forecast_drafts(id),
  version integer NOT NULL CHECK (version>0),
  review_id uuid NOT NULL UNIQUE REFERENCES bar_local.stock_forecast_reviews(id),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  owner_staff_id uuid NOT NULL REFERENCES bar_local.staff(id),
  source_watermark bigint NOT NULL CHECK (source_watermark>=0),
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines)='array' AND jsonb_array_length(lines) BETWEEN 1 AND 100),
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (draft_id,version)
);
CREATE TRIGGER stock_forecast_draft_revision_immutable BEFORE UPDATE OR DELETE
  ON bar_local.stock_forecast_draft_revisions FOR EACH ROW
  EXECUTE FUNCTION bar_local.stock_observation_immutable();
ALTER TABLE bar_local.stock_forecast_draft_revisions OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.stock_forecast_draft_revisions FROM PUBLIC,bar_local_runtime;

CREATE OR REPLACE FUNCTION bar_local.cmd_stock_forecast_draft_save(t text,dev uuid,e jsonb,h text,a_hash text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE c bar_local.session_context; cl record; seq record; r bar_local.stock_forecast_reviews%ROWTYPE;
  draft bar_local.stock_forecast_drafts%ROWTYPE; line jsonb; facts jsonb; result jsonb; receipt jsonb;
  code text; message text; err jsonb; p uuid;
BEGIN
  IF e->>'command' IS DISTINCT FROM 'stock.forecast_draft.save' THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Invalid forecast draft command.'); END IF;
  c:=bar_local.current_session(t,dev,(e->>'authority_id')::uuid,(e->>'authority_epoch')::bigint,
    (e->>'business_id')::uuid,(e->>'outlet_id')::uuid);
  PERFORM bar_local.assert_capability(c.capabilities,'inventory.manage');
  PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
  IF c.role<>'owner' THEN
    PERFORM bar_local.raise_business('CAPABILITY_DENIED','Only the owner may confirm a reviewed draft.'); END IF;
  SELECT * INTO cl FROM bar_local.claim_operation(c,e,h);
  IF cl.replayed THEN
    IF cl.operation_status='committed' THEN RETURN jsonb_build_object('ok',true,'outcome','committed_local','replayed',true,'receipt',cl.receipt,'result',cl.result); END IF;
    RETURN jsonb_build_object('ok',false,'outcome','refused','replayed',true,'error',cl.error);
  END IF;
  SELECT * INTO seq FROM bar_local.allocate_sequence();
  BEGIN
    IF jsonb_typeof(e->'payload') IS DISTINCT FROM 'object'
      OR e->'payload'->'owner_confirmed' IS DISTINCT FROM 'true'::jsonb
      OR jsonb_typeof(e->'payload'->'review_id') IS DISTINCT FROM 'string'
      OR coalesce(e->'payload'->>'review_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      OR EXISTS(SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(e->'payload')='object'
        THEN e->'payload' ELSE '{}'::jsonb END) k WHERE k NOT IN ('review_id','owner_confirmed'))
    THEN PERFORM bar_local.raise_business('REVIEW_REQUIRED','Confirm the exact reviewed draft before saving.'); END IF;
    SELECT * INTO r FROM bar_local.stock_forecast_reviews WHERE id=(e->'payload'->>'review_id')::uuid
      AND business_id=c.business_id AND outlet_id=c.outlet_id AND actor_staff_id=c.staff_id AND device_id=c.device_id
      AND authority_id=(e->>'authority_id')::uuid AND authority_epoch=(e->>'authority_epoch')::bigint;
    IF NOT FOUND OR r.expires_at<=clock_timestamp() THEN
      PERFORM bar_local.raise_business('RECOMMENDATION_STALE','Review the forecast again before saving.'); END IF;
    IF r.review_start IS DISTINCT FROM bar_local.stock_forecast_business_day(c.business_id,c.outlet_id) THEN
      PERFORM bar_local.raise_business('RECOMMENDATION_STALE','The business day changed. Review the forecast again.'); END IF;
    IF seq.commit_sequence IS DISTINCT FROM r.source_watermark+1 THEN
      PERFORM bar_local.raise_business('RECOMMENDATION_STALE','The forecast changed. Review it again.'); END IF;
    -- Serialize creation even when no draft row exists yet.
    PERFORM pg_advisory_xact_lock(hashtextextended(c.business_id::text||':'||c.outlet_id::text||':'||
      r.supplier_id::text||':'||r.review_start::text||':'||r.review_end::text,3500035));
    SELECT * INTO draft FROM bar_local.stock_forecast_drafts WHERE business_id=c.business_id AND outlet_id=c.outlet_id
      AND supplier_id=r.supplier_id AND review_start=r.review_start AND review_end=r.review_end FOR UPDATE;
    IF coalesce(draft.version,0)<>r.expected_draft_version THEN
      PERFORM bar_local.raise_business('VERSION_CONFLICT','A draft already changed. Review the current draft.'); END IF;
    FOR line IN SELECT value FROM jsonb_array_elements(r.lines) ORDER BY value->>'product_id' LOOP
      p:=(line->>'product_id')::uuid;
      PERFORM 1 FROM bar_local.products WHERE business_id=c.business_id AND id=p FOR SHARE;
      PERFORM pg_advisory_xact_lock(hashtextextended(c.business_id::text||':'||c.outlet_id::text||':'||p::text,3500296));
      facts:=bar_local.stock_forecast_facts(c.business_id,c.outlet_id,p,r.supplier_id,r.review_start);
      IF facts IS NULL OR facts IS DISTINCT FROM line->'facts' THEN
        PERFORM bar_local.raise_business('RECOMMENDATION_STALE','Stock or supplier changed. Review the forecast again.'); END IF;
    END LOOP;
    PERFORM bar_local.assert_stock_forecast_live_till_fence(r.id,c.device_id);
    INSERT INTO bar_local.stock_forecast_drafts(business_id,outlet_id,supplier_id,review_start,review_end,version,lines,last_operation_id)
      VALUES(c.business_id,c.outlet_id,r.supplier_id,r.review_start,r.review_end,1,r.lines,(e->>'operation_id')::uuid)
      ON CONFLICT (business_id,outlet_id,supplier_id,review_start,review_end) DO UPDATE
      SET version=bar_local.stock_forecast_drafts.version+1,lines=excluded.lines,
        last_operation_id=excluded.last_operation_id,updated_at=clock_timestamp() RETURNING * INTO draft;
    INSERT INTO bar_local.stock_forecast_draft_revisions
      (draft_id,version,review_id,operation_id,owner_staff_id,source_watermark,lines)
      VALUES(draft.id,draft.version,r.id,(e->>'operation_id')::uuid,c.staff_id,r.source_watermark,r.lines);
    result:=jsonb_build_object('draft_id',draft.id,'version',draft.version,'status','draft','supplier_id',r.supplier_id);
    PERFORM bar_local.audit_row(c.business_id,c.outlet_id,c.staff_id,c.device_id,'stock.forecast_draft.save',
      (e->>'operation_id')::uuid,NULL,result||jsonb_build_object('review_id',r.id,'owner_confirmed',true,'source_watermark',r.source_watermark));
    receipt:=bar_local.finish_committed((e->>'operation_id')::uuid,seq.commit_sequence,result,result,
      jsonb_build_array(jsonb_build_object('event_type','stock.forecast_draft.save','payload',result)),bar_local.current_business_date());
    RETURN jsonb_build_object('ok',true,'outcome','committed_local','receipt',receipt,'result',result);
  EXCEPTION WHEN SQLSTATE 'BL001' THEN
    GET STACKED DIAGNOSTICS code=PG_EXCEPTION_DETAIL,message=MESSAGE_TEXT;
    err:=bar_local.record_refusal((e->>'operation_id')::uuid,code,message);
    RETURN jsonb_build_object('ok',false,'outcome','refused','error',err);
  END;
END;
$$;
ALTER FUNCTION bar_local.cmd_stock_forecast_draft_save(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_forecast_draft_save(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
