-- ADR-107: POS terminals per branch, and the terminal a shift was opened on. Expand only.
CREATE TABLE `pos_terminals` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `branch_id` BIGINT UNSIGNED NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `name_ar` VARCHAR(160) NOT NULL,
    `name_en` VARCHAR(160) NULL,
    `warehouse_id` BIGINT UNSIGNED NOT NULL,
    `cash_bank_account_id` BIGINT UNSIGNED NOT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 1,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `updated_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `pos_terminals_company_id_code_key`(`company_id`, `code`),
    UNIQUE INDEX `pos_terminals_id_company_id_key`(`id`, `company_id`),
    UNIQUE INDEX `pos_terminals_cash_bank_account_id_company_id_key`(`cash_bank_account_id`, `company_id`),
    INDEX `pos_terminals_branch_id_company_id_idx`(`branch_id`, `company_id`),
    INDEX `pos_terminals_warehouse_id_company_id_idx`(`warehouse_id`, `company_id`),
    INDEX `pos_terminals_created_by_id_idx`(`created_by_id`),
    INDEX `pos_terminals_updated_by_id_idx`(`updated_by_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `pos_terminals` ADD CONSTRAINT `pos_terminals_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `pos_terminals` ADD CONSTRAINT `pos_terminals_branch_id_company_id_fkey` FOREIGN KEY (`branch_id`, `company_id`) REFERENCES `branches`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `pos_terminals` ADD CONSTRAINT `pos_terminals_warehouse_id_company_id_fkey` FOREIGN KEY (`warehouse_id`, `company_id`) REFERENCES `warehouses`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `pos_terminals` ADD CONSTRAINT `pos_terminals_cash_bank_account_id_company_id_fkey` FOREIGN KEY (`cash_bank_account_id`, `company_id`) REFERENCES `cash_bank_accounts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `pos_terminals` ADD CONSTRAINT `pos_terminals_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `pos_terminals` ADD CONSTRAINT `pos_terminals_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `pos_shifts` ADD COLUMN `terminal_id` BIGINT UNSIGNED NULL;
CREATE INDEX `pos_shifts_terminal_id_company_id_idx` ON `pos_shifts`(`terminal_id`, `company_id`);
ALTER TABLE `pos_shifts` ADD CONSTRAINT `pos_shifts_terminal_id_company_id_fkey` FOREIGN KEY (`terminal_id`, `company_id`) REFERENCES `pos_terminals`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

INSERT INTO `permissions` (`code`, `module`, `description_ar`)
VALUES ('pos.terminals.manage', 'pos', 'إضافة محطات نقاط البيع وتعديلها وإيقافها')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` = 'pos.terminals.manage'
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
