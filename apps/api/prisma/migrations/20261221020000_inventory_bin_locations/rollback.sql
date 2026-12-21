-- Expand-only operational rollback (ADR-063).
-- Deploy the previous application binary and keep this table in place. The
-- previous binary does not reference it, and bin locations already set stay
-- available when the feature is deployed again. Stock-count lines keep the
-- location and shelf snapshots they already took.
-- Dropping the schema would lose the default locations users entered, with
-- no accounting reason to destroy master data.
--
-- A later forward migration may archive or remove an unused schema only after
-- an explicit retention review. This rollback intentionally performs no DDL
-- and no data mutation on both empty and used databases.
SELECT
  (SELECT COUNT(*) FROM `inventory_bin_locations`) AS `retained_inventory_bin_locations`;
