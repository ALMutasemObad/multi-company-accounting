-- ADR-074: annual operating budgets and their lines. No accounting effect.
-- Expand-only. Rollback: see rollback.sql in this folder.

CREATE TABLE `budgets` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `fiscal_year_id` BIGINT UNSIGNED NOT NULL,
    `branch_id` BIGINT UNSIGNED NULL,
    `name` VARCHAR(120) NOT NULL,
    `status` ENUM('DRAFT', 'APPROVED') NOT NULL DEFAULT 'DRAFT',
    `notes` VARCHAR(1000) NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_by` BIGINT UNSIGNED NOT NULL,
    `approved_by` BIGINT UNSIGNED NULL,
    `approved_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `budgets_fiscal_year_id_company_id_idx`(`fiscal_year_id`, `company_id`),
    INDEX `budgets_branch_id_company_id_idx`(`branch_id`, `company_id`),
    INDEX `budgets_created_by_idx`(`created_by`),
    INDEX `budgets_approved_by_idx`(`approved_by`),
    UNIQUE INDEX `budgets_id_company_id_key`(`id`, `company_id`),
    UNIQUE INDEX `budgets_company_year_name_key`(`company_id`, `fiscal_year_id`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `budget_lines` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `budget_id` BIGINT UNSIGNED NOT NULL,
    `account_id` BIGINT UNSIGNED NOT NULL,
    `fiscal_period_id` BIGINT UNSIGNED NOT NULL,
    `amount` DECIMAL(19, 4) NOT NULL,

    INDEX `budget_lines_budget_id_company_id_idx`(`budget_id`, `company_id`),
    INDEX `budget_lines_account_id_company_id_idx`(`account_id`, `company_id`),
    INDEX `budget_lines_fiscal_period_id_company_id_idx`(`fiscal_period_id`, `company_id`),
    UNIQUE INDEX `budget_lines_budget_account_period_key`(`budget_id`, `account_id`, `fiscal_period_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `budgets` ADD CONSTRAINT `budgets_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `budgets` ADD CONSTRAINT `budgets_fiscal_year_id_company_id_fkey` FOREIGN KEY (`fiscal_year_id`, `company_id`) REFERENCES `fiscal_years`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `budgets` ADD CONSTRAINT `budgets_branch_id_company_id_fkey` FOREIGN KEY (`branch_id`, `company_id`) REFERENCES `branches`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `budgets` ADD CONSTRAINT `budgets_created_by_fkey` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `budgets` ADD CONSTRAINT `budgets_approved_by_fkey` FOREIGN KEY (`approved_by`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `budget_lines` ADD CONSTRAINT `budget_lines_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `budget_lines` ADD CONSTRAINT `budget_lines_budget_id_company_id_fkey` FOREIGN KEY (`budget_id`, `company_id`) REFERENCES `budgets`(`id`, `company_id`) ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE `budget_lines` ADD CONSTRAINT `budget_lines_account_id_company_id_fkey` FOREIGN KEY (`account_id`, `company_id`) REFERENCES `accounts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `budget_lines` ADD CONSTRAINT `budget_lines_fiscal_period_id_company_id_fkey` FOREIGN KEY (`fiscal_period_id`, `company_id`) REFERENCES `fiscal_periods`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

INSERT INTO `permissions` (`code`, `module`, `description_ar`)
VALUES
  ('budgets.view', 'budgets', 'عرض الموازنات وتقرير الفعلي مقابل الموازنة'),
  ('budgets.manage', 'budgets', 'إنشاء الموازنات وتعديل مسوداتها وحذفها'),
  ('budgets.approve', 'budgets', 'اعتماد الموازنات وإعادة فتحها')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('budgets.view', 'budgets.manage', 'budgets.approve')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
