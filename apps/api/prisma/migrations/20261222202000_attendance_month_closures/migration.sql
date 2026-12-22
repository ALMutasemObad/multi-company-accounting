-- ADR-110: a closed attendance month and the totals it was closed with. No payroll or ledger effect.
CREATE TABLE `attendance_month_closures` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `month` CHAR(7) NOT NULL,
    `closed_by_id` BIGINT UNSIGNED NOT NULL,
    `closed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `attendance_month_closures_company_id_month_key`(`company_id`, `month`),
    UNIQUE INDEX `attendance_month_closures_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `attendance_month_closure_rows` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `closure_id` BIGINT UNSIGNED NOT NULL,
    `employee_id` BIGINT UNSIGNED NOT NULL,
    `employee_public_id` CHAR(36) NOT NULL,
    `employee_number` VARCHAR(40) NOT NULL,
    `name_ar` VARCHAR(160) NOT NULL,
    `name_en` VARCHAR(160) NULL,
    `workdays` INTEGER UNSIGNED NOT NULL,
    `present_days` INTEGER UNSIGNED NOT NULL,
    `late_days` INTEGER UNSIGNED NOT NULL,
    `absent_days` DECIMAL(4, 1) NOT NULL,
    `leave_days` DECIMAL(4, 1) NOT NULL,
    `unrecorded_days` INTEGER UNSIGNED NOT NULL,
    `worked_minutes` INTEGER UNSIGNED NOT NULL,

    INDEX `attendance_month_closure_rows_employee_id_company_id_idx`(`employee_id`, `company_id`),
    UNIQUE INDEX `attendance_month_closure_rows_closure_employee_key`(`closure_id`, `company_id`, `employee_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `attendance_month_closures` ADD CONSTRAINT `attendance_month_closures_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `attendance_month_closures` ADD CONSTRAINT `attendance_month_closures_closed_by_id_fkey` FOREIGN KEY (`closed_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `attendance_month_closure_rows` ADD CONSTRAINT `attendance_month_closure_rows_closure_id_company_id_fkey` FOREIGN KEY (`closure_id`, `company_id`) REFERENCES `attendance_month_closures`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `attendance_month_closure_rows` ADD CONSTRAINT `attendance_month_closure_rows_employee_id_company_id_fkey` FOREIGN KEY (`employee_id`, `company_id`) REFERENCES `employees`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('attendance.close', 'attendance', 'إقفال شهر الحضور وإعادة فتحه')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` = 'attendance.close'
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
