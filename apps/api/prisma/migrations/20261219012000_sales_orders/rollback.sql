-- Expand-only operational rollback (ADR-075).
-- Deploy the previous application binary and keep these tables, permissions
-- and code sequences in place. The previous binary does not reference them,
-- and the sales invoices drafted from orders stay ordinary sales invoices.
-- Dropping the schema would lose which quantities each order already billed.
--
-- A later forward migration may archive or remove an unused schema only after
-- an explicit retention review. This rollback intentionally performs no DDL
-- and no data mutation on both empty and used databases.
SELECT
  (SELECT COUNT(*) FROM `sales_orders`) AS `retained_sales_orders`,
  (SELECT COUNT(*) FROM `sales_order_lines`) AS `retained_sales_order_lines`,
  (SELECT COUNT(*) FROM `sales_order_invoices`) AS `retained_sales_order_invoices`,
  (SELECT COUNT(*) FROM `sales_order_invoice_lines`) AS `retained_sales_order_invoice_lines`;
