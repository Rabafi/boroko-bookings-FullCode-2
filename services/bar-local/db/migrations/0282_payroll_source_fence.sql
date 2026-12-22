-- Serialize payroll source changes with final posting for the business.
-- Frozen runs and historical postings are never rewritten.
CREATE FUNCTION bar_local.lock_payroll_source_business(p_business uuid)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('bar-payroll-source:' || p_business::text, 0));
$$;
ALTER FUNCTION bar_local.lock_payroll_source_business(uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.lock_payroll_source_business(uuid) FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.fence_payroll_source_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    PERFORM bar_local.lock_payroll_source_business(OLD.business_id);
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' AND OLD.business_id IS DISTINCT FROM NEW.business_id THEN
    -- Serialize both scopes in a consistent order for a staff transfer.
    IF OLD.business_id::text < NEW.business_id::text THEN
      PERFORM bar_local.lock_payroll_source_business(OLD.business_id);
      PERFORM bar_local.lock_payroll_source_business(NEW.business_id);
    ELSE
      PERFORM bar_local.lock_payroll_source_business(NEW.business_id);
      PERFORM bar_local.lock_payroll_source_business(OLD.business_id);
    END IF;
    RETURN NEW;
  END IF;
  PERFORM bar_local.lock_payroll_source_business(NEW.business_id);
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.fence_payroll_source_write() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.fence_payroll_source_write() FROM PUBLIC,bar_local_runtime;

CREATE TRIGGER payroll_terms_source_fence BEFORE INSERT OR UPDATE OR DELETE ON bar_local.payroll_terms_versions
  FOR EACH ROW EXECUTE FUNCTION bar_local.fence_payroll_source_write();
CREATE TRIGGER payroll_config_source_fence BEFORE INSERT OR UPDATE OR DELETE ON bar_local.payroll_config_versions
  FOR EACH ROW EXECUTE FUNCTION bar_local.fence_payroll_source_write();
CREATE TRIGGER payroll_time_source_fence BEFORE INSERT OR UPDATE OR DELETE ON bar_local.payroll_time_inputs
  FOR EACH ROW EXECUTE FUNCTION bar_local.fence_payroll_source_write();
CREATE TRIGGER payroll_roster_source_fence BEFORE INSERT OR UPDATE OR DELETE ON bar_local.payroll_roster_dispositions
  FOR EACH ROW EXECUTE FUNCTION bar_local.fence_payroll_source_write();
CREATE TRIGGER payroll_staff_source_fence BEFORE INSERT OR DELETE OR UPDATE OF business_id,status,display_name ON bar_local.staff
  FOR EACH ROW EXECUTE FUNCTION bar_local.fence_payroll_source_write();

CREATE FUNCTION bar_local.guard_payroll_current_sources()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE v_roster jsonb; v_config_count integer; v_config_id uuid;
BEGIN
  IF OLD.status='prepared' AND NEW.status='finalised' THEN
    PERFORM bar_local.lock_payroll_source_business(OLD.business_id);
    v_roster:=bar_local.payroll_roster_snapshot(OLD.business_id,OLD.outlet_id,OLD.period_start,OLD.period_end);
    SELECT count(*), (array_agg(id ORDER BY id))[1] INTO v_config_count,v_config_id
      FROM bar_local.payroll_config_versions WHERE business_id=OLD.business_id AND outlet_id=OLD.outlet_id
        AND status='approved' AND effective_from<=OLD.period_start AND (effective_to IS NULL OR effective_to>=OLD.period_end);
    IF OLD.calculation_version IS DISTINCT FROM 'local-payroll-v1'
       OR v_roster IS DISTINCT FROM OLD.calculation_snapshot->'roster'
       OR v_config_count<>1 OR v_config_id IS DISTINCT FROM OLD.calculation_config_id THEN
      PERFORM bar_local.raise_business('PAYROLL_SOURCE_CHANGED',
        'Approved payroll sources changed after this snapshot. Do not post it. Preserve the run and contact support for a controlled replacement.');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.guard_payroll_current_sources() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.guard_payroll_current_sources() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER payroll_current_source_finalise_guard BEFORE UPDATE OF status ON bar_local.payroll_runs
  FOR EACH ROW WHEN (OLD.status='prepared' AND NEW.status='finalised')
  EXECUTE FUNCTION bar_local.guard_payroll_current_sources();
