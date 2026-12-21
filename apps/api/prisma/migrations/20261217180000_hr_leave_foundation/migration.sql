-- ADR-050 foundation slice (expand only): HR leave types, balances and the
-- immutable balance-movement ledger, plus per-company leave settings on
-- companies (leave-year start month, weekend days default Friday/Saturday).
-- No leave-request table yet; that is the next slice. Existing rows and the
-- previous application binary are unaffected: the two company columns carry
-- defaults and the new tables are unreferenced by older code.

-- AlterTable
ALTER TABLE `companies` ADD COLUMN `hr_leave_year_start_month` TINYINT UNSIGNED NOT NULL DEFAULT 1,
    ADD COLUMN `hr_weekend_days` VARCHAR(20) NOT NULL DEFAULT '5,6';

-- CreateTable
CREATE TABLE `hr_leave_types` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `public_id` CHAR(36) NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `name_ar` VARCHAR(160) NOT NULL,
    `name_en` VARCHAR(160) NULL,
    `description` VARCHAR(500) NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `count_mode` ENUM('WORKING_DAYS', 'CALENDAR_DAYS') NOT NULL DEFAULT 'WORKING_DAYS',
    `annual_entitlement_days` DECIMAL(7, 2) NOT NULL DEFAULT 21,
    `long_service_entitlement_days` DECIMAL(7, 2) NOT NULL DEFAULT 30,
    `long_service_years` TINYINT UNSIGNED NOT NULL DEFAULT 5,
    `carry_over_cap_days` DECIMAL(7, 2) NULL,
    `allow_negative_balance` BOOLEAN NOT NULL DEFAULT false,
    `negative_balance_limit_days` DECIMAL(7, 2) NOT NULL DEFAULT 0,
    `allow_half_day` BOOLEAN NOT NULL DEFAULT true,
    `sets_on_leave_status` BOOLEAN NOT NULL DEFAULT true,
    `deducts_balance` BOOLEAN NOT NULL DEFAULT true,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `updated_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `hr_leave_types_public_id_key`(`public_id`),
    INDEX `hr_leave_types_company_id_is_active_name_ar_idx`(`company_id`, `is_active`, `name_ar`),
    UNIQUE INDEX `hr_leave_types_company_id_code_key`(`company_id`, `code`),
    UNIQUE INDEX `hr_leave_types_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `hr_leave_balances` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `public_id` CHAR(36) NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `employee_id` BIGINT UNSIGNED NOT NULL,
    `leave_type_id` BIGINT UNSIGNED NOT NULL,
    `leave_year` SMALLINT NOT NULL,
    `period_start` DATE NOT NULL,
    `period_end_exclusive` DATE NOT NULL,
    `entitlement_days` DECIMAL(7, 2) NOT NULL DEFAULT 0,
    `current_balance_days` DECIMAL(7, 2) NOT NULL DEFAULT 0,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `updated_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `hr_leave_balances_public_id_key`(`public_id`),
    INDEX `hr_leave_balances_company_id_leave_year_leave_type_id_idx`(`company_id`, `leave_year`, `leave_type_id`),
    INDEX `hr_leave_balances_employee_id_company_id_leave_year_idx`(`employee_id`, `company_id`, `leave_year`),
    UNIQUE INDEX `hr_leave_balances_company_id_employee_id_leave_type_id_leave_key`(`company_id`, `employee_id`, `leave_type_id`, `leave_year`),
    UNIQUE INDEX `hr_leave_balances_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `hr_leave_balance_movements` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `public_id` CHAR(36) NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `balance_id` BIGINT UNSIGNED NOT NULL,
    `movement_type` ENUM('GRANT', 'DEDUCT', 'REVERSAL', 'CARRY_OVER', 'EXPIRY', 'ADJUSTMENT') NOT NULL,
    `grant_kind` ENUM('INITIAL', 'LONG_SERVICE') NULL,
    `amount_days` DECIMAL(7, 2) NOT NULL,
    `effective_date` DATE NOT NULL,
    `reason` VARCHAR(500) NULL,
    `source_type` VARCHAR(40) NULL,
    `source_id` CHAR(36) NULL,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `hr_leave_balance_movements_public_id_key`(`public_id`),
    INDEX `hr_leave_balance_movements_company_id_balance_id_created_at_idx`(`company_id`, `balance_id`, `created_at`),
    INDEX `hr_leave_balance_movements_balance_id_company_id_movement_ty_idx`(`balance_id`, `company_id`, `movement_type`),
    UNIQUE INDEX `hr_leave_balance_movements_balance_id_grant_kind_key`(`balance_id`, `grant_kind`),
    UNIQUE INDEX `hr_leave_balance_movements_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `hr_leave_types` ADD CONSTRAINT `hr_leave_types_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `hr_leave_types` ADD CONSTRAINT `hr_leave_types_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `hr_leave_types` ADD CONSTRAINT `hr_leave_types_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `hr_leave_balances` ADD CONSTRAINT `hr_leave_balances_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `hr_leave_balances` ADD CONSTRAINT `hr_leave_balances_employee_id_company_id_fkey` FOREIGN KEY (`employee_id`, `company_id`) REFERENCES `employees`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `hr_leave_balances` ADD CONSTRAINT `hr_leave_balances_leave_type_id_company_id_fkey` FOREIGN KEY (`leave_type_id`, `company_id`) REFERENCES `hr_leave_types`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `hr_leave_balances` ADD CONSTRAINT `hr_leave_balances_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `hr_leave_balances` ADD CONSTRAINT `hr_leave_balances_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `hr_leave_balance_movements` ADD CONSTRAINT `hr_leave_balance_movements_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `hr_leave_balance_movements` ADD CONSTRAINT `hr_leave_balance_movements_balance_id_company_id_fkey` FOREIGN KEY (`balance_id`, `company_id`) REFERENCES `hr_leave_balances`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `hr_leave_balance_movements` ADD CONSTRAINT `hr_leave_balance_movements_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Domain checks Prisma cannot express in the schema.
ALTER TABLE `companies` ADD CONSTRAINT `companies_hr_leave_year_start_month_chk`
  CHECK (`hr_leave_year_start_month` BETWEEN 1 AND 12);
ALTER TABLE `hr_leave_types` ADD CONSTRAINT `hr_leave_types_entitlement_chk`
  CHECK (`annual_entitlement_days` >= 0 AND `long_service_entitlement_days` >= 0
    AND `long_service_years` >= 1
    AND (`carry_over_cap_days` IS NULL OR `carry_over_cap_days` >= 0)
    AND `negative_balance_limit_days` >= 0);
ALTER TABLE `hr_leave_balances` ADD CONSTRAINT `hr_leave_balances_period_chk`
  CHECK (`period_end_exclusive` > `period_start` AND `entitlement_days` >= 0);
ALTER TABLE `hr_leave_balance_movements` ADD CONSTRAINT `hr_leave_movements_amount_chk`
  CHECK (`amount_days` <> 0 AND (`grant_kind` IS NULL OR `movement_type` = 'GRANT'));
