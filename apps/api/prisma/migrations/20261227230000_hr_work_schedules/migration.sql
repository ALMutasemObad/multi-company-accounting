-- ADR-053 slice 1: work schedules per company, owned by HR.
-- Expand-only: one new table, nothing existing changes. An end time at or
-- before the start time means the shift crosses midnight. default_company_id
-- mirrors company_id only on the default row, so its unique index enforces
-- at most one default schedule per company in the database itself.
CREATE TABLE `hr_work_schedules` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `public_id` CHAR(36) NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `name_ar` VARCHAR(160) NOT NULL,
    `name_en` VARCHAR(160) NULL,
    `start_time` CHAR(5) NOT NULL,
    `end_time` CHAR(5) NOT NULL,
    `work_days` VARCHAR(20) NOT NULL,
    `late_grace_minutes` SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    `is_default` BOOLEAN NOT NULL DEFAULT false,
    `default_company_id` BIGINT UNSIGNED NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `updated_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `hr_work_schedules_public_id_key`(`public_id`),
    UNIQUE INDEX `hr_work_schedules_id_company_id_key`(`id`, `company_id`),
    UNIQUE INDEX `hr_work_schedules_default_company_key`(`default_company_id`),
    INDEX `hr_work_schedules_company_id_is_active_name_ar_idx`(`company_id`, `is_active`, `name_ar`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `hr_work_schedules` ADD CONSTRAINT `hr_work_schedules_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `hr_work_schedules` ADD CONSTRAINT `hr_work_schedules_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `hr_work_schedules` ADD CONSTRAINT `hr_work_schedules_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
