-- ADR-051: one attendance record per employee and work date. No payroll or ledger effect.
CREATE TABLE `attendance_records` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `employee_id` BIGINT UNSIGNED NOT NULL,
    `work_date` DATE NOT NULL,
    `status` ENUM('PRESENT', 'LATE', 'ABSENT') NOT NULL,
    `check_in` CHAR(5) NULL,
    `check_out` CHAR(5) NULL,
    `note` VARCHAR(300) NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `updated_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `attendance_records_company_id_work_date_idx`(`company_id`, `work_date`),
    UNIQUE INDEX `attendance_records_employee_id_company_id_work_date_key`(`employee_id`, `company_id`, `work_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `attendance_records` ADD CONSTRAINT `attendance_records_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `attendance_records` ADD CONSTRAINT `attendance_records_employee_id_company_id_fkey` FOREIGN KEY (`employee_id`, `company_id`) REFERENCES `employees`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `attendance_records` ADD CONSTRAINT `attendance_records_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `attendance_records` ADD CONSTRAINT `attendance_records_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('attendance.view', 'attendance', 'عرض كشف الحضور اليومي وملخص الشهر'),
  ('attendance.manage', 'attendance', 'تسجيل حضور الموظفين وتعديله')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('attendance.view', 'attendance.manage')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
