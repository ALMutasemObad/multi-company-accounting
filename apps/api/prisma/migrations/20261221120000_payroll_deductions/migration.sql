-- ADR-090: payroll deductions and one-off adjustments.
ALTER TABLE `company_accounting_default_mappings` MODIFY `key` ENUM('CUSTOMER_RECEIVABLE_DEFAULT', 'SUPPLIER_PAYABLE_DEFAULT', 'SALES_REVENUE_DEFAULT', 'SERVICE_REVENUE_DEFAULT', 'PURCHASE_EXPENSE_DEFAULT', 'INVENTORY_ASSET', 'INVENTORY_COGS', 'INVENTORY_GAIN', 'INVENTORY_LOSS', 'INVENTORY_OPENING_EQUITY', 'REALIZED_FX_GAIN', 'REALIZED_FX_LOSS', 'RETAINED_EARNINGS', 'PAYROLL_EXPENSE', 'PAYROLL_PAYABLE', 'EMPLOYEE_EXPENSE_DEFAULT', 'EMPLOYEE_REIMBURSEMENT_PAYABLE', 'PAYROLL_DEDUCTIONS_PAYABLE') NOT NULL;

ALTER TABLE `payroll_runs` ADD COLUMN `encrypted_adjustments` JSON NULL;

-- Backfill only the exact base-template account when it is an eligible leaf
-- liability. Otherwise the key stays UNMAPPED until an administrator sets it.
INSERT INTO `company_accounting_default_mappings` (`company_id`, `key`, `account_id`, `version`, `source`)
SELECT a.`company_id`, 'PAYROLL_DEDUCTIONS_PAYABLE', a.`id`, 0, 'LEGACY_BACKFILL'
FROM `accounts` a
JOIN `account_types` t ON t.`id` = a.`account_type_id` AND t.`class` = 'LIABILITY'
WHERE a.`source_template_code` = 'SMALL_BUSINESS_GENERAL' AND a.`source_template_key` = 'other-payables'
  AND a.`is_active` = 1 AND a.`allows_posting` = 1
  AND NOT EXISTS (SELECT 1 FROM `accounts` c WHERE c.`parent_account_id` = a.`id` AND c.`company_id` = a.`company_id`)
  AND NOT EXISTS (
    SELECT 1 FROM `company_accounting_default_mappings` m
    WHERE m.`company_id` = a.`company_id` AND m.`key` = 'PAYROLL_DEDUCTIONS_PAYABLE'
  );
