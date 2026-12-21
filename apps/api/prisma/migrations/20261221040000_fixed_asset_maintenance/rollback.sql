-- Expand-only operational rollback (ADR-065).
-- Deploy the previous application binary and keep this table in place. The
-- previous binary does not reference it, and maintenance records already
-- entered stay available when the feature is deployed again. Cards left
-- UNDER_MAINTENANCE by an open record keep that status, which the previous
-- binary already understands and can change by hand.
-- Dropping the schema would lose the maintenance history users entered.
--
-- A later forward migration may archive or remove an unused schema only after
-- an explicit retention review. This rollback intentionally performs no DDL
-- and no data mutation on both empty and used databases.
SELECT
  (SELECT COUNT(*) FROM `fixed_asset_maintenance_records`) AS `retained_fixed_asset_maintenance_records`;
