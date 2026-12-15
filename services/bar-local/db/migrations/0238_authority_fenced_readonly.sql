-- Readiness/recovery reads must survive a read-only transaction (the
-- authority_read_only blocker path): authority_fenced's FOR SHARE lock is
-- the command-admission fence for WRITERS, but a read-only transaction
-- cannot take it (25006) and is not admitting any command. Branch: lock
-- only in read-write transactions; plain read when read-only.
CREATE OR REPLACE FUNCTION bar_local.authority_fenced()
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_fenced boolean;
BEGIN
  IF current_setting('transaction_read_only', true) = 'on' THEN
    SELECT fenced INTO v_fenced
      FROM bar_local.failover_state
     WHERE singleton;
  ELSE
    SELECT fenced INTO v_fenced
      FROM bar_local.failover_state
     WHERE singleton
     FOR SHARE;
  END IF;
  IF NOT FOUND THEN
    RETURN true;
  END IF;
  RETURN v_fenced;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.authority_fenced() FROM PUBLIC;
REVOKE ALL ON FUNCTION bar_local.authority_fenced() FROM bar_local_runtime;
