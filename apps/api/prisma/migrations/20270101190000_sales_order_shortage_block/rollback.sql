-- Expand-only operational rollback (ADR-181).
-- Deploy the previous application binary and keep the table and the permission.
-- The previous binary reads neither: every confirmation behaves as if the setting
-- were off. Dropping the table would erase which companies turned the block on and who did.
--
-- This rollback intentionally performs no DDL and no data mutation.
SELECT
  (SELECT COUNT(*) FROM `sales_order_settings`) AS `retained_sales_order_settings`,
  (SELECT COUNT(*) FROM `sales_order_settings` WHERE `block_confirm_on_shortage` = TRUE) AS `companies_no_longer_blocked`;
