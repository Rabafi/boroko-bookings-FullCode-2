-- F09/F15 (2026-12-13 audit): signed grant installation must work under the
-- runtime role, and a grant version must be a unique content identity.
--
-- 0177/0202 redefined service_set_entitlement without SECURITY DEFINER, so
-- the runtime role (which has EXECUTE but no table access since 0031) was
-- denied on bar_local.authority and paid grants could never install. This
-- replaces the 6-parameter routine as a narrowly privileged SECURITY DEFINER
-- function with a pinned search path, qualified objects, owner-role and
-- settings.manage checks, and a session-business == authority-business
-- check. The obsolete 5-parameter overload (test-only callers, updated in
-- the same change) is dropped so there is exactly one installation path.
--
-- F15: the canonical digest of (version, sorted features, expiry, effective
-- key id) is stored with the installed grant. Replaying the identical grant
-- at the same version is fine; different content at the same version is
-- refused instead of silently overwriting. Installations made before this
-- migration have no stored digest: the first install backfills it.
ALTER TABLE bar_local.authority
  ADD COLUMN IF NOT EXISTS entitlement_digest text;

-- Shared default chart (mirrors BAR_LOCAL_DEFAULT_CHART in
-- barLocalAccountingApi.js). Used when the Accounting feature is installed
-- and reused by commissioning seeding (F04). Insert-only: existing codes,
-- whatever their type/state, are never silently rewritten.
CREATE OR REPLACE FUNCTION bar_local.seed_default_chart(p_created_by uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_inserted integer := 0;
BEGIN
  WITH chart(code, name, type, cash_flow_classification) AS (
    VALUES
      ('1000', 'Cash on Hand', 'asset', 'cash'),
      ('1010', 'Card Clearing', 'asset', 'cash'),
      ('1020', 'Bank Transfer Clearing', 'asset', 'cash'),
      ('1030', 'Mobile Money Clearing', 'asset', 'cash'),
      ('1040', 'External Tender Clearing', 'asset', 'cash'),
      ('1100', 'Accounts Receivable', 'asset', 'operating'),
      ('1200', 'Inventory', 'asset', 'operating'),
      ('1500', 'Property and Equipment', 'asset', 'investing'),
      ('2000', 'Accounts Payable', 'liability', 'operating'),
      ('2100', 'Tax Payable', 'liability', 'operating'),
      ('2200', 'Voucher Liability', 'liability', 'operating'),
      ('2300', 'Tips Payable', 'liability', 'operating'),
      ('3000', 'Owner Equity', 'equity', 'financing'),
      ('3100', 'Retained Earnings', 'equity', 'financing'),
      ('4000', 'Sales Revenue', 'revenue', 'operating'),
      ('5000', 'Cost of Goods Sold', 'expense', 'operating'),
      ('6000', 'Payroll Expense', 'expense', 'operating'),
      ('6100', 'Utilities Expense', 'expense', 'operating'),
      ('6200', 'Rent Expense', 'expense', 'operating'),
      ('6900', 'Other Operating Expense', 'expense', 'operating')
  ), inserted AS (
    INSERT INTO bar_local.accounting_accounts (code, name, type, active, cash_flow_classification, created_by, updated_by)
    SELECT chart.code, chart.name, chart.type, true, chart.cash_flow_classification, p_created_by, p_created_by
    FROM chart
    ON CONFLICT (code) DO NOTHING
    RETURNING code
  )
  SELECT count(*) INTO v_inserted FROM inserted;
  RETURN v_inserted;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.seed_default_chart(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION bar_local.service_set_entitlement(
  p_token_hash text, p_device_id uuid, p_version bigint, p_features text[],
  p_key_id text, p_expires_at timestamptz
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, bar_local AS $$
DECLARE
  v_ctx bar_local.session_context := bar_local.service_session(p_token_hash, p_device_id);
  v_current bigint;
  v_business_id uuid;
  v_current_key_id text;
  v_stored_digest text;
  v_digest text;
  v_effective_key_id text;
BEGIN
  IF v_ctx.role <> 'owner' THEN
    PERFORM bar_local.raise_business('CAPABILITY_DENIED', 'Only the authenticated local Bar owner may install a signed add-on grant.');
  END IF;
  PERFORM bar_local.assert_capability(v_ctx.capabilities, 'settings.manage');
  SELECT entitlement_version, business_id, export_key_id, entitlement_digest
    INTO v_current, v_business_id, v_current_key_id, v_stored_digest
    FROM bar_local.authority WHERE singleton FOR UPDATE;
  IF v_ctx.business_id IS DISTINCT FROM v_business_id THEN
    PERFORM bar_local.raise_business('TENANT_SCOPE_MISMATCH', 'This session does not belong to the commissioned local business.');
  END IF;
  IF p_version < v_current THEN
    PERFORM bar_local.raise_business('ENTITLEMENT_VERSION_STALE', 'A newer signed entitlement is already installed.');
  END IF;
  v_effective_key_id := COALESCE(p_key_id, v_current_key_id);
  v_digest := encode(sha256(convert_to(
    p_version::text || '|' ||
    COALESCE((SELECT string_agg(f, ',' ORDER BY f) FROM unnest(COALESCE(p_features, ARRAY[]::text[])) AS f), '') || '|' ||
    COALESCE(p_expires_at::text, '') || '|' || COALESCE(v_effective_key_id, '')
  , 'UTF8')), 'hex');
  IF p_version = v_current AND v_stored_digest IS NOT NULL AND v_digest <> v_stored_digest THEN
    PERFORM bar_local.raise_business('ENTITLEMENT_VERSION_CONFLICT',
      'A different signed grant is already installed at this version. Request a reissued grant with a new version.');
  END IF;
  UPDATE bar_local.authority
     SET entitlement_version = p_version,
         entitlement_features = p_features,
         license_expires_at = p_expires_at,
         entitlement_digest = v_digest,
         export_key_id = v_effective_key_id
   WHERE singleton;
  INSERT INTO bar_local.audit_log (business_id, outlet_id, actor_staff_id, device_id, action, after)
  VALUES (v_ctx.business_id, v_ctx.outlet_id, v_ctx.staff_id, v_ctx.device_id, 'entitlement.updated',
          jsonb_build_object('version', p_version, 'features', p_features, 'key_id', v_effective_key_id, 'expires_at', p_expires_at, 'digest', v_digest));
  -- Installing the Accounting feature must leave a usable chart behind
  -- (F04): seed the canonical default accounts in the same transaction.
  -- Existing codes are preserved untouched.
  IF 'bar_accounting_workforce' = ANY (COALESCE(p_features, ARRAY[]::text[])) THEN
    PERFORM bar_local.seed_default_chart(v_ctx.staff_id);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION bar_local.service_set_entitlement(text, uuid, bigint, text[], text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bar_local.service_set_entitlement(text, uuid, bigint, text[], text, timestamptz) TO bar_local_runtime;

-- The obsolete 5-parameter overload is removed: the only installation path
-- is the signed-grant routine above.
DROP FUNCTION IF EXISTS bar_local.service_set_entitlement(text, uuid, bigint, text[], text);
