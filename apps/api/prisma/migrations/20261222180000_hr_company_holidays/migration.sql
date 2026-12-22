-- ADR-050: public holidays per company. A request freezes the holidays it was counted with.
CREATE TABLE `hr_company_holidays` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `public_id` CHAR(36) NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `holiday_date` DATE NOT NULL,
    `name_ar` VARCHAR(160) NOT NULL,
    `name_en` VARCHAR(160) NULL,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `hr_company_holidays_public_id_key`(`public_id`),
    UNIQUE INDEX `hr_company_holidays_company_id_holiday_date_key`(`company_id`, `holiday_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `hr_company_holidays` ADD CONSTRAINT `hr_company_holidays_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `hr_company_holidays` ADD CONSTRAINT `hr_company_holidays_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `hr_leave_requests` ADD COLUMN `holiday_dates` VARCHAR(4100) NOT NULL DEFAULT '';
