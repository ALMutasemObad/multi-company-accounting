-- ADR-108: advances recovered through payroll.
-- Expand-only: two nullable columns and one lookup index; no existing row changes.
ALTER TABLE `employee_advances`
  ADD COLUMN `installment_amount` DECIMAL(19, 4) NULL,
  ADD CONSTRAINT `employee_advances_installment_chk`
    CHECK (`installment_amount` IS NULL OR (`installment_amount` > 0 AND `installment_amount` <= `amount`));

ALTER TABLE `employee_advance_settlements`
  ADD COLUMN `payroll_run_public_id` CHAR(36) NULL;

CREATE INDEX `employee_advance_settlements_payroll_run_idx`
  ON `employee_advance_settlements` (`company_id`, `payroll_run_public_id`);
