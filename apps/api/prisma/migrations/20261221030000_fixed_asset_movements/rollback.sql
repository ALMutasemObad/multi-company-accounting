-- Expand-only operational rollback (ADR-064).
-- Deploy the previous application binary and keep this table in place. The
-- previous binary does not reference it, and movements already recorded stay
-- available when the feature is deployed again.
-- Dropping the schema would lose the movement history users entered, with no
-- accounting reason to destroy the audit trail of where assets have been.
--
-- A later forward migration may archive or remove an unused schema only after
-- an explicit retention review. This rollback intentionally performs no DDL
-- and no data mutation on both empty and used databases.
SELECT
  (SELECT COUNT(*) FROM `fixed_asset_movements`) AS `retained_fixed_asset_movements`;
