-- F04 (2026-12-13 audit): a fresh trial opens a shift that cannot trade.
--
-- Trial eligibility enables source posting immediately, but commissioning
-- never seeded a chart and readiness never checked one, so the first sale
-- was refused (missing account 1000) after the till was already trading —
-- with any external capture already taken. Now:
-- * commissioning seeds the canonical default chart (base commission_owner,
--   so every entry point is covered);
-- * authorites commissioned before this migration are backfilled
--   insert-only (existing codes keep their type/state);
-- * readiness reports accounting_chart_incomplete while posting is enabled
--   and a required account is missing, inactive or mis-typed, so trading is
--   blocked before funds are taken and the manager repairs the chart.
-- Installing the Accounting feature seeds too (0223), covering Bars where
-- accounting is enabled after commissioning.
CREATE OR REPLACE FUNCTION bar_local.accounting_chart_incomplete()
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1
    FROM (VALUES
      ('1000', 'asset'), ('1010', 'asset'), ('1020', 'asset'), ('1030', 'asset'),
      ('1040', 'asset'), ('1100', 'asset'), ('2200', 'liability'), ('2100', 'liability'),
      ('2300', 'liability'), ('4000', 'revenue')
    ) AS required(code, expected_type)
    WHERE NOT EXISTS (
      SELECT 1 FROM bar_local.accounting_accounts a
       WHERE a.code = required.code AND a.active AND a.type = required.expected_type
    )
  );
END;
$$;
REVOKE ALL ON FUNCTION bar_local.accounting_chart_incomplete() FROM PUBLIC;

DO $migration$
DECLARE
  v_definition text;
  v_owner_id uuid;
BEGIN
  -- Backfill already-commissioned authorities (insert-only).
  SELECT s.id INTO v_owner_id
    FROM bar_local.staff s
    JOIN bar_local.authority a ON a.singleton
   WHERE s.business_id = a.business_id AND s.role = 'owner'
   ORDER BY s.created_at, s.id
   LIMIT 1;
  IF v_owner_id IS NOT NULL THEN
    PERFORM bar_local.seed_default_chart(v_owner_id);
  END IF;

  -- Seed at commissioning in the base routine so harness/SQL and every
  -- wrapper entry point is covered.
  v_definition := pg_get_functiondef(
    'bar_local.commission_owner(uuid,uuid,uuid,text,text,text,text,text,integer,text,text,text,text,text,text,text)'::regprocedure);
  v_definition := replace(v_definition, chr(13), '');
  IF (length(v_definition) - length(replace(v_definition, $old$  RETURNING id INTO v_owner_id;$old$, ''))) / nullif(length($old$  RETURNING id INTO v_owner_id;$old$), 0) <> 1 THEN
    RAISE EXCEPTION 'F04: commission_owner owner insert anchor changed';
  END IF;
  v_definition := replace(v_definition,
    $old$  RETURNING id INTO v_owner_id;$old$,
    $new$  RETURNING id INTO v_owner_id;
  PERFORM bar_local.seed_default_chart(v_owner_id);$new$);
  EXECUTE v_definition;
END;
$migration$;

-- Readiness blocker (rename-wrap, following 0065).
ALTER FUNCTION bar_local.service_readiness(text, uuid) RENAME TO service_readiness_before_chart_blocker;
REVOKE ALL ON FUNCTION bar_local.service_readiness_before_chart_blocker(text, uuid) FROM PUBLIC, bar_local_runtime;
CREATE OR REPLACE FUNCTION bar_local.service_readiness(p_token_hash text, p_device_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $readiness$
DECLARE
  v_result jsonb;
  v_blockers jsonb;
BEGIN
  v_result := bar_local.service_readiness_before_chart_blocker(p_token_hash, p_device_id);
  v_blockers := v_result->'blockers';
  IF bar_local.source_posting_enabled() AND bar_local.accounting_chart_incomplete() THEN
    v_blockers := v_blockers || '["accounting_chart_incomplete"]'::jsonb;
  END IF;
  RETURN v_result || jsonb_build_object(
    'blockers', v_blockers,
    'ready', jsonb_array_length(v_blockers) = 0
  );
END;
$readiness$;
REVOKE ALL ON FUNCTION bar_local.service_readiness(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_readiness(text, uuid) TO bar_local_runtime;
