-- ADR-070: internal transfers between the company's own cash and bank accounts.
-- Expand-only. Rollback: drop the table, then remove CASH_TRANSFER from the enum
-- once no accounting document uses it (see ADR-070).
ALTER TABLE `accounting_documents` MODIFY `document_type` ENUM('MANUAL_JOURNAL', 'INVENTORY_ADJUSTMENT', 'RECEIPT', 'PAYMENT', 'PERIOD_CLOSE', 'SALES_INVOICE', 'SALES_CREDIT_NOTE', 'PURCHASE_INVOICE', 'PURCHASE_DEBIT_NOTE', 'PAYROLL_ACCRUAL', 'EMPLOYEE_EXPENSE_ACCRUAL', 'CUSTOMER_REFUND', 'CASH_TRANSFER') NOT NULL;

CREATE TABLE `cash_transfers` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT UNSIGNED NOT NULL,
  `accounting_document_id` BIGINT UNSIGNED NOT NULL,
  `from_cash_bank_account_id` BIGINT UNSIGNED NOT NULL,
  `to_cash_bank_account_id` BIGINT UNSIGNED NOT NULL,
  `currency_id` BIGINT UNSIGNED NOT NULL,
  `exchange_rate` DECIMAL(19, 8) NOT NULL,
  `amount` DECIMAL(19, 4) NOT NULL,
  `base_amount` DECIMAL(19, 4) NOT NULL,
  `reference_number` VARCHAR(100) NULL,
  `notes` VARCHAR(1000) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `cash_transfers_accounting_document_id_key` (`accounting_document_id`),
  UNIQUE KEY `cash_transfers_id_company_id_key` (`id`, `company_id`),
  UNIQUE KEY `cash_transfers_accounting_document_id_company_id_key` (`accounting_document_id`, `company_id`),
  KEY `cash_transfers_from_cash_bank_account_id_company_id_idx` (`from_cash_bank_account_id`, `company_id`),
  KEY `cash_transfers_to_cash_bank_account_id_company_id_idx` (`to_cash_bank_account_id`, `company_id`),
  KEY `cash_transfers_currency_id_idx` (`currency_id`),
  KEY `cash_transfers_company_id_fkey` (`company_id`),
  CONSTRAINT `cash_transfers_amount_chk` CHECK (`amount` > 0 AND `base_amount` > 0 AND `exchange_rate` > 0),
  CONSTRAINT `cash_transfers_distinct_accounts_chk` CHECK (`from_cash_bank_account_id` <> `to_cash_bank_account_id`),
  CONSTRAINT `cash_transfers_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `cash_transfers_document_company_fkey` FOREIGN KEY (`accounting_document_id`, `company_id`) REFERENCES `accounting_documents` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `cash_transfers_from_account_company_fkey` FOREIGN KEY (`from_cash_bank_account_id`, `company_id`) REFERENCES `cash_bank_accounts` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `cash_transfers_to_account_company_fkey` FOREIGN KEY (`to_cash_bank_account_id`, `company_id`) REFERENCES `cash_bank_accounts` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `cash_transfers_currency_id_fkey` FOREIGN KEY (`currency_id`) REFERENCES `currencies` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `permissions` (`code`, `module`, `description_ar`)
VALUES
  ('cash_transfers.view', 'cash_transfers', 'عرض التحويلات الداخلية بين الصناديق والبنوك'),
  ('cash_transfers.manage', 'cash_transfers', 'إنشاء التحويلات الداخلية وتعديلها وإلغاؤها'),
  ('cash_transfers.post', 'cash_transfers', 'ترحيل التحويلات الداخلية وعكسها')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('cash_transfers.view', 'cash_transfers.manage', 'cash_transfers.post')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
