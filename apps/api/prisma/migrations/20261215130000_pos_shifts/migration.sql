-- ADR-032: cashier shifts on a cash account with a Z report and counted-cash variance.

-- AlterTable
ALTER TABLE `pos_returns` ADD COLUMN `shift_id` BIGINT UNSIGNED NULL;

-- AlterTable
ALTER TABLE `pos_sales` ADD COLUMN `shift_id` BIGINT UNSIGNED NULL;

-- CreateTable
CREATE TABLE `pos_shifts` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `cash_bank_account_id` BIGINT UNSIGNED NOT NULL,
    `opened_by_id` BIGINT UNSIGNED NOT NULL,
    `status` ENUM('OPEN', 'CLOSED') NOT NULL DEFAULT 'OPEN',
    `opening_float` DECIMAL(19, 4) NOT NULL,
    `opened_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `closed_by_id` BIGINT UNSIGNED NULL,
    `closed_at` DATETIME(3) NULL,
    `sales_count` INTEGER UNSIGNED NULL,
    `sales_total` DECIMAL(19, 4) NULL,
    `returns_count` INTEGER UNSIGNED NULL,
    `refunds_total` DECIMAL(19, 4) NULL,
    `expected_cash` DECIMAL(19, 4) NULL,
    `counted_cash` DECIMAL(19, 4) NULL,
    `variance` DECIMAL(19, 4) NULL,
    `closing_note` VARCHAR(500) NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 1,

    INDEX `pos_shifts_company_id_opened_at_id_idx`(`company_id`, `opened_at`, `id`),
    INDEX `pos_shifts_cash_bank_account_id_company_id_idx`(`cash_bank_account_id`, `company_id`),
    INDEX `pos_shifts_opened_by_id_idx`(`opened_by_id`),
    INDEX `pos_shifts_closed_by_id_idx`(`closed_by_id`),
    UNIQUE INDEX `pos_shifts_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `pos_open_shifts` (
    `cash_bank_account_id` BIGINT UNSIGNED NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `shift_id` BIGINT UNSIGNED NOT NULL,

    UNIQUE INDEX `pos_open_shifts_shift_id_key`(`shift_id`),
    INDEX `pos_open_shifts_cash_bank_account_id_company_id_idx`(`cash_bank_account_id`, `company_id`),
    UNIQUE INDEX `pos_open_shifts_shift_id_company_id_key`(`shift_id`, `company_id`),
    PRIMARY KEY (`cash_bank_account_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `pos_returns_shift_id_company_id_idx` ON `pos_returns`(`shift_id`, `company_id`);

-- CreateIndex
CREATE INDEX `pos_sales_shift_id_company_id_idx` ON `pos_sales`(`shift_id`, `company_id`);

-- AddForeignKey
ALTER TABLE `pos_sales` ADD CONSTRAINT `pos_sales_shift_id_company_id_fkey` FOREIGN KEY (`shift_id`, `company_id`) REFERENCES `pos_shifts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `pos_returns` ADD CONSTRAINT `pos_returns_shift_id_company_id_fkey` FOREIGN KEY (`shift_id`, `company_id`) REFERENCES `pos_shifts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `pos_shifts` ADD CONSTRAINT `pos_shifts_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `pos_shifts` ADD CONSTRAINT `pos_shifts_cash_bank_account_id_company_id_fkey` FOREIGN KEY (`cash_bank_account_id`, `company_id`) REFERENCES `cash_bank_accounts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `pos_shifts` ADD CONSTRAINT `pos_shifts_opened_by_id_fkey` FOREIGN KEY (`opened_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `pos_shifts` ADD CONSTRAINT `pos_shifts_closed_by_id_fkey` FOREIGN KEY (`closed_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `pos_open_shifts` ADD CONSTRAINT `pos_open_shifts_cash_bank_account_id_company_id_fkey` FOREIGN KEY (`cash_bank_account_id`, `company_id`) REFERENCES `cash_bank_accounts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `pos_open_shifts` ADD CONSTRAINT `pos_open_shifts_shift_id_company_id_fkey` FOREIGN KEY (`shift_id`, `company_id`) REFERENCES `pos_shifts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `pos_shifts` ADD CONSTRAINT `pos_shifts_opening_float_chk` CHECK (`opening_float` >= 0);
ALTER TABLE `pos_shifts` ADD CONSTRAINT `pos_shifts_counted_cash_chk` CHECK (`counted_cash` IS NULL OR `counted_cash` >= 0);
ALTER TABLE `pos_shifts` ADD CONSTRAINT `pos_shifts_closed_state_chk` CHECK (
  (`status` = 'OPEN' AND `closed_at` IS NULL AND `closed_by_id` IS NULL AND `counted_cash` IS NULL)
  OR (`status` = 'CLOSED' AND `closed_at` IS NOT NULL AND `closed_by_id` IS NOT NULL AND `counted_cash` IS NOT NULL
      AND `expected_cash` IS NOT NULL AND `variance` IS NOT NULL)
);

INSERT INTO `permissions` (`code`, `module`, `description_ar`)
VALUES ('pos.shifts', 'pos', 'فتح وإغلاق وردية صندوق نقاط البيع')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` = 'pos.shifts'
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
