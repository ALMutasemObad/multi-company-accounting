-- ADR-044: a line whose quantity variance is above a company threshold needs
-- an independent second count before the session can be submitted.
-- Expansion only; the control is off until a threshold is set.
ALTER TABLE `inventory_count_settings`
  ADD COLUMN `recount_variance_quantity` DECIMAL(19, 6) NULL;

ALTER TABLE `stock_count_lines`
  ADD COLUMN `recount_quantity` DECIMAL(19, 6) NULL,
  ADD COLUMN `recount_by_id` BIGINT UNSIGNED NULL,
  ADD COLUMN `recount_by_name_snapshot` VARCHAR(160) NULL,
  ADD COLUMN `recount_at` DATETIME(3) NULL,
  ADD CONSTRAINT `stock_count_lines_recount_by_fk` FOREIGN KEY (`recount_by_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
