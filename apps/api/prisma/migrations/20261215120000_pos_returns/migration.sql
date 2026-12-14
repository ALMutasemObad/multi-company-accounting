-- ADR-031: POS returns through a sales credit note and a customer cash refund.
ALTER TABLE `accounting_documents` MODIFY `document_type` ENUM('MANUAL_JOURNAL', 'INVENTORY_ADJUSTMENT', 'RECEIPT', 'PAYMENT', 'PERIOD_CLOSE', 'SALES_INVOICE', 'SALES_CREDIT_NOTE', 'PURCHASE_INVOICE', 'PURCHASE_DEBIT_NOTE', 'PAYROLL_ACCRUAL', 'EMPLOYEE_EXPENSE_ACCRUAL', 'CUSTOMER_REFUND') NOT NULL;

CREATE TABLE `customer_refunds` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT UNSIGNED NOT NULL,
  `accounting_document_id` BIGINT UNSIGNED NOT NULL,
  `customer_id` BIGINT UNSIGNED NOT NULL,
  `receivable_item_id` BIGINT UNSIGNED NOT NULL,
  `cash_bank_account_id` BIGINT UNSIGNED NOT NULL,
  `payment_method_id` BIGINT UNSIGNED NOT NULL,
  `currency_id` BIGINT UNSIGNED NOT NULL,
  `amount` DECIMAL(19, 4) NOT NULL,
  `reference_number` VARCHAR(100) NULL,
  `counterparty_name_snapshot` VARCHAR(200) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `customer_refunds_accounting_document_id_key` (`accounting_document_id`),
  UNIQUE KEY `customer_refunds_id_company_id_key` (`id`, `company_id`),
  UNIQUE KEY `customer_refunds_accounting_document_id_company_id_key` (`accounting_document_id`, `company_id`),
  KEY `customer_refunds_receivable_item_id_company_id_idx` (`receivable_item_id`, `company_id`),
  KEY `customer_refunds_customer_id_company_id_idx` (`customer_id`, `company_id`),
  KEY `customer_refunds_cash_bank_account_id_company_id_idx` (`cash_bank_account_id`, `company_id`),
  KEY `customer_refunds_payment_method_id_idx` (`payment_method_id`),
  KEY `customer_refunds_currency_id_idx` (`currency_id`),
  CONSTRAINT `customer_refunds_amount_chk` CHECK (`amount` > 0),
  CONSTRAINT `customer_refunds_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `customer_refunds_document_company_fkey` FOREIGN KEY (`accounting_document_id`, `company_id`) REFERENCES `accounting_documents` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `customer_refunds_customer_company_fkey` FOREIGN KEY (`customer_id`, `company_id`) REFERENCES `customers` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `customer_refunds_receivable_item_company_fkey` FOREIGN KEY (`receivable_item_id`, `company_id`) REFERENCES `receivable_items` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `customer_refunds_cash_bank_account_company_fkey` FOREIGN KEY (`cash_bank_account_id`, `company_id`) REFERENCES `cash_bank_accounts` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `customer_refunds_payment_method_id_fkey` FOREIGN KEY (`payment_method_id`) REFERENCES `payment_methods` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `customer_refunds_currency_id_fkey` FOREIGN KEY (`currency_id`) REFERENCES `currencies` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `pos_returns` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT UNSIGNED NOT NULL,
  `pos_sale_id` BIGINT UNSIGNED NOT NULL,
  `credit_note_id` BIGINT UNSIGNED NOT NULL,
  `customer_refund_id` BIGINT UNSIGNED NOT NULL,
  `completed_by_id` BIGINT UNSIGNED NOT NULL,
  `reason` VARCHAR(500) NOT NULL,
  `completed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `pos_returns_credit_note_id_key` (`credit_note_id`),
  UNIQUE KEY `pos_returns_customer_refund_id_key` (`customer_refund_id`),
  UNIQUE KEY `pos_returns_id_company_id_key` (`id`, `company_id`),
  UNIQUE KEY `pos_returns_credit_note_id_company_id_key` (`credit_note_id`, `company_id`),
  UNIQUE KEY `pos_returns_customer_refund_id_company_id_key` (`customer_refund_id`, `company_id`),
  KEY `pos_returns_pos_sale_id_company_id_idx` (`pos_sale_id`, `company_id`),
  KEY `pos_returns_company_id_completed_at_id_idx` (`company_id`, `completed_at`, `id`),
  KEY `pos_returns_completed_by_id_idx` (`completed_by_id`),
  CONSTRAINT `pos_returns_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `pos_returns_pos_sale_company_fkey` FOREIGN KEY (`pos_sale_id`, `company_id`) REFERENCES `pos_sales` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `pos_returns_credit_note_company_fkey` FOREIGN KEY (`credit_note_id`, `company_id`) REFERENCES `sales_invoices` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `pos_returns_customer_refund_company_fkey` FOREIGN KEY (`customer_refund_id`, `company_id`) REFERENCES `customer_refunds` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `pos_returns_completed_by_id_fkey` FOREIGN KEY (`completed_by_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `permissions` (`code`, `module`, `description_ar`)
VALUES ('pos.returns', 'pos', 'تنفيذ مرتجع نقدي لبيع نقاط البيع')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` = 'pos.returns'
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;

CREATE TABLE `pos_return_lines` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT UNSIGNED NOT NULL,
  `pos_return_id` BIGINT UNSIGNED NOT NULL,
  `source_line_number` SMALLINT UNSIGNED NOT NULL,
  `quantity` DECIMAL(19, 6) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `pos_return_lines_pos_return_id_source_line_number_key` (`pos_return_id`, `source_line_number`),
  KEY `pos_return_lines_pos_return_id_company_id_idx` (`pos_return_id`, `company_id`),
  CONSTRAINT `pos_return_lines_quantity_chk` CHECK (`quantity` > 0),
  CONSTRAINT `pos_return_lines_return_company_fkey` FOREIGN KEY (`pos_return_id`, `company_id`) REFERENCES `pos_returns` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
