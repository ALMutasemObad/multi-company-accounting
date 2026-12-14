-- ADR-030: accrual posting and payment linkage for payroll runs and employee expense claims.
ALTER TABLE `accounting_documents` MODIFY `document_type` ENUM('MANUAL_JOURNAL', 'INVENTORY_ADJUSTMENT', 'RECEIPT', 'PAYMENT', 'PERIOD_CLOSE', 'SALES_INVOICE', 'SALES_CREDIT_NOTE', 'PURCHASE_INVOICE', 'PURCHASE_DEBIT_NOTE', 'PAYROLL_ACCRUAL', 'EMPLOYEE_EXPENSE_ACCRUAL') NOT NULL;

ALTER TABLE `company_accounting_default_mappings` MODIFY `key` ENUM('CUSTOMER_RECEIVABLE_DEFAULT', 'SUPPLIER_PAYABLE_DEFAULT', 'SALES_REVENUE_DEFAULT', 'SERVICE_REVENUE_DEFAULT', 'PURCHASE_EXPENSE_DEFAULT', 'INVENTORY_ASSET', 'INVENTORY_COGS', 'INVENTORY_GAIN', 'INVENTORY_LOSS', 'INVENTORY_OPENING_EQUITY', 'REALIZED_FX_GAIN', 'REALIZED_FX_LOSS', 'RETAINED_EARNINGS', 'PAYROLL_EXPENSE', 'PAYROLL_PAYABLE', 'EMPLOYEE_EXPENSE_DEFAULT', 'EMPLOYEE_REIMBURSEMENT_PAYABLE') NOT NULL;

ALTER TABLE `employee_expense_claims` DROP CONSTRAINT `employee_expense_claims_state_chk`;
ALTER TABLE `employee_expense_claims` MODIFY `status` ENUM('DRAFT', 'AWAITING_APPROVAL', 'READY_FOR_PAYMENT', 'POSTED') NOT NULL DEFAULT 'DRAFT';

ALTER TABLE `payroll_runs`
  ADD COLUMN `accrual_document_id` BIGINT UNSIGNED NULL,
  ADD COLUMN `payment_id` BIGINT UNSIGNED NULL;
CREATE UNIQUE INDEX `payroll_runs_accrual_document_id_company_id_key` ON `payroll_runs`(`accrual_document_id`, `company_id`);
CREATE UNIQUE INDEX `payroll_runs_payment_id_company_id_key` ON `payroll_runs`(`payment_id`, `company_id`);
ALTER TABLE `payroll_runs`
  ADD CONSTRAINT `payroll_runs_accrual_document_company_fkey` FOREIGN KEY (`accrual_document_id`, `company_id`) REFERENCES `accounting_documents`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT `payroll_runs_payment_company_fkey` FOREIGN KEY (`payment_id`, `company_id`) REFERENCES `payments`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `employee_expense_claims`
  ADD COLUMN `accrual_document_id` BIGINT UNSIGNED NULL,
  ADD COLUMN `payment_id` BIGINT UNSIGNED NULL;
CREATE UNIQUE INDEX `employee_expense_claims_accrual_document_id_company_id_key` ON `employee_expense_claims`(`accrual_document_id`, `company_id`);
CREATE UNIQUE INDEX `employee_expense_claims_payment_id_company_id_key` ON `employee_expense_claims`(`payment_id`, `company_id`);
ALTER TABLE `employee_expense_claims`
  ADD CONSTRAINT `employee_expense_claims_accrual_document_company_fkey` FOREIGN KEY (`accrual_document_id`, `company_id`) REFERENCES `accounting_documents`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT `employee_expense_claims_payment_company_fkey` FOREIGN KEY (`payment_id`, `company_id`) REFERENCES `payments`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `employee_expense_claims` ADD CONSTRAINT `employee_expense_claims_state_chk` CHECK (
  (`status` = 'DRAFT' AND `active_snapshot_hash_sha256` IS NULL AND `submitted_at` IS NULL AND `approved_at` IS NULL AND `approved_by_id` IS NULL AND `accrual_document_id` IS NULL AND `payment_id` IS NULL)
  OR (`status` = 'AWAITING_APPROVAL' AND `active_snapshot_hash_sha256` IS NOT NULL AND `submitted_at` IS NOT NULL AND `approved_at` IS NULL AND `approved_by_id` IS NULL AND `accrual_document_id` IS NULL AND `payment_id` IS NULL)
  OR (`status` = 'READY_FOR_PAYMENT' AND `active_snapshot_hash_sha256` IS NOT NULL AND `submitted_at` IS NOT NULL AND `approved_at` IS NOT NULL AND `approved_by_id` IS NOT NULL AND `accrual_document_id` IS NULL AND `payment_id` IS NULL)
  OR (`status` = 'POSTED' AND `active_snapshot_hash_sha256` IS NOT NULL AND `submitted_at` IS NOT NULL AND `approved_at` IS NOT NULL AND `approved_by_id` IS NOT NULL AND `accrual_document_id` IS NOT NULL)
);
ALTER TABLE `payroll_runs` ADD CONSTRAINT `payroll_runs_financial_state_chk` CHECK (
  (`status` = 'POSTED' AND `accrual_document_id` IS NOT NULL)
  OR (`status` <> 'POSTED' AND `accrual_document_id` IS NULL AND `payment_id` IS NULL)
);

-- Backfill only the exact base-template accounts that are eligible leaves of
-- the required class. Anything else stays UNMAPPED until an administrator sets it.
INSERT INTO `company_accounting_default_mappings` (`company_id`, `key`, `account_id`, `version`, `source`)
SELECT a.`company_id`, k.`mapping_key`, a.`id`, 0, 'LEGACY_BACKFILL'
FROM (
  SELECT 'PAYROLL_EXPENSE' AS `mapping_key`, 'salary-expense' AS `template_key`, 'EXPENSE' AS `account_class`
  UNION ALL SELECT 'PAYROLL_PAYABLE', 'salaries-payable', 'LIABILITY'
  UNION ALL SELECT 'EMPLOYEE_EXPENSE_DEFAULT', 'misc-expense', 'EXPENSE'
  UNION ALL SELECT 'EMPLOYEE_REIMBURSEMENT_PAYABLE', 'accrued-expenses', 'LIABILITY'
) k
JOIN `accounts` a ON a.`source_template_code` = 'SMALL_BUSINESS_GENERAL' AND a.`source_template_key` = k.`template_key`
JOIN `account_types` t ON t.`id` = a.`account_type_id` AND t.`class` = k.`account_class`
WHERE a.`is_active` = 1 AND a.`allows_posting` = 1
  AND NOT EXISTS (SELECT 1 FROM `accounts` c WHERE c.`parent_account_id` = a.`id` AND c.`company_id` = a.`company_id`)
  AND NOT EXISTS (
    SELECT 1 FROM `company_accounting_default_mappings` m
    WHERE m.`company_id` = a.`company_id` AND m.`key` = k.`mapping_key`
  );

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
('employee_expenses.fulfill', 'employee_expenses', 'ترحيل مطالبات المصروفات المعتمدة وإعداد سند صرفها'),
('accounting_defaults.manage', 'accounts', 'تعديل الحسابات الافتراضية للعمليات');
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles` JOIN `permissions` ON `permissions`.`code` IN ('employee_expenses.fulfill', 'accounting_defaults.manage')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
