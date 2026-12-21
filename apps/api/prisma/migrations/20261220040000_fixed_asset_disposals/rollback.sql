-- Expand-only operational rollback (ADR-047).
-- Deploy the previous application binary and keep this table, the enum values
-- and the permission in place. The previous binary does not create disposals;
-- posted disposals stay ordinary journal entries, and a DISPOSED card reads as
-- an unknown status to that binary until it is redeployed forward.
--
-- A later forward migration may remove an unused schema only after an explicit
-- retention review. This rollback intentionally performs no DDL and no data
-- mutation on both empty and used databases.
SELECT
  (SELECT COUNT(*) FROM `fixed_asset_disposals`) AS `retained_fixed_asset_disposals`,
  (SELECT COUNT(*) FROM `fixed_assets` WHERE `status` = 'DISPOSED') AS `retained_disposed_fixed_assets`;
