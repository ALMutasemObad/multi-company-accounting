-- ADR-103: warranty and insurance cover on fixed-asset cards.
-- Expand-only: four nullable columns and two lookup indexes on
-- `fixed_assets`; no existing column or row changes, and cards without
-- cover keep working exactly as before.
ALTER TABLE `fixed_assets`
  ADD COLUMN `warranty_end_date` DATE NULL,
  ADD COLUMN `insurer_name` VARCHAR(160) NULL,
  ADD COLUMN `insurance_policy_number` VARCHAR(80) NULL,
  ADD COLUMN `insurance_end_date` DATE NULL;

CREATE INDEX `fixed_assets_company_warranty_end_idx`
  ON `fixed_assets` (`company_id`, `warranty_end_date`);

CREATE INDEX `fixed_assets_company_insurance_end_idx`
  ON `fixed_assets` (`company_id`, `insurance_end_date`);
