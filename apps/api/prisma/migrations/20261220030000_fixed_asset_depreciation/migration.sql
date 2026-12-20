-- ADR-046: monthly straight-line depreciation of fixed assets. Expand-only.
-- A depreciation run is an accounting document posted through the PostingEngine.
ALTER TABLE `accounting_documents` MODIFY `document_type` ENUM('MANUAL_JOURNAL', 'INVENTORY_ADJUSTMENT', 'RECEIPT', 'PAYMENT', 'PERIOD_CLOSE', 'SALES_INVOICE', 'SALES_CREDIT_NOTE', 'PURCHASE_INVOICE', 'PURCHASE_DEBIT_NOTE', 'PAYROLL_ACCRUAL', 'EMPLOYEE_EXPENSE_ACCRUAL', 'CUSTOMER_REFUND', 'CASH_TRANSFER', 'FIXED_ASSET_DEPRECIATION') NOT NULL;

ALTER TABLE `fixed_assets`
  ADD COLUMN `depreciation_start_date` DATE NULL AFTER `acquisition_cost`,
  ADD COLUMN `useful_life_months` SMALLINT UNSIGNED NULL AFTER `depreciation_start_date`,
  ADD COLUMN `residual_value` DECIMAL(19, 4) NOT NULL DEFAULT 0 AFTER `useful_life_months`,
  ADD COLUMN `opening_accumulated_depreciation` DECIMAL(19, 4) NOT NULL DEFAULT 0 AFTER `residual_value`;

ALTER TABLE `fixed_assets`
  ADD CONSTRAINT `fixed_assets_useful_life_chk` CHECK (`useful_life_months` IS NULL OR `useful_life_months` > 0),
  ADD CONSTRAINT `fixed_assets_depreciation_values_chk` CHECK (
    `residual_value` >= 0
    AND `opening_accumulated_depreciation` >= 0
    AND `residual_value` <= `acquisition_cost`
    AND `opening_accumulated_depreciation` <= `acquisition_cost` - `residual_value`
  );

CREATE TABLE `fixed_asset_depreciation_runs` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT UNSIGNED NOT NULL,
  `accounting_document_id` BIGINT UNSIGNED NOT NULL,
  `depreciation_month` CHAR(7) NOT NULL,
  `active_month` CHAR(7) NULL,
  `asset_count` INTEGER UNSIGNED NOT NULL,
  `total_amount` DECIMAL(19, 4) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `fixed_asset_depreciation_runs_accounting_document_id_key` (`accounting_document_id`),
  UNIQUE KEY `fixed_asset_depreciation_runs_id_company_id_key` (`id`, `company_id`),
  UNIQUE KEY `fixed_asset_depreciation_runs_company_id_active_month_key` (`company_id`, `active_month`),
  KEY `fixed_asset_depreciation_runs_company_id_depreciation_month_idx` (`company_id`, `depreciation_month`),
  UNIQUE KEY `fixed_asset_depreciation_runs_document_id_company_id_key` (`accounting_document_id`, `company_id`),
  CONSTRAINT `fixed_asset_depreciation_runs_month_chk` CHECK (`active_month` IS NULL OR `active_month` = `depreciation_month`),
  CONSTRAINT `fixed_asset_depreciation_runs_total_chk` CHECK (`total_amount` >= 0),
  CONSTRAINT `fixed_asset_depreciation_runs_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fixed_asset_depreciation_runs_document_company_fkey` FOREIGN KEY (`accounting_document_id`, `company_id`) REFERENCES `accounting_documents` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `fixed_asset_depreciation_lines` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT UNSIGNED NOT NULL,
  `run_id` BIGINT UNSIGNED NOT NULL,
  `fixed_asset_id` BIGINT UNSIGNED NOT NULL,
  `branch_id` BIGINT UNSIGNED NOT NULL,
  `expense_account_id` BIGINT UNSIGNED NOT NULL,
  `accumulated_account_id` BIGINT UNSIGNED NOT NULL,
  `amount` DECIMAL(19, 4) NOT NULL,
  `accumulated_before` DECIMAL(19, 4) NOT NULL,
  `remaining_months_before` SMALLINT UNSIGNED NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `fixed_asset_depreciation_lines_run_id_fixed_asset_id_key` (`run_id`, `fixed_asset_id`),
  KEY `fixed_asset_depreciation_lines_run_id_company_id_idx` (`run_id`, `company_id`),
  KEY `fixed_asset_depreciation_lines_fixed_asset_id_company_id_idx` (`fixed_asset_id`, `company_id`),
  KEY `fixed_asset_depreciation_lines_branch_id_company_id_idx` (`branch_id`, `company_id`),
  KEY `fixed_asset_depreciation_lines_expense_account_id_company_id_idx` (`expense_account_id`, `company_id`),
  KEY `fixed_asset_depreciation_lines_accumulated_account_id_compa_idx` (`accumulated_account_id`, `company_id`),
  CONSTRAINT `fixed_asset_depreciation_lines_amount_chk` CHECK (`amount` > 0 AND `accumulated_before` >= 0 AND `remaining_months_before` > 0),
  CONSTRAINT `fixed_asset_depreciation_lines_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fixed_asset_depreciation_lines_run_company_fkey` FOREIGN KEY (`run_id`, `company_id`) REFERENCES `fixed_asset_depreciation_runs` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fixed_asset_depreciation_lines_asset_company_fkey` FOREIGN KEY (`fixed_asset_id`, `company_id`) REFERENCES `fixed_assets` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fixed_asset_depreciation_lines_branch_company_fkey` FOREIGN KEY (`branch_id`, `company_id`) REFERENCES `branches` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fixed_asset_depreciation_lines_expense_company_fkey` FOREIGN KEY (`expense_account_id`, `company_id`) REFERENCES `accounts` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fixed_asset_depreciation_lines_accumulated_company_fkey` FOREIGN KEY (`accumulated_account_id`, `company_id`) REFERENCES `accounts` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('fixed_assets.depreciate', 'fixed_assets', 'إنشاء تشغيل الإهلاك الشهري للأصول وترحيله وعكسه')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` = 'fixed_assets.depreciate'
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
