-- ADR-036: stock counts run without freezing movement. Settlement compares each
-- counted line with the book quantity at that line's count cut-off and keeps
-- the figures it used, so the adjustment can be explained later.

ALTER TABLE `stock_count_lines`
  ADD COLUMN `settlement_cutoff_at` DATETIME(3) NULL,
  ADD COLUMN `settlement_expected_quantity` DECIMAL(19, 6) NULL,
  ADD COLUMN `settlement_variance_quantity` DECIMAL(19, 6) NULL;
