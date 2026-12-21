-- ADR-091: post the cash over/short of a closed POS shift.
ALTER TABLE `accounting_documents` MODIFY `document_type` ENUM('MANUAL_JOURNAL', 'INVENTORY_ADJUSTMENT', 'RECEIPT', 'PAYMENT', 'PERIOD_CLOSE', 'SALES_INVOICE', 'SALES_CREDIT_NOTE', 'PURCHASE_INVOICE', 'PURCHASE_DEBIT_NOTE', 'PAYROLL_ACCRUAL', 'EMPLOYEE_EXPENSE_ACCRUAL', 'CUSTOMER_REFUND', 'CASH_TRANSFER', 'FIXED_ASSET_DEPRECIATION', 'FIXED_ASSET_DISPOSAL', 'POS_CASH_VARIANCE') NOT NULL;
ALTER TABLE `company_accounting_default_mappings` MODIFY `key` ENUM('CUSTOMER_RECEIVABLE_DEFAULT', 'SUPPLIER_PAYABLE_DEFAULT', 'SALES_REVENUE_DEFAULT', 'SERVICE_REVENUE_DEFAULT', 'PURCHASE_EXPENSE_DEFAULT', 'INVENTORY_ASSET', 'INVENTORY_COGS', 'INVENTORY_GAIN', 'INVENTORY_LOSS', 'INVENTORY_OPENING_EQUITY', 'REALIZED_FX_GAIN', 'REALIZED_FX_LOSS', 'RETAINED_EARNINGS', 'PAYROLL_EXPENSE', 'PAYROLL_PAYABLE', 'EMPLOYEE_EXPENSE_DEFAULT', 'EMPLOYEE_REIMBURSEMENT_PAYABLE', 'PAYROLL_DEDUCTIONS_PAYABLE', 'POS_CASH_OVER_SHORT') NOT NULL;

ALTER TABLE `pos_shifts` ADD COLUMN `variance_document_id` BIGINT UNSIGNED NULL;
CREATE UNIQUE INDEX `pos_shifts_variance_document_id_company_id_key` ON `pos_shifts`(`variance_document_id`, `company_id`);
ALTER TABLE `pos_shifts`
  ADD CONSTRAINT `pos_shifts_variance_document_company_fkey` FOREIGN KEY (`variance_document_id`, `company_id`) REFERENCES `accounting_documents`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Backfill only the exact base-template account when it is an eligible leaf
-- expense. Otherwise the key stays UNMAPPED until an administrator sets it.
INSERT INTO `company_accounting_default_mappings` (`company_id`, `key`, `account_id`, `version`, `source`)
SELECT a.`company_id`, 'POS_CASH_OVER_SHORT', a.`id`, 0, 'LEGACY_BACKFILL'
FROM `accounts` a
JOIN `account_types` t ON t.`id` = a.`account_type_id` AND t.`class` = 'EXPENSE'
WHERE a.`source_template_code` = 'SMALL_BUSINESS_GENERAL' AND a.`source_template_key` = 'misc-expense'
  AND a.`is_active` = 1 AND a.`allows_posting` = 1
  AND NOT EXISTS (SELECT 1 FROM `accounts` c WHERE c.`parent_account_id` = a.`id` AND c.`company_id` = a.`company_id`)
  AND NOT EXISTS (
    SELECT 1 FROM `company_accounting_default_mappings` m
    WHERE m.`company_id` = a.`company_id` AND m.`key` = 'POS_CASH_OVER_SHORT'
  );
