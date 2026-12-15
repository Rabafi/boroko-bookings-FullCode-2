-- Seed the supported receipt-footer setting with a neutral empty string so
-- the original local Settings form can read and version it on first use.
-- Existing owner-configured values and versions are never overwritten.
BEGIN;

-- The settings tax-mode trigger predates this row shape and referenced a
-- business column the settings table does not have. Repair it before any
-- settings row is touched; the open-tab guard itself is unchanged.
CREATE OR REPLACE FUNCTION bar_local.prevent_tax_mode_change_with_open_tabs()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF NEW.key='tax_inclusive' THEN
    IF TG_OP='INSERT' OR OLD.value IS DISTINCT FROM NEW.value THEN
      IF EXISTS (SELECT 1 FROM bar_local.tabs t JOIN bar_local.tab_lines tl ON tl.tab_id=t.id
                   WHERE t.status='open' AND tl.status='open') THEN
        PERFORM bar_local.raise_business('OPEN_TAB_TAX_MODE_CHANGE','Settle or safely close all open tabs before changing whether product prices include tax. Existing tab line prices remain frozen.');
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

INSERT INTO bar_local.settings (key, value, version)
VALUES ('receipt_footer', '""'::jsonb, 1)
ON CONFLICT (key) DO NOTHING;

COMMIT;
