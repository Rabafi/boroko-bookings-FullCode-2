-- F28: the runtime role has no SELECT on schema_migrations (0031 revoked
-- table access), so /v1/capabilities needs a narrow definer projection of
-- the applied migration identity (latest version, count, digest).
CREATE OR REPLACE FUNCTION bar_local.service_migration_info()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
  SELECT jsonb_build_object(
    'migration_version', (SELECT version FROM bar_local.schema_migrations ORDER BY version DESC LIMIT 1),
    'migration_count', (SELECT count(*)::integer FROM bar_local.schema_migrations),
    'migration_digest', encode(sha256(convert_to(
      COALESCE((SELECT string_agg(version || ':' || checksum, E'\n' ORDER BY version) FROM bar_local.schema_migrations), ''),
      'UTF8')), 'hex')
  );
$$;
REVOKE ALL ON FUNCTION bar_local.service_migration_info() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_migration_info() TO bar_local_runtime;
