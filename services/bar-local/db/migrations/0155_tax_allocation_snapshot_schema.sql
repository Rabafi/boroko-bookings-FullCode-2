-- Immutable local-Bar tax allocation snapshots. Existing amount columns keep
-- their historical net semantics; the added gross fields preserve the price
-- basis shown to the customer. Inclusive writes remain fenced until a later
-- migration replaces every quote/commit/return/report consumer.

ALTER TABLE bar_local.sales
  ADD COLUMN tax_mode text NOT NULL DEFAULT 'unknown',
  ADD COLUMN tax_config_version integer,
  ADD COLUMN gross_subtotal numeric(14,2),
  ADD COLUMN gross_discount numeric(14,2);
ALTER TABLE bar_local.sales
  ADD CONSTRAINT sales_tax_mode_check CHECK (tax_mode IN ('exclusive','inclusive','mixed','unknown')),
  ADD CONSTRAINT sales_tax_config_version_check CHECK (tax_config_version IS NULL OR tax_config_version > 0),
  ADD CONSTRAINT sales_gross_amounts_precision_check CHECK (
    (gross_subtotal IS NULL OR gross_subtotal = round(gross_subtotal,2))
    AND (gross_discount IS NULL OR gross_discount = round(gross_discount,2))
  );

ALTER TABLE bar_local.sale_lines
  ADD COLUMN tax_included boolean,
  ADD COLUMN tax_config_version integer,
  ADD COLUMN gross_subtotal numeric(14,2),
  ADD COLUMN gross_discount numeric(14,2);
ALTER TABLE bar_local.sale_lines
  ADD CONSTRAINT sale_lines_tax_config_version_check CHECK (tax_config_version IS NULL OR tax_config_version > 0),
  ADD CONSTRAINT sale_lines_gross_amounts_precision_check CHECK (
    (gross_subtotal IS NULL OR gross_subtotal = round(gross_subtotal,2))
    AND (gross_discount IS NULL OR gross_discount = round(gross_discount,2))
  );

ALTER TABLE bar_local.tab_lines
  ADD COLUMN tax_included boolean,
  ADD COLUMN tax_config_version integer,
  ADD COLUMN gross_subtotal numeric(14,2),
  ADD COLUMN gross_discount numeric(14,2);
ALTER TABLE bar_local.tab_lines
  ADD CONSTRAINT tab_lines_tax_config_version_check CHECK (tax_config_version IS NULL OR tax_config_version > 0),
  ADD CONSTRAINT tab_lines_gross_amounts_precision_check CHECK (
    (gross_subtotal IS NULL OR gross_subtotal = round(gross_subtotal,2))
    AND (gross_discount IS NULL OR gross_discount = round(gross_discount,2))
  );

-- The original local calculator stored tax-exclusive prices: line_tax was
-- round(line_subtotal * tax_rate, 2), then line_total added tax. Backfill only
-- when that persisted arithmetic proves the actual calculation. Anything
-- inconsistent remains NULL/unknown for owner reconciliation; never infer the
-- operator's intended price mode from the old setting alone.
UPDATE bar_local.sale_lines sl
   SET tax_included = false,
       gross_subtotal = sl.line_subtotal,
       gross_discount = sl.line_discount
  FROM bar_local.sales s
 WHERE s.id = sl.sale_id
   AND s.original_sale_id IS NULL
   AND sl.line_tax = round(sl.line_subtotal * sl.tax_rate, 2)
   AND sl.line_total = round(sl.line_subtotal - sl.line_discount + sl.line_tax, 2);

UPDATE bar_local.sales s
   SET tax_mode = 'exclusive',
       gross_subtotal = totals.price_basis,
       gross_discount = totals.discount_basis
  FROM (
    SELECT sl.sale_id,count(*) AS line_count,
           count(*) FILTER (WHERE sl.tax_included IS FALSE) AS verified_count,
           COALESCE(sum(sl.line_subtotal - sl.line_discount),0)::numeric(14,2) AS net_subtotal,
           COALESCE(sum(sl.line_tax),0)::numeric(14,2) AS tax,
           COALESCE(sum(sl.gross_subtotal),0)::numeric(14,2) AS price_basis,
           COALESCE(sum(sl.gross_discount),0)::numeric(14,2) AS discount_basis
      FROM bar_local.sale_lines sl GROUP BY sl.sale_id
  ) totals
 WHERE totals.sale_id=s.id
   AND s.original_sale_id IS NULL
   AND totals.line_count > 0
   AND totals.verified_count = totals.line_count
   AND totals.net_subtotal = s.subtotal
   AND totals.tax = s.tax
   AND round(s.total,2) = round(s.subtotal + s.tax + s.tip,2);

-- Reversals inherit the original sale's proven calculation mode. The reversal
-- rows remain signed and preserve their original net/tax amounts.
UPDATE bar_local.sale_lines sl
   SET tax_included = false,
       gross_subtotal = sl.line_subtotal,
       gross_discount = sl.line_discount
  FROM bar_local.sales reversal
  JOIN bar_local.sales original ON original.id = reversal.original_sale_id
 WHERE reversal.id = sl.sale_id
   AND reversal.original_sale_id IS NOT NULL
   AND original.tax_mode = 'exclusive'
   AND sl.line_total = round(sl.line_subtotal - sl.line_discount + sl.line_tax, 2);

UPDATE bar_local.sales reversal
   SET tax_mode = original.tax_mode,
       tax_config_version = original.tax_config_version,
       gross_subtotal = totals.price_basis,
       gross_discount = totals.discount_basis
  FROM bar_local.sales original,
       (SELECT sl.sale_id,count(*) AS line_count,
                count(*) FILTER (WHERE sl.tax_included IS FALSE) AS verified_count,
                COALESCE(sum(sl.gross_subtotal),0)::numeric(14,2) AS price_basis,
                COALESCE(sum(sl.gross_discount),0)::numeric(14,2) AS discount_basis
          FROM bar_local.sale_lines sl GROUP BY sl.sale_id) totals
 WHERE reversal.original_sale_id = original.id
   AND totals.sale_id=reversal.id
   AND original.tax_mode = 'exclusive'
   AND totals.line_count > 0
   AND totals.verified_count = totals.line_count
   AND round(reversal.total,2) = round(reversal.subtotal + reversal.tax + reversal.tip,2);

UPDATE bar_local.tab_lines tl
   SET tax_included = false,
       gross_subtotal = tl.line_subtotal,
       gross_discount = 0
 WHERE tl.line_tax = round(tl.line_subtotal * tl.tax_rate, 2)
   AND tl.line_total = round(tl.line_subtotal + tl.line_tax, 2);

-- A legacy sale with no proven line allocation is explicitly fenced. All
-- existing sales keep their original total and ledger rows unchanged.
-- Rows without a proven calculation remain at the explicit unknown default.

CREATE FUNCTION bar_local.included_tax_amount(p_gross numeric, p_rate numeric)
RETURNS numeric(14,2)
LANGUAGE plpgsql VOLATILE STRICT
SET search_path=pg_catalog,bar_local
AS $$
BEGIN
  IF p_gross <> round(p_gross,2) OR p_rate < 0 OR p_rate > 1 OR p_rate <> round(p_rate,4) THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','Tax allocation requires a cent amount and an owner-configured rate from 0 to 1.');
  END IF;
  RETURN (sign(p_gross) * round(abs(p_gross) * p_rate / (1 + p_rate),2))::numeric(14,2);
END;
$$;
ALTER FUNCTION bar_local.included_tax_amount(numeric,numeric) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.included_tax_amount(numeric,numeric) FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.allocate_tax_snapshot(
  p_price_basis numeric,p_discount_basis numeric,p_rate numeric,p_tax_included boolean,p_config_version integer
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE STRICT
SET search_path=pg_catalog,bar_local
AS $$
DECLARE
  v_net_before numeric(14,2);
  v_net_after numeric(14,2);
  v_tax numeric(14,2);
  v_net_discount numeric(14,2);
  v_total numeric(14,2);
BEGIN
  IF p_price_basis < 0 OR p_discount_basis < 0 OR p_discount_basis > p_price_basis
     OR p_price_basis <> round(p_price_basis,2) OR p_discount_basis <> round(p_discount_basis,2)
     OR p_rate < 0 OR p_rate > 1 OR p_rate <> round(p_rate,4)
     OR p_config_version < 1 THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The tax allocation inputs are outside the supported configured range.');
  END IF;
  IF p_tax_included THEN
    v_net_before := p_price_basis - bar_local.included_tax_amount(p_price_basis,p_rate);
    v_total := p_price_basis - p_discount_basis;
    v_tax := bar_local.included_tax_amount(v_total,p_rate);
    v_net_after := v_total - v_tax;
    v_net_discount := v_net_before - v_net_after;
  ELSE
    v_net_before := p_price_basis;
    v_net_discount := p_discount_basis;
    v_net_after := v_net_before - v_net_discount;
    v_tax := round(v_net_after * p_rate,2);
    v_total := v_net_after + v_tax;
  END IF;
  IF v_net_discount < 0 OR v_tax < 0 OR v_total < 0 THEN
    PERFORM bar_local.raise_business('VALIDATION_FAILED','The tax allocation produced a negative amount.');
  END IF;
  RETURN jsonb_build_object(
    'tax_included',p_tax_included,'tax_config_version',p_config_version,
    'gross_subtotal',p_price_basis::text,'gross_discount',p_discount_basis::text,
    'net_subtotal',v_net_before::text,'net_discount',v_net_discount::text,
    'tax',v_tax::text,'total',v_total::text
  );
END;
$$;
ALTER FUNCTION bar_local.allocate_tax_snapshot(numeric,numeric,numeric,boolean,integer) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.allocate_tax_snapshot(numeric,numeric,numeric,boolean,integer) FROM PUBLIC,bar_local_runtime;

CREATE FUNCTION bar_local.assign_sale_tax_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_original bar_local.sales%ROWTYPE;
  v_mode boolean;
  v_version integer;
BEGIN
  IF NEW.original_sale_id IS NOT NULL THEN
    SELECT * INTO v_original FROM bar_local.sales WHERE id=NEW.original_sale_id FOR SHARE;
    IF NOT FOUND OR v_original.tax_mode IN ('unknown','mixed') THEN
      PERFORM bar_local.raise_business('TAX_ALLOCATION_UNAVAILABLE','The original sale tax allocation is unverified. Ask a manager to reconcile it before posting a return or correction.');
    END IF;
    NEW.tax_mode:=v_original.tax_mode;
    NEW.tax_config_version:=v_original.tax_config_version;
    NEW.gross_subtotal:=0;
    NEW.gross_discount:=0;
    RETURN NEW;
  END IF;
  SELECT CASE WHEN jsonb_typeof(value)='boolean' THEN (value #>> '{}')::boolean END,version
    INTO v_mode,v_version FROM bar_local.settings WHERE key='tax_inclusive';
  IF v_mode IS NULL OR v_version IS NULL THEN
    PERFORM bar_local.raise_business('LOCAL_CONFIGURATION_UNAVAILABLE','The tax mode could not be verified. Refresh local Settings before posting a sale.');
  END IF;
  IF v_mode THEN
    PERFORM bar_local.raise_business('TAX_MODE_UNSUPPORTED','Tax-inclusive prices are not available until every local receipt, tab, return and accounting snapshot supports the mode.');
  END IF;
  NEW.tax_mode:='exclusive';
  NEW.tax_config_version:=v_version;
  NEW.gross_subtotal:=0;
  NEW.gross_discount:=0;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.assign_sale_tax_snapshot() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.assign_sale_tax_snapshot() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER sales_assign_tax_snapshot
  BEFORE INSERT ON bar_local.sales
  FOR EACH ROW EXECUTE FUNCTION bar_local.assign_sale_tax_snapshot();

CREATE FUNCTION bar_local.assign_sale_line_tax_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_sale bar_local.sales%ROWTYPE;
BEGIN
  SELECT * INTO v_sale FROM bar_local.sales WHERE id=NEW.sale_id FOR SHARE;
  IF NOT FOUND OR v_sale.tax_mode IN ('unknown','mixed')
     OR (v_sale.tax_mode='inclusive' AND v_sale.tax_config_version IS NULL) THEN
    PERFORM bar_local.raise_business('TAX_ALLOCATION_UNAVAILABLE','The sale tax configuration is unverified. No sale line was posted.');
  END IF;
  NEW.tax_included:=(v_sale.tax_mode='inclusive');
  NEW.tax_config_version:=v_sale.tax_config_version;
  IF NEW.tax_included THEN
    NEW.gross_subtotal:=COALESCE(NEW.gross_subtotal,round(NEW.unit_price * abs(NEW.quantity),2));
    IF v_sale.original_sale_id IS NOT NULL THEN
      -- The negative line total is the exact gross amount refunded from the
      -- original line's immutable tax allocation.
      NEW.gross_subtotal:=NEW.line_total;
      NEW.gross_discount:=0;
    ELSE
      NEW.gross_discount:=COALESCE(NEW.gross_discount,NEW.gross_subtotal-NEW.line_total);
    END IF;
  ELSE
    NEW.gross_subtotal:=COALESCE(NEW.gross_subtotal,NEW.line_subtotal);
    NEW.gross_discount:=COALESCE(NEW.gross_discount,NEW.line_discount);
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.assign_sale_line_tax_snapshot() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.assign_sale_line_tax_snapshot() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER sale_lines_assign_tax_snapshot
  BEFORE INSERT ON bar_local.sale_lines
  FOR EACH ROW EXECUTE FUNCTION bar_local.assign_sale_line_tax_snapshot();

CREATE FUNCTION bar_local.assign_tab_line_tax_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_mode boolean;
  v_version integer;
BEGIN
  SELECT CASE WHEN jsonb_typeof(value)='boolean' THEN (value #>> '{}')::boolean END,version
    INTO v_mode,v_version FROM bar_local.settings WHERE key='tax_inclusive';
  IF v_mode IS NULL OR v_version IS NULL THEN
    PERFORM bar_local.raise_business('LOCAL_CONFIGURATION_UNAVAILABLE','The tax mode could not be verified. Refresh before adding this tab line.');
  END IF;
  IF v_mode THEN
    PERFORM bar_local.raise_business('TAX_MODE_UNSUPPORTED','Inclusive tab lines remain blocked until tab settlement uses the frozen line tax allocation.');
  END IF;
  NEW.tax_included:=false;
  NEW.tax_config_version:=v_version;
  NEW.gross_subtotal:=COALESCE(NEW.gross_subtotal,NEW.line_subtotal);
  NEW.gross_discount:=COALESCE(NEW.gross_discount,0);
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.assign_tab_line_tax_snapshot() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.assign_tab_line_tax_snapshot() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER tab_lines_assign_tax_snapshot
  BEFORE INSERT ON bar_local.tab_lines
  FOR EACH ROW EXECUTE FUNCTION bar_local.assign_tab_line_tax_snapshot();

CREATE FUNCTION bar_local.accumulate_sale_tax_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF NEW.gross_subtotal IS NULL OR NEW.gross_discount IS NULL
     OR NEW.tax_included IS NULL THEN
    PERFORM bar_local.raise_business('TAX_ALLOCATION_UNAVAILABLE','The sale line has no complete tax allocation snapshot.');
  END IF;
  UPDATE bar_local.sales
     SET gross_subtotal=COALESCE(gross_subtotal,0)+NEW.gross_subtotal,
         gross_discount=COALESCE(gross_discount,0)+NEW.gross_discount
   WHERE id=NEW.sale_id;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.accumulate_sale_tax_snapshot() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.accumulate_sale_tax_snapshot() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER sale_lines_accumulate_tax_snapshot
  AFTER INSERT ON bar_local.sale_lines
  FOR EACH ROW EXECUTE FUNCTION bar_local.accumulate_sale_tax_snapshot();

CREATE FUNCTION bar_local.protect_tax_snapshot_update()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,bar_local AS $$
BEGIN
  IF TG_TABLE_NAME='sales' THEN
    IF OLD.tax_mode IS DISTINCT FROM NEW.tax_mode
       OR OLD.tax_config_version IS DISTINCT FROM NEW.tax_config_version
       OR OLD.gross_subtotal IS DISTINCT FROM NEW.gross_subtotal
       OR OLD.gross_discount IS DISTINCT FROM NEW.gross_discount THEN
      IF pg_trigger_depth() > 1
         AND OLD.tax_mode IS NOT DISTINCT FROM NEW.tax_mode
         AND OLD.tax_config_version IS NOT DISTINCT FROM NEW.tax_config_version THEN
        RETURN NEW;
      END IF;
      PERFORM bar_local.raise_business('TAX_SNAPSHOT_IMMUTABLE','A posted sale tax snapshot cannot be changed.');
    END IF;
  ELSIF TG_TABLE_NAME='sale_lines' THEN
    IF OLD.tax_included IS DISTINCT FROM NEW.tax_included
       OR OLD.tax_config_version IS DISTINCT FROM NEW.tax_config_version
       OR OLD.gross_subtotal IS DISTINCT FROM NEW.gross_subtotal
       OR OLD.gross_discount IS DISTINCT FROM NEW.gross_discount
       OR OLD.unit_price IS DISTINCT FROM NEW.unit_price
       OR OLD.tax_rate IS DISTINCT FROM NEW.tax_rate
       OR OLD.line_subtotal IS DISTINCT FROM NEW.line_subtotal
       OR OLD.line_discount IS DISTINCT FROM NEW.line_discount
       OR OLD.line_tax IS DISTINCT FROM NEW.line_tax
       OR OLD.line_total IS DISTINCT FROM NEW.line_total THEN
      PERFORM bar_local.raise_business('TAX_SNAPSHOT_IMMUTABLE','A posted sale-line tax allocation cannot be changed.');
    END IF;
  ELSIF TG_TABLE_NAME='tab_lines' THEN
    IF OLD.tax_included IS DISTINCT FROM NEW.tax_included
       OR OLD.tax_config_version IS DISTINCT FROM NEW.tax_config_version
       OR OLD.gross_subtotal IS DISTINCT FROM NEW.gross_subtotal
       OR OLD.gross_discount IS DISTINCT FROM NEW.gross_discount
       OR OLD.unit_price IS DISTINCT FROM NEW.unit_price
       OR OLD.tax_rate IS DISTINCT FROM NEW.tax_rate
       OR OLD.line_subtotal IS DISTINCT FROM NEW.line_subtotal
       OR OLD.line_tax IS DISTINCT FROM NEW.line_tax
       OR OLD.line_total IS DISTINCT FROM NEW.line_total THEN
      PERFORM bar_local.raise_business('TAX_SNAPSHOT_IMMUTABLE','A saved tab-line tax allocation cannot be changed.');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.protect_tax_snapshot_update() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.protect_tax_snapshot_update() FROM PUBLIC,bar_local_runtime;
CREATE TRIGGER sales_tax_snapshot_immutable BEFORE UPDATE ON bar_local.sales
  FOR EACH ROW EXECUTE FUNCTION bar_local.protect_tax_snapshot_update();
CREATE TRIGGER sale_lines_tax_snapshot_immutable BEFORE UPDATE ON bar_local.sale_lines
  FOR EACH ROW EXECUTE FUNCTION bar_local.protect_tax_snapshot_update();
CREATE TRIGGER tab_lines_tax_snapshot_immutable BEFORE UPDATE ON bar_local.tab_lines
  FOR EACH ROW EXECUTE FUNCTION bar_local.protect_tax_snapshot_update();
