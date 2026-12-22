-- ADR-093: employee advances and custody with their settlements.
ALTER TABLE `accounting_documents` MODIFY `document_type` ENUM('MANUAL_JOURNAL', 'INVENTORY_ADJUSTMENT', 'RECEIPT', 'PAYMENT', 'PERIOD_CLOSE', 'SALES_INVOICE', 'SALES_CREDIT_NOTE', 'PURCHASE_INVOICE', 'PURCHASE_DEBIT_NOTE', 'PAYROLL_ACCRUAL', 'EMPLOYEE_EXPENSE_ACCRUAL', 'CUSTOMER_REFUND', 'CASH_TRANSFER', 'FIXED_ASSET_DEPRECIATION', 'FIXED_ASSET_DISPOSAL', 'POS_CASH_VARIANCE', 'EMPLOYEE_ADVANCE') NOT NULL;
ALTER TABLE `company_accounting_default_mappings` MODIFY `key` ENUM('CUSTOMER_RECEIVABLE_DEFAULT', 'SUPPLIER_PAYABLE_DEFAULT', 'SALES_REVENUE_DEFAULT', 'SERVICE_REVENUE_DEFAULT', 'PURCHASE_EXPENSE_DEFAULT', 'INVENTORY_ASSET', 'INVENTORY_COGS', 'INVENTORY_GAIN', 'INVENTORY_LOSS', 'INVENTORY_OPENING_EQUITY', 'REALIZED_FX_GAIN', 'REALIZED_FX_LOSS', 'RETAINED_EARNINGS', 'PAYROLL_EXPENSE', 'PAYROLL_PAYABLE', 'EMPLOYEE_EXPENSE_DEFAULT', 'EMPLOYEE_REIMBURSEMENT_PAYABLE', 'PAYROLL_DEDUCTIONS_PAYABLE', 'POS_CASH_OVER_SHORT', 'EMPLOYEE_ADVANCES') NOT NULL;

CREATE TABLE `employee_advances` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `public_id` CHAR(36) NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `employee_id` BIGINT UNSIGNED NOT NULL,
    `employee_number_snapshot` VARCHAR(40) NOT NULL,
    `employee_name_snapshot` VARCHAR(160) NOT NULL,
    `kind` ENUM('ADVANCE', 'CUSTODY') NOT NULL,
    `status` ENUM('DRAFT', 'PAID', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
    `currency_code` CHAR(3) NOT NULL,
    `currency_decimals` TINYINT UNSIGNED NOT NULL,
    `amount` DECIMAL(19, 4) NOT NULL,
    `settled_amount` DECIMAL(19, 4) NOT NULL DEFAULT 0,
    `purpose` VARCHAR(500) NOT NULL,
    `due_on` DATE NULL,
    `cash_bank_account_id` BIGINT UNSIGNED NULL,
    `document_id` BIGINT UNSIGNED NULL,
    `paid_on` DATE NULL,
    `cancelled_at` DATETIME(3) NULL,
    `cancel_reason` VARCHAR(500) NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `employee_advances_public_id_key`(`public_id`),
    INDEX `employee_advances_company_id_status_created_at_id_idx`(`company_id`, `status`, `created_at`, `id`),
    INDEX `employee_advances_company_id_employee_id_status_idx`(`company_id`, `employee_id`, `status`),
    UNIQUE INDEX `employee_advances_document_id_company_id_key`(`document_id`, `company_id`),
    UNIQUE INDEX `employee_advances_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `employee_advance_settlements` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `public_id` CHAR(36) NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `advance_id` BIGINT UNSIGNED NOT NULL,
    `kind` ENUM('CASH_RETURN', 'SALARY_DEDUCTION', 'EXPENSE') NOT NULL,
    `amount` DECIMAL(19, 4) NOT NULL,
    `settled_on` DATE NOT NULL,
    `description` VARCHAR(500) NOT NULL,
    `cash_bank_account_id` BIGINT UNSIGNED NULL,
    `cost_center_id` BIGINT UNSIGNED NULL,
    `document_id` BIGINT UNSIGNED NOT NULL,
    `reversed_on` DATE NULL,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `employee_advance_settlements_public_id_key`(`public_id`),
    INDEX `employee_advance_settlements_advance_id_company_id_id_idx`(`advance_id`, `company_id`, `id`),
    INDEX `employee_advance_settlements_company_id_settled_on_idx`(`company_id`, `settled_on`),
    UNIQUE INDEX `employee_advance_settlements_document_id_company_id_key`(`document_id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `employee_advances` ADD CONSTRAINT `employee_advances_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `employee_advances` ADD CONSTRAINT `employee_advances_employee_id_company_id_fkey` FOREIGN KEY (`employee_id`, `company_id`) REFERENCES `employees`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `employee_advances` ADD CONSTRAINT `employee_advances_cash_bank_account_id_company_id_fkey` FOREIGN KEY (`cash_bank_account_id`, `company_id`) REFERENCES `cash_bank_accounts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `employee_advances` ADD CONSTRAINT `employee_advances_document_id_company_id_fkey` FOREIGN KEY (`document_id`, `company_id`) REFERENCES `accounting_documents`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `employee_advances` ADD CONSTRAINT `employee_advances_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `employee_advance_settlements` ADD CONSTRAINT `employee_advance_settlements_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `employee_advance_settlements` ADD CONSTRAINT `employee_advance_settlements_advance_id_company_id_fkey` FOREIGN KEY (`advance_id`, `company_id`) REFERENCES `employee_advances`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `employee_advance_settlements` ADD CONSTRAINT `employee_advance_settlements_cash_bank_account_id_company_i_fkey` FOREIGN KEY (`cash_bank_account_id`, `company_id`) REFERENCES `cash_bank_accounts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `employee_advance_settlements` ADD CONSTRAINT `employee_advance_settlements_cost_center_id_company_id_fkey` FOREIGN KEY (`cost_center_id`, `company_id`) REFERENCES `cost_centers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `employee_advance_settlements` ADD CONSTRAINT `employee_advance_settlements_document_id_company_id_fkey` FOREIGN KEY (`document_id`, `company_id`) REFERENCES `accounting_documents`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `employee_advance_settlements` ADD CONSTRAINT `employee_advance_settlements_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE `employee_advances` ADD CONSTRAINT `employee_advances_amount_chk` CHECK (`amount` > 0 AND `settled_amount` >= 0 AND `settled_amount` <= `amount`);
ALTER TABLE `employee_advances` ADD CONSTRAINT `employee_advances_paid_chk` CHECK (`status` <> 'PAID' OR (`document_id` IS NOT NULL AND `paid_on` IS NOT NULL AND `cash_bank_account_id` IS NOT NULL));
ALTER TABLE `employee_advances` ADD CONSTRAINT `employee_advances_unpaid_chk` CHECK (`status` = 'PAID' OR `settled_amount` = 0);
ALTER TABLE `employee_advances` ADD CONSTRAINT `employee_advances_cancel_chk` CHECK ((`status` = 'CANCELLED') = (`cancelled_at` IS NOT NULL));
ALTER TABLE `employee_advance_settlements` ADD CONSTRAINT `employee_advance_settlements_amount_chk` CHECK (`amount` > 0);
ALTER TABLE `employee_advance_settlements` ADD CONSTRAINT `employee_advance_settlements_cash_chk` CHECK ((`kind` = 'CASH_RETURN') = (`cash_bank_account_id` IS NOT NULL));
ALTER TABLE `employee_advance_settlements` ADD CONSTRAINT `employee_advance_settlements_center_chk` CHECK (`kind` = 'EXPENSE' OR `cost_center_id` IS NULL);

-- Backfill only the exact base-template account when it is an eligible leaf
-- asset. Otherwise the key stays UNMAPPED until an administrator sets it.
INSERT INTO `company_accounting_default_mappings` (`company_id`, `key`, `account_id`, `version`, `source`)
SELECT a.`company_id`, 'EMPLOYEE_ADVANCES', a.`id`, 0, 'LEGACY_BACKFILL'
FROM `accounts` a
JOIN `account_types` t ON t.`id` = a.`account_type_id` AND t.`class` = 'ASSET'
WHERE a.`source_template_code` = 'SMALL_BUSINESS_GENERAL' AND a.`source_template_key` = 'employee-advances'
  AND a.`is_active` = 1 AND a.`allows_posting` = 1
  AND NOT EXISTS (SELECT 1 FROM `accounts` c WHERE c.`parent_account_id` = a.`id` AND c.`company_id` = a.`company_id`)
  AND NOT EXISTS (
    SELECT 1 FROM `company_accounting_default_mappings` m
    WHERE m.`company_id` = a.`company_id` AND m.`key` = 'EMPLOYEE_ADVANCES'
  );

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('employee_advances.view', 'employee_advances', 'عرض سلف الموظفين وعهدهم وأرصدتها'),
  ('employee_advances.manage', 'employee_advances', 'إنشاء مسودات السلف والعهد وإلغاؤها'),
  ('employee_advances.post', 'employee_advances', 'صرف السلف والعهد وتسويتها وعكسها')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('employee_advances.view', 'employee_advances.manage', 'employee_advances.post')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
