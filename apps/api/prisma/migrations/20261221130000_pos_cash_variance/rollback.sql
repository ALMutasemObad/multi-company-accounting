-- ADR-091 rollback. Refuses while any shift references a posted variance
-- journal: reverse or archive those documents first.
SET @pos_variance_documents = (SELECT COUNT(*) FROM `accounting_documents` WHERE `document_type` = 'POS_CASH_VARIANCE');
SET @guard = IF(@pos_variance_documents > 0,
  'SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Refusing POS cash variance rollback; variance journals exist''',
  'DO 0');
PREPARE pos_variance_guard FROM @guard;
EXECUTE pos_variance_guard;
DEALLOCATE PREPARE pos_variance_guard;

ALTER TABLE `pos_shifts` DROP FOREIGN KEY `pos_shifts_variance_document_company_fkey`;
DROP INDEX `pos_shifts_variance_document_id_company_id_key` ON `pos_shifts`;
ALTER TABLE `pos_shifts` DROP COLUMN `variance_document_id`;
DELETE FROM `company_accounting_default_mappings` WHERE `key` = 'POS_CASH_OVER_SHORT';
ALTER TABLE `company_accounting_default_mappings` MODIFY `key` ENUM('CUSTOMER_RECEIVABLE_DEFAULT', 'SUPPLIER_PAYABLE_DEFAULT', 'SALES_REVENUE_DEFAULT', 'SERVICE_REVENUE_DEFAULT', 'PURCHASE_EXPENSE_DEFAULT', 'INVENTORY_ASSET', 'INVENTORY_COGS', 'INVENTORY_GAIN', 'INVENTORY_LOSS', 'INVENTORY_OPENING_EQUITY', 'REALIZED_FX_GAIN', 'REALIZED_FX_LOSS', 'RETAINED_EARNINGS', 'PAYROLL_EXPENSE', 'PAYROLL_PAYABLE', 'EMPLOYEE_EXPENSE_DEFAULT', 'EMPLOYEE_REIMBURSEMENT_PAYABLE', 'PAYROLL_DEDUCTIONS_PAYABLE') NOT NULL;
ALTER TABLE `accounting_documents` MODIFY `document_type` ENUM('MANUAL_JOURNAL', 'INVENTORY_ADJUSTMENT', 'RECEIPT', 'PAYMENT', 'PERIOD_CLOSE', 'SALES_INVOICE', 'SALES_CREDIT_NOTE', 'PURCHASE_INVOICE', 'PURCHASE_DEBIT_NOTE', 'PAYROLL_ACCRUAL', 'EMPLOYEE_EXPENSE_ACCRUAL', 'CUSTOMER_REFUND', 'CASH_TRANSFER', 'FIXED_ASSET_DEPRECIATION', 'FIXED_ASSET_DISPOSAL') NOT NULL;
