-- Expand-only operational rollback (ADR-046).
-- Deploy the previous application binary and keep these tables, columns,
-- the FIXED_ASSET_DEPRECIATION document type and the permission in place. The
-- previous binary does not read them, and posted depreciation stays ordinary
-- journal entries in the ledger. Dropping the schema would lose which months
-- and assets were depreciated.
--
-- A later forward migration may remove an unused schema only after an explicit
-- retention review. This rollback intentionally performs no DDL and no data
-- mutation on both empty and used databases.
SELECT
  (SELECT COUNT(*) FROM `fixed_asset_depreciation_runs`) AS `retained_fixed_asset_depreciation_runs`,
  (SELECT COUNT(*) FROM `fixed_asset_depreciation_lines`) AS `retained_fixed_asset_depreciation_lines`;
