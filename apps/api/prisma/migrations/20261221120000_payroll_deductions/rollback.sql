-- ADR-090 rollback is safe only before the first use of deductions. Once a run
-- carries adjustments or a payroll accrual has posted a deductions line, keep
-- the data and deploy a compatibility release followed by a forward migration.
SET @payroll_adjusted_runs = (SELECT COUNT(*) FROM `payroll_runs` WHERE `encrypted_adjustments` IS NOT NULL);
SET @payroll_deduction_accruals = (
  SELECT COUNT(*) FROM `accounting_documents` d
  JOIN `journal_entries` e ON e.`accounting_document_id` = d.`id`
  JOIN `journal_lines` l ON l.`journal_entry_id` = e.`id`
  WHERE d.`document_type` = 'PAYROLL_ACCRUAL' AND l.`line_number` > 2
);
SET @payroll_deductions_rollback_sql = IF(
  @payroll_adjusted_runs = 0 AND @payroll_deduction_accruals = 0,
  'SELECT 1',
  'SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Refusing payroll deductions rollback; adjustments or posted deductions exist'''
);
PREPARE payroll_deductions_rollback_statement FROM @payroll_deductions_rollback_sql;
EXECUTE payroll_deductions_rollback_statement;
DEALLOCATE PREPARE payroll_deductions_rollback_statement;

DELETE FROM `company_accounting_default_mappings` WHERE `key` = 'PAYROLL_DEDUCTIONS_PAYABLE';
ALTER TABLE `company_accounting_default_mappings` MODIFY `key` ENUM('CUSTOMER_RECEIVABLE_DEFAULT', 'SUPPLIER_PAYABLE_DEFAULT', 'SALES_REVENUE_DEFAULT', 'SERVICE_REVENUE_DEFAULT', 'PURCHASE_EXPENSE_DEFAULT', 'INVENTORY_ASSET', 'INVENTORY_COGS', 'INVENTORY_GAIN', 'INVENTORY_LOSS', 'INVENTORY_OPENING_EQUITY', 'REALIZED_FX_GAIN', 'REALIZED_FX_LOSS', 'RETAINED_EARNINGS', 'PAYROLL_EXPENSE', 'PAYROLL_PAYABLE', 'EMPLOYEE_EXPENSE_DEFAULT', 'EMPLOYEE_REIMBURSEMENT_PAYABLE') NOT NULL;
ALTER TABLE `payroll_runs` DROP COLUMN `encrypted_adjustments`;
