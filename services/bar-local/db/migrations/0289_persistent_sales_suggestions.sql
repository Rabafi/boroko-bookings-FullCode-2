-- Derived, disposable projections. Source facts remain the committed sale ledger.
-- Old contexts did not record the timezone and cannot establish comparable periods.
ALTER TABLE bar_local.sale_suggestion_context ADD COLUMN time_zone text;
CREATE OR REPLACE FUNCTION bar_local.capture_sale_suggestion_context()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE v_zone text;
BEGIN
  IF NEW.original_sale_id IS NOT NULL OR NEW.total <= 0 OR NEW.status <> 'completed' THEN RETURN NEW; END IF;
  SELECT NULLIF(value #>> '{}', '') INTO v_zone
    FROM bar_local.settings WHERE key = 'timezone';
  IF v_zone IS NULL THEN RETURN NEW; END IF;
  BEGIN
    PERFORM timezone(v_zone, now());
  EXCEPTION WHEN invalid_parameter_value THEN
    -- Optional evidence must never prevent a legitimate sale.
    RETURN NEW;
  END;
  INSERT INTO bar_local.sale_suggestion_context(sale_id, catalogue_version, service_bucket, time_zone)
  SELECT NEW.id, catalogue_version, floor(extract(hour FROM NEW.created_at AT TIME ZONE v_zone) / 6)::smallint, v_zone
    FROM bar_local.authority WHERE singleton;
  RETURN NEW;
END;
$$;

CREATE TABLE bar_local.sale_suggestion_sources (
  business_id uuid NOT NULL, outlet_id uuid NOT NULL, source_revision bigint NOT NULL,
  PRIMARY KEY (business_id, outlet_id)
);
CREATE TABLE bar_local.sale_suggestion_aggregates (
  business_id uuid NOT NULL, outlet_id uuid NOT NULL, source_revision bigint NOT NULL,
  catalogue_version bigint NOT NULL, time_zone text NOT NULL, business_date date NOT NULL,
  coverage_complete boolean NOT NULL, buckets jsonb NOT NULL, built_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, outlet_id)
);
REVOKE ALL ON bar_local.sale_suggestion_sources, bar_local.sale_suggestion_aggregates FROM PUBLIC, bar_local_runtime;
INSERT INTO bar_local.sale_suggestion_sources(business_id, outlet_id, source_revision)
SELECT business_id, outlet_id, max(commit_sequence) FROM bar_local.operations
WHERE status = 'committed' AND commit_sequence IS NOT NULL
  AND command IN ('sale.commit', 'tab.settle', 'sale.return', 'sale.void', 'sale.correct_after_close')
GROUP BY business_id, outlet_id;

-- The commit receipt and source revision advance in the same transaction. A
-- replay returns the existing receipt and never advances the source again.
CREATE FUNCTION bar_local.invalidate_sale_suggestions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF NEW.status = 'committed' AND NEW.commit_sequence IS NOT NULL
     AND NEW.command IN ('sale.commit', 'tab.settle', 'sale.return', 'sale.void', 'sale.correct_after_close') THEN
    INSERT INTO bar_local.sale_suggestion_sources(business_id, outlet_id, source_revision)
    VALUES (NEW.business_id, NEW.outlet_id, NEW.commit_sequence)
    ON CONFLICT (business_id, outlet_id) DO UPDATE
      SET source_revision = greatest(bar_local.sale_suggestion_sources.source_revision, EXCLUDED.source_revision);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invalidate_sale_suggestions AFTER INSERT OR UPDATE OF status, commit_sequence ON bar_local.operations
FOR EACH ROW EXECUTE FUNCTION bar_local.invalidate_sale_suggestions();
REVOKE ALL ON FUNCTION bar_local.invalidate_sale_suggestions() FROM PUBLIC, bar_local_runtime;

-- Called only by the local background worker. One bounded outlet per call.
-- Rebuild from immutable source identities without retaining any basket rows.
CREATE FUNCTION bar_local.service_refresh_sale_suggestions() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_source record;
  v_version bigint;
  v_zone text;
  v_date date;
  v_count integer;
  v_invalid boolean;
  v_buckets jsonb := '{}'::jsonb;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('bar-sale-suggestions-rebuild', 0)) THEN RETURN false; END IF;
  SELECT catalogue_version INTO v_version FROM bar_local.authority WHERE singleton;
  SELECT NULLIF(value #>> '{}', '') INTO v_zone
    FROM bar_local.settings WHERE key = 'timezone';
  IF v_zone IS NULL THEN RETURN false; END IF;
  BEGIN
    v_date := (now() AT TIME ZONE v_zone)::date;
  EXCEPTION WHEN invalid_parameter_value THEN RETURN false;
  END;
  SELECT s.* INTO v_source FROM bar_local.sale_suggestion_sources s
    LEFT JOIN bar_local.sale_suggestion_aggregates a USING (business_id, outlet_id)
    WHERE a.source_revision IS DISTINCT FROM s.source_revision OR a.catalogue_version IS DISTINCT FROM v_version
      OR a.time_zone IS DISTINCT FROM v_zone OR a.business_date IS DISTINCT FROM v_date
    ORDER BY a.built_at NULLS FIRST, s.business_id, s.outlet_id LIMIT 1;
  IF NOT FOUND OR v_version IS NULL THEN RETURN false; END IF;

  -- At most 2,001 eligible baskets are inspected. Unknown or excessive
  -- coverage suppresses the entire projection instead of publishing a sample.
  WITH eligible AS MATERIALIZED (
    SELECT s.id, x.service_bucket FROM bar_local.sales s
    JOIN bar_local.sale_suggestion_context x ON x.sale_id = s.id
    JOIN bar_local.operations o ON o.operation_id = s.operation_id
    WHERE s.business_id = v_source.business_id AND s.outlet_id = v_source.outlet_id
      AND s.business_date >= v_date - 90 AND s.business_date < v_date
      AND x.catalogue_version = v_version AND x.time_zone = v_zone
      AND s.status IN ('completed', 'returned') AND s.original_sale_id IS NULL AND s.total > 0
      AND o.status = 'committed' AND o.command IN ('sale.commit', 'tab.settle')
      AND o.business_id = s.business_id AND o.outlet_id = s.outlet_id
    ORDER BY s.business_date DESC, s.id DESC LIMIT 2001
  ), checked AS (
    SELECT e.id, count(l.id) AS n,
      bool_and(l.quantity > 0 AND l.returned_quantity >= 0 AND l.returned_quantity <= l.quantity
        AND l.returned_quantity + COALESCE(r.quantity, 0) <= l.quantity) AS valid
    FROM eligible e LEFT JOIN bar_local.sale_lines l ON l.sale_id = e.id
    LEFT JOIN LATERAL (SELECT sum(a.quantity) AS quantity FROM bar_local.sale_return_line_allocations a
      WHERE a.original_sale_line_id = l.id AND a.post_close_operation_id IS NOT NULL) r ON true
    GROUP BY e.id
  ) SELECT count(*)::integer, COALESCE(bool_or(n = 0 OR n > 20 OR valid IS NOT TRUE), false)
    INTO v_count, v_invalid FROM checked;

  IF v_count <= 2000 AND NOT v_invalid THEN
    WITH eligible AS MATERIALIZED (
      SELECT s.id, x.service_bucket FROM bar_local.sales s
      JOIN bar_local.sale_suggestion_context x ON x.sale_id = s.id
      JOIN bar_local.operations o ON o.operation_id = s.operation_id
      WHERE s.business_id = v_source.business_id AND s.outlet_id = v_source.outlet_id
        AND s.business_date >= v_date - 90 AND s.business_date < v_date
        AND x.catalogue_version = v_version AND x.time_zone = v_zone
        AND s.status IN ('completed', 'returned') AND s.original_sale_id IS NULL AND s.total > 0
        AND o.status = 'committed' AND o.command IN ('sale.commit', 'tab.settle')
        AND o.business_id = s.business_id AND o.outlet_id = s.outlet_id
    ), items AS MATERIALIZED (
      SELECT DISTINCT e.id AS basket, e.service_bucket AS bucket, l.product_id
      FROM eligible e JOIN bar_local.sale_lines l ON l.sale_id = e.id
      LEFT JOIN LATERAL (SELECT sum(a.quantity) AS quantity FROM bar_local.sale_return_line_allocations a
        WHERE a.original_sale_line_id = l.id AND a.post_close_operation_id IS NOT NULL) r ON true
      WHERE l.returned_quantity + COALESCE(r.quantity, 0) < l.quantity
    ), counts AS (
      SELECT bucket, product_id, count(*) AS n FROM items GROUP BY bucket, product_id
    ), pairs AS (
      SELECT a.bucket, a.product_id AS anchor, b.product_id AS candidate, count(*) AS together
      FROM items a JOIN items b ON a.basket = b.basket AND a.product_id <> b.product_id
      GROUP BY a.bucket, a.product_id, b.product_id HAVING count(*) >= 5
    ), ranked AS (
      SELECT p.bucket, p.anchor, p.candidate,
        row_number() OVER (PARTITION BY p.bucket, p.anchor ORDER BY p.together::numeric / b.n DESC, p.candidate) AS rank
      FROM pairs p JOIN counts a ON a.bucket = p.bucket AND a.product_id = p.anchor AND a.n >= 20
      JOIN counts b ON b.bucket = p.bucket AND b.product_id = p.candidate
    ), grouped AS (
      SELECT bucket, anchor, jsonb_agg(candidate ORDER BY rank) AS candidates FROM ranked WHERE rank <= 3 GROUP BY bucket, anchor
    ), all_buckets AS (SELECT generate_series(0, 3) AS bucket), projected AS (
      SELECT t.bucket, jsonb_build_object(
        'candidates', COALESCE((SELECT jsonb_object_agg(anchor::text, candidates) FROM grouped g WHERE g.bucket = t.bucket), '{}'::jsonb),
        'period_favourites', COALESCE((SELECT jsonb_agg(product_id ORDER BY n DESC, product_id) FROM
          (SELECT product_id, n FROM counts c WHERE c.bucket = t.bucket AND n >= 20 ORDER BY n DESC, product_id LIMIT 3) q), '[]'::jsonb)
      ) AS data FROM all_buckets t
    ) SELECT jsonb_object_agg(bucket::text, data) INTO v_buckets FROM projected;
  END IF;
  INSERT INTO bar_local.sale_suggestion_aggregates
    (business_id, outlet_id, source_revision, catalogue_version, time_zone, business_date, coverage_complete, buckets, built_at)
  VALUES (v_source.business_id, v_source.outlet_id, v_source.source_revision, v_version, v_zone, v_date,
    v_count <= 2000 AND NOT v_invalid, v_buckets, now())
  ON CONFLICT (business_id, outlet_id) DO UPDATE SET source_revision = EXCLUDED.source_revision,
    catalogue_version = EXCLUDED.catalogue_version, time_zone = EXCLUDED.time_zone, business_date = EXCLUDED.business_date,
    coverage_complete = EXCLUDED.coverage_complete, buckets = EXCLUDED.buckets, built_at = EXCLUDED.built_at;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.service_refresh_sale_suggestions() FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.service_refresh_sale_suggestions() TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES ('service_refresh_sale_suggestions') ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION bar_local.query_sales_suggestions(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  v_zone text;
  v_version bigint;
  v_bucket integer;
  v_date date;
  v_watermark bigint;
  v_source bigint;
  a bar_local.sale_suggestion_aggregates;
  v_available boolean;
BEGIN
  c := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities, 'pos.view');
  SELECT NULLIF(value #>> '{}', '') INTO v_zone FROM bar_local.settings WHERE key = 'timezone';
  IF v_zone IS NOT NULL THEN
    BEGIN
      v_date := (now() AT TIME ZONE v_zone)::date;
      v_bucket := floor(extract(hour FROM now() AT TIME ZONE v_zone) / 6)::integer;
    EXCEPTION WHEN invalid_parameter_value THEN v_zone := NULL;
    END;
  END IF;
  SELECT catalogue_version INTO v_version FROM bar_local.authority WHERE singleton;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  SELECT source_revision INTO v_source FROM bar_local.sale_suggestion_sources
    WHERE business_id = c.business_id AND outlet_id = c.outlet_id;
  SELECT * INTO a FROM bar_local.sale_suggestion_aggregates WHERE business_id = c.business_id AND outlet_id = c.outlet_id;
  v_available := COALESCE(a.coverage_complete AND a.source_revision = v_source AND a.catalogue_version = v_version
    AND a.time_zone = v_zone AND a.business_date = v_date, false);
  RETURN jsonb_build_object(
    'data', jsonb_build_object('catalogue_version', v_version::text, 'bucket', v_bucket::text,
      'source_revision', a.source_revision::text, 'from_date', v_date - 90, 'through_date', v_date - 1,
      'available', v_available, 'candidates', CASE WHEN v_available THEN a.buckets->v_bucket::text->'candidates' ELSE '{}'::jsonb END,
      'period_favourites', CASE WHEN v_available THEN a.buckets->v_bucket::text->'period_favourites' ELSE '[]'::jsonb END,
      'valid_until', ((date_trunc('day', now() AT TIME ZONE v_zone) + ((v_bucket + 1) * 6) * interval '1 hour') AT TIME ZONE v_zone)),
    'scope', jsonb_build_object('business_id', c.business_id, 'outlet_id', c.outlet_id,
      'actor_staff_id', c.staff_id, 'device_id', c.device_id, 'role', c.role),
    'snapshot_watermark', v_watermark, 'complete', true, 'unavailable', '[]'::jsonb,
    'pagination', jsonb_build_object('has_more', false, 'next_cursor', NULL),
    'as_of', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;
