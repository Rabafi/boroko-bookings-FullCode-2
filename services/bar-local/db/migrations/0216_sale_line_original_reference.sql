-- Repair: sale_lines.original_sale_line_id was never added by the chain,
-- but the 0157 tax-snapshot trigger and the 0193 prep-route triggers read
-- NEW.original_sale_line_id on every sale-line insert. On a fresh database
-- every sale therefore failed with 'record "new" has no field
-- "original_sale_line_id"'. Add the intended nullable self-reference:
-- normal sale lines leave it NULL; return/compensating lines point at the
-- original line whose tax/prep snapshot they inherit.

ALTER TABLE bar_local.sale_lines
  ADD COLUMN IF NOT EXISTS original_sale_line_id uuid REFERENCES bar_local.sale_lines(id);

CREATE INDEX IF NOT EXISTS sale_lines_original_line_idx
  ON bar_local.sale_lines (original_sale_line_id);
