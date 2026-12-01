-- Inclusive tax is intentionally unavailable until the local receipt, return,
-- and accounting contracts can preserve the included-tax allocation. Keep the
-- setting itself fail-closed even for older or alternate clients that bypass
-- the current Settings control. Turning an existing true value off remains
-- allowed; an exact operation replay exits before this row trigger runs.

CREATE FUNCTION bar_local.reject_unsupported_tax_inclusive_enable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
BEGIN
  IF NEW.key = 'tax_inclusive' AND NEW.value = 'true'::jsonb THEN
    IF TG_OP = 'INSERT' THEN
      PERFORM bar_local.raise_business(
        'TAX_MODE_UNSUPPORTED',
        'Tax-inclusive local pricing is not supported yet. Keep product prices tax-exclusive until receipts, returns and accounting use the same included-tax calculation.'
      );
    ELSIF OLD.key IS DISTINCT FROM NEW.key OR OLD.value IS DISTINCT FROM NEW.value THEN
      PERFORM bar_local.raise_business(
        'TAX_MODE_UNSUPPORTED',
        'Tax-inclusive local pricing is not supported yet. Keep product prices tax-exclusive until receipts, returns and accounting use the same included-tax calculation.'
      );
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION bar_local.reject_unsupported_tax_inclusive_enable() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.reject_unsupported_tax_inclusive_enable() FROM PUBLIC, bar_local_runtime;

CREATE TRIGGER settings_reject_unsupported_tax_inclusive_enable
  BEFORE INSERT OR UPDATE ON bar_local.settings
  FOR EACH ROW
  EXECUTE FUNCTION bar_local.reject_unsupported_tax_inclusive_enable();
