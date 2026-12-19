-- ADR-076: recurring journal templates that draft manual journals on each due date.

-- CreateTable
CREATE TABLE `recurring_journal_templates` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `name` VARCHAR(200) NOT NULL,
    `description` VARCHAR(500) NOT NULL,
    `frequency` ENUM('MONTHLY', 'QUARTERLY', 'YEARLY') NOT NULL,
    `start_date` DATE NOT NULL,
    `end_date` DATE NULL,
    `next_run_date` DATE NULL,
    `run_count` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `status` ENUM('ACTIVE', 'PAUSED', 'ENDED') NOT NULL DEFAULT 'ACTIVE',
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `recurring_journal_templates_company_id_status_next_run_date__idx`(`company_id`, `status`, `next_run_date`, `id`),
    INDEX `recurring_journal_templates_created_by_id_idx`(`created_by_id`),
    UNIQUE INDEX `recurring_journal_templates_company_id_name_key`(`company_id`, `name`),
    UNIQUE INDEX `recurring_journal_templates_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `recurring_journal_template_lines` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `template_id` BIGINT UNSIGNED NOT NULL,
    `line_number` SMALLINT UNSIGNED NOT NULL,
    `account_id` BIGINT UNSIGNED NOT NULL,
    `cost_center_id` BIGINT UNSIGNED NULL,
    `description` VARCHAR(500) NULL,
    `debit_amount` DECIMAL(19, 4) NOT NULL,
    `credit_amount` DECIMAL(19, 4) NOT NULL,

    INDEX `recurring_journal_template_lines_template_id_company_id_idx`(`template_id`, `company_id`),
    INDEX `recurring_journal_template_lines_account_id_company_id_idx`(`account_id`, `company_id`),
    INDEX `recurring_journal_template_lines_cost_center_id_company_id_idx`(`cost_center_id`, `company_id`),
    UNIQUE INDEX `recurring_journal_template_lines_template_id_line_number_key`(`template_id`, `line_number`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `recurring_journal_runs` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `template_id` BIGINT UNSIGNED NOT NULL,
    `run_date` DATE NOT NULL,
    `accounting_document_id` BIGINT UNSIGNED NOT NULL,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `recurring_journal_runs_accounting_document_id_key`(`accounting_document_id`),
    INDEX `recurring_journal_runs_template_id_company_id_idx`(`template_id`, `company_id`),
    INDEX `recurring_journal_runs_created_by_id_idx`(`created_by_id`),
    UNIQUE INDEX `recurring_journal_runs_template_id_run_date_key`(`template_id`, `run_date`),
    UNIQUE INDEX `recurring_journal_runs_accounting_document_id_company_id_key`(`accounting_document_id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `recurring_journal_templates` ADD CONSTRAINT `recurring_journal_templates_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_journal_templates` ADD CONSTRAINT `recurring_journal_templates_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_journal_template_lines` ADD CONSTRAINT `recurring_journal_template_lines_template_id_company_id_fkey` FOREIGN KEY (`template_id`, `company_id`) REFERENCES `recurring_journal_templates`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_journal_template_lines` ADD CONSTRAINT `recurring_journal_template_lines_account_id_company_id_fkey` FOREIGN KEY (`account_id`, `company_id`) REFERENCES `accounts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_journal_template_lines` ADD CONSTRAINT `recurring_journal_template_lines_cost_center_id_company_id_fkey` FOREIGN KEY (`cost_center_id`, `company_id`) REFERENCES `cost_centers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_journal_runs` ADD CONSTRAINT `recurring_journal_runs_template_id_company_id_fkey` FOREIGN KEY (`template_id`, `company_id`) REFERENCES `recurring_journal_templates`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_journal_runs` ADD CONSTRAINT `recurring_journal_runs_accounting_document_id_company_id_fkey` FOREIGN KEY (`accounting_document_id`, `company_id`) REFERENCES `accounting_documents`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_journal_runs` ADD CONSTRAINT `recurring_journal_runs_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE `recurring_journal_templates` ADD CONSTRAINT `recurring_journal_templates_dates_chk` CHECK (`end_date` IS NULL OR `end_date` >= `start_date`);
ALTER TABLE `recurring_journal_template_lines` ADD CONSTRAINT `recurring_journal_template_lines_amounts_chk` CHECK (`debit_amount` >= 0 AND `credit_amount` >= 0 AND ((`debit_amount` > 0) <> (`credit_amount` > 0)));

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('recurring_journals.view', 'recurring_journals', 'عرض قوالب القيود المتكررة'),
  ('recurring_journals.manage', 'recurring_journals', 'إنشاء قوالب القيود المتكررة وتعديلها وإيقافها وتوليد مسوداتها')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('recurring_journals.view', 'recurring_journals.manage')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
