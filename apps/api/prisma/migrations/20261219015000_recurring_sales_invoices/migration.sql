-- ADR-079: recurring sales invoice templates that draft sales invoices on each due date.

-- CreateTable
CREATE TABLE `recurring_sales_invoice_templates` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `name` VARCHAR(200) NOT NULL,
    `customer_id` BIGINT UNSIGNED NOT NULL,
    `description` VARCHAR(500) NOT NULL,
    `notes` VARCHAR(1000) NULL,
    `due_days` SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    `frequency` ENUM('MONTHLY', 'QUARTERLY', 'YEARLY') NOT NULL,
    `start_date` DATE NOT NULL,
    `end_date` DATE NULL,
    `next_run_date` DATE NULL,
    `run_count` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `status` ENUM('ACTIVE', 'PAUSED', 'ENDED') NOT NULL DEFAULT 'ACTIVE',
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `recurring_sales_invoice_templates_company_id_status_next_run_idx`(`company_id`, `status`, `next_run_date`, `id`),
    INDEX `recurring_sales_invoice_templates_customer_id_company_id_idx`(`customer_id`, `company_id`),
    INDEX `recurring_sales_invoice_templates_created_by_id_idx`(`created_by_id`),
    UNIQUE INDEX `recurring_sales_invoice_templates_company_id_name_key`(`company_id`, `name`),
    UNIQUE INDEX `recurring_sales_invoice_templates_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `recurring_sales_invoice_template_lines` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `template_id` BIGINT UNSIGNED NOT NULL,
    `line_number` SMALLINT UNSIGNED NOT NULL,
    `description` VARCHAR(500) NOT NULL,
    `quantity` DECIMAL(19, 4) NOT NULL,
    `unit_price` DECIMAL(19, 4) NOT NULL,
    `discount_amount` DECIMAL(19, 4) NOT NULL DEFAULT 0,
    `revenue_account_id` BIGINT UNSIGNED NOT NULL,
    `cost_center_id` BIGINT UNSIGNED NULL,
    `tax_rate_id` BIGINT UNSIGNED NULL,

    INDEX `recurring_sales_invoice_template_lines_template_id_company_i_idx`(`template_id`, `company_id`),
    INDEX `recurring_sales_invoice_template_lines_revenue_account_id_co_idx`(`revenue_account_id`, `company_id`),
    INDEX `recurring_sales_invoice_template_lines_cost_center_id_compan_idx`(`cost_center_id`, `company_id`),
    INDEX `recurring_sales_invoice_template_lines_tax_rate_id_company_i_idx`(`tax_rate_id`, `company_id`),
    UNIQUE INDEX `recurring_sales_invoice_template_lines_template_id_line_numb_key`(`template_id`, `line_number`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `recurring_sales_invoice_runs` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `template_id` BIGINT UNSIGNED NOT NULL,
    `run_date` DATE NOT NULL,
    `sales_invoice_id` BIGINT UNSIGNED NOT NULL,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `recurring_sales_invoice_runs_sales_invoice_id_key`(`sales_invoice_id`),
    INDEX `recurring_sales_invoice_runs_template_id_company_id_idx`(`template_id`, `company_id`),
    INDEX `recurring_sales_invoice_runs_created_by_id_idx`(`created_by_id`),
    UNIQUE INDEX `recurring_sales_invoice_runs_template_id_run_date_key`(`template_id`, `run_date`),
    UNIQUE INDEX `recurring_sales_invoice_runs_sales_invoice_id_company_id_key`(`sales_invoice_id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `recurring_sales_invoice_templates` ADD CONSTRAINT `recurring_sales_invoice_templates_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_sales_invoice_templates` ADD CONSTRAINT `recurring_sales_invoice_templates_customer_id_company_id_fkey` FOREIGN KEY (`customer_id`, `company_id`) REFERENCES `customers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_sales_invoice_templates` ADD CONSTRAINT `recurring_sales_invoice_templates_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_sales_invoice_template_lines` ADD CONSTRAINT `recurring_sales_invoice_template_lines_template_id_company__fkey` FOREIGN KEY (`template_id`, `company_id`) REFERENCES `recurring_sales_invoice_templates`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_sales_invoice_template_lines` ADD CONSTRAINT `recurring_sales_invoice_template_lines_revenue_account_id_c_fkey` FOREIGN KEY (`revenue_account_id`, `company_id`) REFERENCES `accounts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_sales_invoice_template_lines` ADD CONSTRAINT `recurring_sales_invoice_template_lines_cost_center_id_compa_fkey` FOREIGN KEY (`cost_center_id`, `company_id`) REFERENCES `cost_centers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_sales_invoice_template_lines` ADD CONSTRAINT `recurring_sales_invoice_template_lines_tax_rate_id_company__fkey` FOREIGN KEY (`tax_rate_id`, `company_id`) REFERENCES `tax_rates`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_sales_invoice_runs` ADD CONSTRAINT `recurring_sales_invoice_runs_template_id_company_id_fkey` FOREIGN KEY (`template_id`, `company_id`) REFERENCES `recurring_sales_invoice_templates`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_sales_invoice_runs` ADD CONSTRAINT `recurring_sales_invoice_runs_sales_invoice_id_company_id_fkey` FOREIGN KEY (`sales_invoice_id`, `company_id`) REFERENCES `sales_invoices`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `recurring_sales_invoice_runs` ADD CONSTRAINT `recurring_sales_invoice_runs_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE `recurring_sales_invoice_templates` ADD CONSTRAINT `recurring_sales_invoice_templates_dates_chk` CHECK (`end_date` IS NULL OR `end_date` >= `start_date`);
ALTER TABLE `recurring_sales_invoice_templates` ADD CONSTRAINT `recurring_sales_invoice_templates_due_days_chk` CHECK (`due_days` <= 365);
ALTER TABLE `recurring_sales_invoice_template_lines` ADD CONSTRAINT `recurring_sales_invoice_template_lines_amounts_chk` CHECK (`quantity` > 0 AND `unit_price` >= 0 AND `discount_amount` >= 0 AND `discount_amount` <= `quantity` * `unit_price`);

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('recurring_sales_invoices.view', 'recurring_sales_invoices', 'عرض قوالب فواتير المبيعات المتكررة'),
  ('recurring_sales_invoices.manage', 'recurring_sales_invoices', 'إنشاء قوالب فواتير المبيعات المتكررة وتعديلها وإيقافها وتوليد مسوداتها')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('recurring_sales_invoices.view', 'recurring_sales_invoices.manage')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
