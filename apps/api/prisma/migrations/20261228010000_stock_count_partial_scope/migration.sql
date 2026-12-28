-- ADR-160: a stock count session may cover only one location and/or shelf.
-- Expand-only: two nullable columns; existing sessions stay whole-warehouse.
ALTER TABLE `stock_count_sessions`
  ADD COLUMN `scope_location` VARCHAR(300) NULL AFTER `snapshot_at`,
  ADD COLUMN `scope_shelf` VARCHAR(120) NULL AFTER `scope_location`;
