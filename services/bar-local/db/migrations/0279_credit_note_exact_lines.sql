-- Credit-note amounts must follow the same numeric rounding as invoices.
-- Validate new or edited lines without rewriting historical evidence. Existing
-- committed operation replays return their receipt before reaching this trigger.
CREATE FUNCTION bar_local.validate_ap_credit_note_line_amounts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, bar_local AS $$
BEGIN
  IF NEW.quantity <= 0 OR NEW.unit_price < 0 OR NEW.tax_rate < 0 OR NEW.tax_rate > 1
     OR NEW.line_subtotal <> round(NEW.quantity * NEW.unit_price, 2)
     OR NEW.line_tax <> round(NEW.line_subtotal * NEW.tax_rate, 2) THEN
    PERFORM bar_local.raise_business('AP_AMOUNT_MISMATCH',
      'Credit-note line amounts must match quantity, unit price and tax rate. Refresh and review the draft.');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM bar_local.accounting_accounts
     WHERE code = NEW.expense_account_code AND active AND type IN ('expense', 'asset')
  ) THEN
    PERFORM bar_local.raise_business('ACCOUNT_NOT_FOUND',
      'Each credit-note line must use an active expense or asset account.');
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.validate_ap_credit_note_line_amounts() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.validate_ap_credit_note_line_amounts() FROM PUBLIC;
CREATE TRIGGER ap_credit_note_line_exact_amounts
  BEFORE INSERT OR UPDATE ON bar_local.ap_credit_note_lines
  FOR EACH ROW EXECUTE FUNCTION bar_local.validate_ap_credit_note_line_amounts();

-- Drafts created before this migration may already contain inconsistent
-- amounts. Keep their evidence intact and refuse promotion until corrected.
CREATE FUNCTION bar_local.validate_ap_credit_note_promotion()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, bar_local AS $$
DECLARE v_count bigint; v_subtotal numeric; v_tax numeric;
BEGIN
  SELECT count(*), COALESCE(sum(line_subtotal), 0), COALESCE(sum(line_tax), 0)
    INTO v_count, v_subtotal, v_tax FROM bar_local.ap_credit_note_lines
   WHERE ap_credit_note_id = NEW.id;
  IF v_count = 0 OR NEW.subtotal <> v_subtotal OR NEW.tax_total <> v_tax
     OR NEW.total <> v_subtotal + v_tax OR EXISTS (
       SELECT 1 FROM bar_local.ap_credit_note_lines l
        WHERE l.ap_credit_note_id = NEW.id AND (
          l.line_subtotal <> round(l.quantity * l.unit_price, 2)
          OR l.line_tax <> round(l.line_subtotal * l.tax_rate, 2)
        )
     ) THEN
    PERFORM bar_local.raise_business('AP_AMOUNT_MISMATCH',
      'Credit-note evidence does not reconcile. Review and correct the draft before approval.');
  END IF;
  IF EXISTS (
    SELECT 1 FROM bar_local.ap_credit_note_lines l
     WHERE l.ap_credit_note_id = NEW.id AND NOT EXISTS (
       SELECT 1 FROM bar_local.accounting_accounts a
        WHERE a.code = l.expense_account_code AND a.active AND a.type IN ('expense', 'asset')
     )
  ) THEN
    PERFORM bar_local.raise_business('ACCOUNT_NOT_FOUND',
      'Credit-note evidence uses an inactive or incompatible account. Review the draft before approval.');
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION bar_local.validate_ap_credit_note_promotion() OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.validate_ap_credit_note_promotion() FROM PUBLIC;
CREATE TRIGGER ap_credit_note_promotion_exact_amounts
  BEFORE UPDATE OF status ON bar_local.ap_credit_notes
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('submitted', 'approved'))
  EXECUTE FUNCTION bar_local.validate_ap_credit_note_promotion();
