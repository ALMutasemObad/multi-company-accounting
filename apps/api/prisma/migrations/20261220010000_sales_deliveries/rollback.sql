-- Expand-only operational rollback (ADR-080).
-- Deploy the previous application binary and keep these tables and the
-- permission in place. The previous binary does not reference them, and sales
-- orders, their invoices and stock are unaffected because a delivery note
-- writes no journal, receivable or stock movement.
-- Dropping the schema would lose the record of what was handed to customers.
--
-- A later forward migration may archive or remove an unused schema only after
-- an explicit retention review. This rollback intentionally performs no DDL
-- and no data mutation on both empty and used databases.
SELECT
  (SELECT COUNT(*) FROM `sales_deliveries`) AS `retained_sales_deliveries`,
  (SELECT COUNT(*) FROM `sales_delivery_lines`) AS `retained_sales_delivery_lines`;
