ALTER TABLE bar_local.sales
  ADD COLUMN IF NOT EXISTS receipt_footer_snapshot text,
  ADD COLUMN IF NOT EXISTS receipt_footer_version integer;

ALTER TABLE bar_local.sales
  ADD CONSTRAINT sales_receipt_footer_snapshot_length_check
    CHECK (receipt_footer_snapshot IS NULL OR char_length(receipt_footer_snapshot) <= 500),
  ADD CONSTRAINT sales_receipt_footer_snapshot_version_check
    CHECK ((receipt_footer_snapshot IS NULL) = (receipt_footer_version IS NULL)
      AND (receipt_footer_version IS NULL OR receipt_footer_version > 0));

CREATE OR REPLACE FUNCTION bar_local.snapshot_sale_receipt_footer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
DECLARE
  v_footer text;
  v_version integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.receipt_footer_snapshot IS DISTINCT FROM OLD.receipt_footer_snapshot
      OR NEW.receipt_footer_version IS DISTINCT FROM OLD.receipt_footer_version THEN
      RAISE EXCEPTION 'sale receipt footer snapshots are immutable' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  SELECT s.value #>> '{}', s.version
    INTO v_footer, v_version
    FROM bar_local.settings s
   WHERE s.key = 'receipt_footer'
   FOR SHARE;

  IF NOT FOUND THEN
    PERFORM bar_local.raise_business('RECEIPT_FOOTER_UNAVAILABLE',
      'The local receipt footer setting is missing. Refresh Settings before accepting a sale.');
  END IF;

  IF v_footer IS NULL OR char_length(v_footer) > 500 OR v_version IS NULL OR v_version < 1 THEN
    PERFORM bar_local.raise_business('RECEIPT_FOOTER_UNAVAILABLE',
      'The local receipt footer setting is malformed. Refresh Settings before accepting a sale.');
  END IF;

  NEW.receipt_footer_snapshot := v_footer;
  NEW.receipt_footer_version := v_version;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.snapshot_sale_receipt_footer() OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.snapshot_sale_receipt_footer() SECURITY DEFINER;
ALTER FUNCTION bar_local.snapshot_sale_receipt_footer() SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.snapshot_sale_receipt_footer() FROM PUBLIC, bar_local_runtime;

DROP TRIGGER IF EXISTS sales_receipt_footer_snapshot ON bar_local.sales;
CREATE TRIGGER sales_receipt_footer_snapshot
  BEFORE INSERT OR UPDATE OF receipt_footer_snapshot, receipt_footer_version
  ON bar_local.sales
  FOR EACH ROW EXECUTE FUNCTION bar_local.snapshot_sale_receipt_footer();

CREATE OR REPLACE FUNCTION bar_local.build_receipt(p_sale_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, bar_local
AS $$
  SELECT jsonb_build_object(
    'sale_id', s.id, 'receipt_number', s.receipt_number, 'receipt_series', s.receipt_series,
    'business_date', s.business_date, 'status', s.status, 'subtotal', s.subtotal,
    'discount', s.discount, 'tax', s.tax, 'tip', s.tip, 'total', s.total,
    'tax_mode', s.tax_mode, 'tax_config_version', s.tax_config_version,
    'gross_subtotal', s.gross_subtotal, 'gross_discount', s.gross_discount,
    'receipt_footer_snapshot', s.receipt_footer_snapshot,
    'receipt_footer_version', s.receipt_footer_version,
    'promotion_code', s.promotion_code, 'promotion_discount', s.promotion_discount,
    'promotion_snapshot', s.promotion_snapshot,
    'created_at', s.created_at, 'original_sale_id', s.original_sale_id,
    'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'sale_line_id', l.id, 'name', l.name_snapshot, 'sku', l.sku_snapshot,
        'quantity', l.quantity, 'unit_price', l.unit_price, 'line_subtotal', l.line_subtotal,
        'line_discount', l.line_discount, 'line_tax', l.line_tax, 'line_total', l.line_total,
        'tax_included', l.tax_included, 'tax_config_version', l.tax_config_version,
        'gross_subtotal', l.gross_subtotal, 'gross_discount', l.gross_discount,
        'notes', l.notes, 'modifiers', l.modifier_snapshot, 'recipe_cost', l.recipe_cost,
        'recipe', l.recipe_snapshot, 'promotion_code', l.promotion_code,
        'promotion_discount', l.promotion_discount
      ) ORDER BY l.line_number) FROM bar_local.sale_lines l WHERE l.sale_id = s.id), '[]'::jsonb),
    'tenders', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'method', t.method, 'amount', t.amount, 'tendered', t.tendered,
        'change', t.change_amount, 'reference', t.reference, 'provider_status', t.provider_status
      ) ORDER BY t.id) FROM bar_local.sale_tenders t WHERE t.sale_id = s.id), '[]'::jsonb)
  ) FROM bar_local.sales s WHERE s.id = p_sale_id;
$$;
ALTER FUNCTION bar_local.build_receipt(uuid) OWNER TO bar_local_migrator;
ALTER FUNCTION bar_local.build_receipt(uuid) SECURITY DEFINER;
ALTER FUNCTION bar_local.build_receipt(uuid) SET search_path = pg_catalog, bar_local;
REVOKE ALL ON FUNCTION bar_local.build_receipt(uuid) FROM PUBLIC, bar_local_runtime;
