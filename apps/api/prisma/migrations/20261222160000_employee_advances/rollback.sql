-- Rollback for 20261222160000_employee_advances (ADR-093).
-- Refuses while any advance or its journal exists, so no history is lost.
SET @employee_advances = (SELECT COUNT(*) FROM `employee_advances`)
  + (SELECT COUNT(*) FROM `accounting_documents` WHERE `document_type` = 'EMPLOYEE_ADVANCE');
SET @guard = IF(@employee_advances > 0,
  'SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Refusing employee advance rollback; advances exist''',
  'DO 0');
PREPARE employee_advances_guard FROM @guard;
EXECUTE employee_advances_guard;
DEALLOCATE PREPARE employee_advances_guard;

DELETE `role_permissions` FROM `role_permissions`
JOIN `permissions` ON `permissions`.`id` = `role_permissions`.`permission_id`
WHERE `permissions`.`code` LIKE 'employee_advances.%';
DELETE FROM `permissions` WHERE `code` LIKE 'employee_advances.%';

DROP TABLE `employee_advance_settlements`;
DROP TABLE `employee_advances`;
DELETE FROM `document_sequences` WHERE `document_type` = 'EMPLOYEE_ADVANCE';
DELETE FROM `company_accounting_default_mappings` WHERE `key` = 'EMPLOYEE_ADVANCES';
ALTER TABLE `company_accounting_default_mappings` MODIFY `key` ENUM('CUSTOMER_RECEIVABLE_DEFAULT', 'SUPPLIER_PAYABLE_DEFAULT', 'SALES_REVENUE_DEFAULT', 'SERVICE_REVENUE_DEFAULT', 'PURCHASE_EXPENSE_DEFAULT', 'INVENTORY_ASSET', 'INVENTORY_COGS', 'INVENTORY_GAIN', 'INVENTORY_LOSS', 'INVENTORY_OPENING_EQUITY', 'REALIZED_FX_GAIN', 'REALIZED_FX_LOSS', 'RETAINED_EARNINGS', 'PAYROLL_EXPENSE', 'PAYROLL_PAYABLE', 'EMPLOYEE_EXPENSE_DEFAULT', 'EMPLOYEE_REIMBURSEMENT_PAYABLE', 'PAYROLL_DEDUCTIONS_PAYABLE', 'POS_CASH_OVER_SHORT') NOT NULL;
ALTER TABLE `accounting_documents` MODIFY `document_type` ENUM('MANUAL_JOURNAL', 'INVENTORY_ADJUSTMENT', 'RECEIPT', 'PAYMENT', 'PERIOD_CLOSE', 'SALES_INVOICE', 'SALES_CREDIT_NOTE', 'PURCHASE_INVOICE', 'PURCHASE_DEBIT_NOTE', 'PAYROLL_ACCRUAL', 'EMPLOYEE_EXPENSE_ACCRUAL', 'CUSTOMER_REFUND', 'CASH_TRANSFER', 'FIXED_ASSET_DEPRECIATION', 'FIXED_ASSET_DISPOSAL', 'POS_CASH_VARIANCE') NOT NULL;
