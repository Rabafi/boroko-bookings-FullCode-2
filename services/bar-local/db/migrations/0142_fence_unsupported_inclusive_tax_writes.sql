-- Tax-inclusive local pricing is not supported through quote, receipt,
-- return and source-to-GL contracts yet. Migration 0139 refuses ordinary
-- sale.commit through the quote guard, but tab.add/tab.settle have separate
-- atomic command paths. Fence every new priced tab line and completed sale
-- at the database write boundary while preserving reversal records and exact
-- replay of an already committed operation.

CREATE FUNCTION bar_local.require_supported_tax_mode_for_new_priced_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_tax_inclusive boolean;
  v_setting_version integer;
BEGIN
  IF TG_TABLE_NAME = 'sales' THEN
    -- Reversal rows retain their original stored tax allocation and must
    -- remain available if an old unsupported setting is present. Ordinary
    -- commands do not create completed sale rows with an original_sale_id.
    IF NEW.status = 'returned' AND NEW.original_sale_id IS NOT NULL THEN
      RETURN NEW;
    END IF;
    IF NEW.status IS DISTINCT FROM 'completed' THEN
      RETURN NEW;
    END IF;
  ELSIF TG_TABLE_NAME <> 'tab_lines' THEN
    RETURN NEW;
  END IF;

  -- Writers already hold the durable authority sequence lock before reaching
  -- these table writes. Read without taking the tax-setting row lock here so
  -- tab/sale writes do not invert the sale.quote setting-before-sequence lock
  -- order. The tax-setting command below takes its row lock before sequence.
  SELECT CASE WHEN jsonb_typeof(value) = 'boolean' THEN (value #>> '{}')::boolean END,
         version
    INTO v_tax_inclusive, v_setting_version
    FROM bar_local.settings
   WHERE key = 'tax_inclusive';

  IF v_tax_inclusive IS NULL OR v_setting_version IS NULL THEN
    PERFORM bar_local.raise_business(
      'LOCAL_CONFIGURATION_UNAVAILABLE',
      'The local tax mode could not be verified. Refresh Settings before pricing a sale or tab.'
    );
  END IF;

  IF v_tax_inclusive THEN
    PERFORM bar_local.raise_business(
      'TAX_MODE_UNSUPPORTED',
      'Tax-inclusive local prices are not supported yet. In Manage > Settings, turn off “Product prices include tax”, verify product prices and tax settings, then refresh before adding tab items or taking payment.'
    );
  END IF;

  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.require_supported_tax_mode_for_new_priced_write() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.require_supported_tax_mode_for_new_priced_write() FROM PUBLIC, bar_local_runtime;

CREATE TRIGGER tab_lines_require_supported_tax_mode
  BEFORE INSERT OR UPDATE OF unit_price, tax_rate, line_subtotal, line_tax, line_total
  ON bar_local.tab_lines
  FOR EACH ROW
  EXECUTE FUNCTION bar_local.require_supported_tax_mode_for_new_priced_write();

CREATE TRIGGER sales_require_supported_tax_mode
  BEFORE INSERT OR UPDATE OF status
  ON bar_local.sales
  FOR EACH ROW
  EXECUTE FUNCTION bar_local.require_supported_tax_mode_for_new_priced_write();

-- Sale quotes read tax_inclusive then default_tax_rate under shared row locks
-- during claim_operation, before sale.commit allocates its durable sequence.
-- Put pricing-setting updates into the same order: claim the exact operation,
-- lock that setting row, then let the existing command allocate its sequence
-- and perform the versioned update. Locking after the claim preserves exact
-- replay; taking the row lock before the sequence avoids sequence/setting
-- inversions with sale.commit. Other settings keep their original path.
ALTER FUNCTION bar_local.claim_operation(bar_local.session_context,jsonb,text)
  RENAME TO claim_operation_before_tax_setting_lock_order;
REVOKE ALL ON FUNCTION bar_local.claim_operation_before_tax_setting_lock_order(bar_local.session_context,jsonb,text)
  FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.claim_operation(
  p_session bar_local.session_context, p_envelope jsonb, p_payload_hash text
) RETURNS TABLE(replayed boolean, operation_status text, receipt jsonb, result jsonb, error jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_claim record;
  v_key text;
BEGIN
  SELECT * INTO v_claim
    FROM bar_local.claim_operation_before_tax_setting_lock_order(p_session, p_envelope, p_payload_hash);
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF NOT v_claim.replayed AND p_envelope->>'command' = 'settings.update' THEN
    v_key := p_envelope->'payload'->>'key';
    IF v_key IN ('tax_inclusive', 'default_tax_rate') THEN
      PERFORM 1 FROM bar_local.settings WHERE key = v_key FOR UPDATE;
    END IF;
  END IF;

  RETURN QUERY SELECT v_claim.replayed, v_claim.operation_status, v_claim.receipt, v_claim.result, v_claim.error;
END;
$$;
ALTER FUNCTION bar_local.claim_operation(bar_local.session_context,jsonb,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.claim_operation(bar_local.session_context,jsonb,text) FROM PUBLIC,bar_local_runtime;

