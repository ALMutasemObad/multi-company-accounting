-- Expand-only operational rollback (ADR-103).
-- Deploy the previous application binary and keep these columns and indexes
-- in place. The previous binary does not reference them, and the warranty
-- and insurance details already entered stay available when the feature is
-- deployed again.
-- Dropping the columns would lose cover details users typed from their
-- warranty cards and insurance policies, with no accounting reason to
-- destroy master data.
--
-- A later forward migration may archive or remove an unused schema only
-- after an explicit retention review. This rollback intentionally performs
-- no DDL and no data mutation on both empty and used databases.
SELECT
  (SELECT COUNT(*) FROM `fixed_assets`
    WHERE `warranty_end_date` IS NOT NULL
       OR `insurer_name` IS NOT NULL
       OR `insurance_policy_number` IS NOT NULL
       OR `insurance_end_date` IS NOT NULL) AS `retained_fixed_asset_cover_rows`;
