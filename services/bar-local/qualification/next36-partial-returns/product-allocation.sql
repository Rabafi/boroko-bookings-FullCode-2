-- Candidate only. Allocate the journal's exact posted cents across proven
-- direct products. Largest fractional remainder wins, UUID breaks ties.
-- The caller must independently validate source, journal and lot evidence.
CREATE FUNCTION bar_local.allocate_verified_product_cost(p_products jsonb,p_posted_cost numeric)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER
SET search_path=pg_catalog,bar_local AS $$
DECLARE
  n integer;
  unique_n integer;
  fractional_n integer;
  valid boolean;
  raw_total numeric;
  base_cents numeric;
  remaining numeric;
  result jsonb;
BEGIN
  IF p_products IS NULL OR jsonb_typeof(p_products)<>'array' OR p_posted_cost IS NULL
     OR round(p_posted_cost,2)<>p_posted_cost THEN RETURN NULL; END IF;
  SELECT count(*),count(DISTINCT product_id),
         count(*) FILTER (WHERE raw_cost*100<>floor(raw_cost*100)),
         bool_and(product_id IS NOT NULL AND name IS NOT NULL AND revenue IS NOT NULL
           AND raw_cost IS NOT NULL AND raw_cost>=0),
         sum(raw_cost),sum(floor(raw_cost*100))
    INTO n,unique_n,fractional_n,valid,raw_total,base_cents
    FROM jsonb_to_recordset(p_products) AS x(product_id uuid,name text,revenue numeric,raw_cost numeric);
  IF n=0 OR n<>unique_n OR valid IS DISTINCT FROM true OR
     abs(abs(p_posted_cost)-round(raw_total,2))>0.01 THEN RETURN NULL; END IF;
  remaining:=abs(p_posted_cost)*100-base_cents;
  IF remaining<>trunc(remaining) OR remaining<0 OR remaining>fractional_n THEN RETURN NULL; END IF;
  WITH ranked AS (
    SELECT *,floor(raw_cost*100) AS base,
           row_number() OVER (ORDER BY raw_cost*100-floor(raw_cost*100) DESC,product_id) AS rank
      FROM jsonb_to_recordset(p_products) AS x(product_id uuid,name text,revenue numeric,raw_cost numeric)
  )
  SELECT jsonb_agg(jsonb_build_object('product_id',product_id,'name',name,'revenue',revenue::text,
    'cost',((base+CASE WHEN rank<=remaining THEN 1 ELSE 0 END)/100 *
      CASE WHEN p_posted_cost<0 THEN -1 ELSE 1 END)::text) ORDER BY product_id)
    INTO result FROM ranked;
  RETURN result;
END;
$$;
ALTER FUNCTION bar_local.allocate_verified_product_cost(jsonb,numeric) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.allocate_verified_product_cost(jsonb,numeric) FROM PUBLIC,bar_local_runtime;
