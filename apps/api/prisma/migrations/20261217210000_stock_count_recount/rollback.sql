-- Operational rollback for ADR-044. Second counts recorded since are lost.
ALTER TABLE `stock_count_lines`
  DROP FOREIGN KEY `stock_count_lines_recount_by_fk`;

ALTER TABLE `stock_count_lines`
  DROP INDEX `stock_count_lines_recount_by_fk`,
  DROP COLUMN `recount_at`,
  DROP COLUMN `recount_by_name_snapshot`,
  DROP COLUMN `recount_by_id`,
  DROP COLUMN `recount_quantity`;

ALTER TABLE `inventory_count_settings`
  DROP COLUMN `recount_variance_quantity`;
