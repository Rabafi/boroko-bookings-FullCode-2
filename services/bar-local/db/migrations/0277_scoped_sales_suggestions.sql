-- Capture only facts known at the time of a new sale. Historical sales have
-- no catalogue or local service-period snapshot and are deliberately excluded.
CREATE TABLE bar_local.sale_suggestion_context (
  sale_id uuid PRIMARY KEY REFERENCES bar_local.sales(id),
  catalogue_version bigint NOT NULL CHECK (catalogue_version > 0),
  service_bucket smallint NOT NULL CHECK (service_bucket BETWEEN 0 AND 3)
);
REVOKE ALL ON bar_local.sale_suggestion_context FROM PUBLIC, bar_local_runtime;

CREATE FUNCTION bar_local.capture_sale_suggestion_context()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE v_zone text;
BEGIN
  IF NEW.original_sale_id IS NOT NULL OR NEW.total <= 0 OR NEW.status <> 'completed' THEN
    RETURN NEW;
  END IF;
  SELECT COALESCE(NULLIF(value #>> '{}', ''), 'Africa/Gaborone') INTO v_zone
    FROM bar_local.settings WHERE key = 'timezone';
  v_zone := COALESCE(v_zone, 'Africa/Gaborone');
  INSERT INTO bar_local.sale_suggestion_context(sale_id, catalogue_version, service_bucket)
  SELECT NEW.id, catalogue_version, floor(extract(hour FROM NEW.created_at AT TIME ZONE v_zone) / 6)::smallint
    FROM bar_local.authority WHERE singleton;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.capture_sale_suggestion_context() FROM PUBLIC, bar_local_runtime;
CREATE TRIGGER capture_sale_suggestion_context AFTER INSERT ON bar_local.sales
FOR EACH ROW EXECUTE FUNCTION bar_local.capture_sale_suggestion_context();

-- Rebuild from committed facts on demand. No raw sale, customer or staff
-- identity is returned. Bounds suppress suggestions rather than treating a
-- partial sample as complete. Returns are reflected in returned_quantity.
CREATE FUNCTION bar_local.query_sales_suggestions(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  c bar_local.session_context;
  v_zone text;
  v_version bigint;
  v_bucket smallint;
  v_date date := bar_local.current_business_date();
  v_watermark bigint;
  v_count integer;
  v_invalid boolean;
  v_pairs jsonb := '{}'::jsonb;
  v_favourites jsonb := '[]'::jsonb;
BEGIN
  c := bar_local.query_session(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  PERFORM bar_local.assert_capability(c.capabilities, 'pos.view');
  SELECT COALESCE(NULLIF(value #>> '{}', ''), 'Africa/Gaborone') INTO v_zone
    FROM bar_local.settings WHERE key = 'timezone';
  v_zone := COALESCE(v_zone, 'Africa/Gaborone');
  v_bucket := floor(extract(hour FROM now() AT TIME ZONE v_zone) / 6)::smallint;
  SELECT catalogue_version INTO v_version FROM bar_local.authority WHERE singleton;
  SELECT commit_sequence INTO v_watermark FROM bar_local.authority_counter WHERE singleton;
  -- Only completed business dates and the matching six-hour local period.
  -- Count at most 2001 to bound work and detect incomplete coverage.
  WITH eligible AS MATERIALIZED (
    SELECT s.id FROM bar_local.sales s
    JOIN bar_local.sale_suggestion_context x ON x.sale_id = s.id
    JOIN bar_local.operations o ON o.operation_id = s.operation_id
    WHERE s.business_id = c.business_id AND s.outlet_id = c.outlet_id
      AND s.business_date >= v_date - 90 AND s.business_date < v_date
      AND x.catalogue_version = v_version AND x.service_bucket = v_bucket
      AND s.status IN ('completed', 'returned') AND s.original_sale_id IS NULL AND s.total > 0
      AND o.status = 'committed' AND o.command IN ('sale.commit', 'tab.settle')
      AND o.business_id = c.business_id AND o.outlet_id = c.outlet_id
    ORDER BY s.business_date DESC, s.id DESC LIMIT 2001
  ), checks AS (
    SELECT e.id, count(l.id) AS line_count,
      bool_and(l.quantity > 0 AND l.returned_quantity >= 0 AND l.returned_quantity <= l.quantity) AS valid,
      bool_or(l.returned_quantity < l.quantity) AS remaining
    FROM eligible e LEFT JOIN bar_local.sale_lines l ON l.sale_id = e.id GROUP BY e.id
  )
  SELECT count(*)::integer, COALESCE(bool_or(line_count = 0 OR line_count > 20 OR valid IS NOT TRUE), false)
    INTO v_count, v_invalid FROM checks;
  IF v_count <= 2000 AND NOT v_invalid THEN
    WITH baskets AS MATERIALIZED (
      SELECT s.id FROM bar_local.sales s
      JOIN bar_local.sale_suggestion_context x ON x.sale_id = s.id
      JOIN bar_local.operations o ON o.operation_id = s.operation_id
      WHERE s.business_id = c.business_id AND s.outlet_id = c.outlet_id
        AND s.business_date >= v_date - 90 AND s.business_date < v_date
        AND x.catalogue_version = v_version AND x.service_bucket = v_bucket
        AND s.status IN ('completed', 'returned') AND s.original_sale_id IS NULL AND s.total > 0
        AND o.status = 'committed' AND o.command IN ('sale.commit', 'tab.settle')
        AND o.business_id = c.business_id AND o.outlet_id = c.outlet_id
    ), items AS MATERIALIZED (
      SELECT DISTINCT b.id AS basket, l.product_id FROM baskets b
      JOIN bar_local.sale_lines l ON l.sale_id = b.id WHERE l.returned_quantity < l.quantity
    ), counts AS (
      SELECT product_id, count(*) AS n FROM items GROUP BY product_id
    ), pairs AS (
      SELECT a.product_id AS anchor, b.product_id AS candidate, count(*) AS together
      FROM items a JOIN items b ON a.basket = b.basket AND a.product_id <> b.product_id
      GROUP BY a.product_id, b.product_id HAVING count(*) >= 5
    ), ranked AS (
      SELECT p.anchor, p.candidate,
        row_number() OVER (PARTITION BY p.anchor ORDER BY p.together::numeric / b.n DESC, p.candidate) AS rank
      FROM pairs p JOIN counts a ON a.product_id = p.anchor AND a.n >= 20
      JOIN counts b ON b.product_id = p.candidate
    ), grouped AS (
      SELECT anchor, jsonb_agg(candidate ORDER BY rank) AS candidates
      FROM ranked WHERE rank <= 3 GROUP BY anchor
    )
    SELECT COALESCE((SELECT jsonb_object_agg(anchor::text, candidates) FROM grouped), '{}'::jsonb),
      COALESCE((SELECT jsonb_agg(product_id ORDER BY n DESC, product_id) FROM
        (SELECT product_id, n FROM counts WHERE n >= 20 ORDER BY n DESC, product_id LIMIT 3) top_items), '[]'::jsonb)
      INTO v_pairs, v_favourites;
  END IF;
  RETURN jsonb_build_object(
    'data', jsonb_build_object('catalogue_version', v_version::text, 'bucket', v_bucket::text,
      'from_date', v_date - 90, 'through_date', v_date - 1, 'available', v_count <= 2000 AND NOT v_invalid,
      'candidates', v_pairs, 'period_favourites', v_favourites,
      'valid_until', ((date_trunc('day', now() AT TIME ZONE v_zone)
        + ((v_bucket + 1) * 6) * interval '1 hour') AT TIME ZONE v_zone)),
    'scope', jsonb_build_object('business_id', c.business_id, 'outlet_id', c.outlet_id,
      'actor_staff_id', c.staff_id, 'device_id', c.device_id, 'role', c.role),
    'snapshot_watermark', v_watermark, 'complete', true, 'unavailable', '[]'::jsonb,
    'pagination', jsonb_build_object('has_more', false, 'next_cursor', NULL),
    'as_of', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_sales_suggestions(text, uuid, uuid, bigint) FROM PUBLIC, bar_local_runtime;
GRANT EXECUTE ON FUNCTION bar_local.query_sales_suggestions(text, uuid, uuid, bigint) TO bar_local_runtime;
INSERT INTO bar_local.runtime_function_allowlist(function_name) VALUES ('query_sales_suggestions') ON CONFLICT DO NOTHING;
ALTER FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb)
  RENAME TO query_dispatch_before_sales_suggestions;
REVOKE ALL ON FUNCTION bar_local.query_dispatch_before_sales_suggestions(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC, bar_local_runtime;
CREATE FUNCTION bar_local.query_dispatch(
  p_token_hash text, p_device_id uuid, p_authority_id uuid, p_authority_epoch bigint,
  p_query text, p_filters jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF p_query = 'sales.suggestions' THEN
    RETURN bar_local.query_sales_suggestions(p_token_hash, p_device_id, p_authority_id, p_authority_epoch);
  END IF;
  RETURN bar_local.query_dispatch_before_sales_suggestions(
    p_token_hash, p_device_id, p_authority_id, p_authority_epoch, p_query, p_filters);
END;
$$;
REVOKE ALL ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.query_dispatch(text, uuid, uuid, bigint, text, jsonb) TO bar_local_runtime;
