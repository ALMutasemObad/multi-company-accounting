-- Expand-only operational rollback (ADR-062).
-- Deploy the previous application binary and keep this table in place. The
-- previous binary does not reference it, and reorder levels already set stay
-- available when the feature is deployed again.
-- Dropping the schema would lose the minimum and reorder quantities users
-- entered, with no accounting reason to destroy planning data.
--
-- A later forward migration may archive or remove an unused schema only after
-- an explicit retention review. This rollback intentionally performs no DDL
-- and no data mutation on both empty and used databases.
SELECT
  (SELECT COUNT(*) FROM `inventory_reorder_levels`) AS `retained_inventory_reorder_levels`;
