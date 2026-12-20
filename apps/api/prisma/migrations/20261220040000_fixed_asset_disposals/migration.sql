-- ADR-047: disposal and sale of fixed assets, approved through the ADR-005
-- engine and posted through the PostingEngine. Expand-only.
ALTER TABLE `accounting_documents` MODIFY `document_type` ENUM('MANUAL_JOURNAL', 'INVENTORY_ADJUSTMENT', 'RECEIPT', 'PAYMENT', 'PERIOD_CLOSE', 'SALES_INVOICE', 'SALES_CREDIT_NOTE', 'PURCHASE_INVOICE', 'PURCHASE_DEBIT_NOTE', 'PAYROLL_ACCRUAL', 'EMPLOYEE_EXPENSE_ACCRUAL', 'CUSTOMER_REFUND', 'CASH_TRANSFER', 'FIXED_ASSET_DEPRECIATION', 'FIXED_ASSET_DISPOSAL') NOT NULL;

ALTER TABLE `fixed_assets` MODIFY `status` ENUM('IN_USE', 'IN_STORAGE', 'UNDER_MAINTENANCE', 'VOIDED', 'DISPOSED') NOT NULL DEFAULT 'IN_USE';

ALTER TABLE `approval_requests` MODIFY `subject_type` ENUM('FINANCIAL_CLOSE_RUN','PROFESSIONAL_TIMESHEET','EMPLOYEE_EXPENSE_CLAIM','PAYROLL_RUN','STOCK_COUNT_SESSION','FIXED_ASSET_DISPOSAL') NOT NULL;

CREATE TABLE `fixed_asset_disposals` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT UNSIGNED NOT NULL,
  `accounting_document_id` BIGINT UNSIGNED NOT NULL,
  `fixed_asset_id` BIGINT UNSIGNED NOT NULL,
  `active_asset_id` BIGINT UNSIGNED NULL,
  `disposal_kind` ENUM('SALE', 'WRITE_OFF') NOT NULL,
  `proceeds` DECIMAL(19, 4) NOT NULL,
  `proceeds_account_id` BIGINT UNSIGNED NULL,
  `gain_loss_account_id` BIGINT UNSIGNED NOT NULL,
  `cost` DECIMAL(19, 4) NOT NULL,
  `accumulated_depreciation` DECIMAL(19, 4) NOT NULL,
  `net_book_value` DECIMAL(19, 4) NOT NULL,
  `gain_loss` DECIMAL(19, 4) NOT NULL,
  `previous_status` ENUM('IN_USE', 'IN_STORAGE', 'UNDER_MAINTENANCE') NOT NULL,
  `approval_status` ENUM('NOT_REQUESTED', 'PENDING', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'NOT_REQUESTED',
  `approval_snapshot_hash_sha256` BINARY(32) NULL,
  `rejection_reason` VARCHAR(500) NULL,
  `notes` VARCHAR(500) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `fixed_asset_disposals_accounting_document_id_key` (`accounting_document_id`),
  UNIQUE KEY `fixed_asset_disposals_id_company_id_key` (`id`, `company_id`),
  UNIQUE KEY `fixed_asset_disposals_document_id_company_id_key` (`accounting_document_id`, `company_id`),
  UNIQUE KEY `fixed_asset_disposals_company_id_active_asset_id_key` (`company_id`, `active_asset_id`),
  KEY `fixed_asset_disposals_fixed_asset_id_company_id_idx` (`fixed_asset_id`, `company_id`),
  KEY `fixed_asset_disposals_proceeds_account_id_company_id_idx` (`proceeds_account_id`, `company_id`),
  KEY `fixed_asset_disposals_gain_loss_account_id_company_id_idx` (`gain_loss_account_id`, `company_id`),
  CONSTRAINT `fixed_asset_disposals_active_chk` CHECK (`active_asset_id` IS NULL OR `active_asset_id` = `fixed_asset_id`),
  CONSTRAINT `fixed_asset_disposals_amounts_chk` CHECK (
    `proceeds` >= 0 AND `cost` >= 0 AND `accumulated_depreciation` >= 0 AND `net_book_value` >= 0
    AND ((`disposal_kind` = 'SALE' AND `proceeds` > 0 AND `proceeds_account_id` IS NOT NULL)
      OR (`disposal_kind` = 'WRITE_OFF' AND `proceeds` = 0 AND `proceeds_account_id` IS NULL))
  ),
  CONSTRAINT `fixed_asset_disposals_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fixed_asset_disposals_document_company_fkey` FOREIGN KEY (`accounting_document_id`, `company_id`) REFERENCES `accounting_documents` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fixed_asset_disposals_asset_company_fkey` FOREIGN KEY (`fixed_asset_id`, `company_id`) REFERENCES `fixed_assets` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fixed_asset_disposals_proceeds_account_company_fkey` FOREIGN KEY (`proceeds_account_id`, `company_id`) REFERENCES `accounts` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fixed_asset_disposals_gain_loss_account_company_fkey` FOREIGN KEY (`gain_loss_account_id`, `company_id`) REFERENCES `accounts` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('fixed_assets.dispose', 'fixed_assets', 'استبعاد الأصول الثابتة وبيعها وطلب اعتماد ذلك وترحيله وعكسه')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` = 'fixed_assets.dispose'
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
