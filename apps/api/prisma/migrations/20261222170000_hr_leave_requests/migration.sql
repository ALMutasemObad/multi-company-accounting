-- ADR-050: leave requests, their approval subject and the marker for a hand-set ON_LEAVE.
ALTER TABLE `approval_requests` MODIFY `subject_type` ENUM('FINANCIAL_CLOSE_RUN','PROFESSIONAL_TIMESHEET','EMPLOYEE_EXPENSE_CLAIM','PAYROLL_RUN','STOCK_COUNT_SESSION','FIXED_ASSET_DISPOSAL','PURCHASE_REQUEST','LEAVE_REQUEST') NOT NULL;

ALTER TABLE `employees` ADD COLUMN `manual_leave_status` BOOLEAN NOT NULL DEFAULT false;
-- Every employee on leave today was put there by hand; the status sync must not bring them back.
UPDATE `employees` SET `manual_leave_status` = true WHERE `status` = 'ON_LEAVE';

CREATE TABLE `hr_leave_requests` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `public_id` CHAR(36) NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `employee_id` BIGINT UNSIGNED NOT NULL,
    `leave_type_id` BIGINT UNSIGNED NOT NULL,
    `status` ENUM('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
    `start_date` DATE NOT NULL,
    `end_date` DATE NOT NULL,
    `start_half` BOOLEAN NOT NULL DEFAULT false,
    `end_half` BOOLEAN NOT NULL DEFAULT false,
    `days` DECIMAL(7, 2) NOT NULL,
    `count_mode` ENUM('WORKING_DAYS', 'CALENDAR_DAYS') NOT NULL,
    `weekend_days` VARCHAR(20) NOT NULL,
    `reason` VARCHAR(500) NULL,
    `active_snapshot_hash_sha256` BINARY(32) NULL,
    `submitted_at` DATETIME(3) NULL,
    `submitted_by_id` BIGINT UNSIGNED NULL,
    `decided_at` DATETIME(3) NULL,
    `decided_by_id` BIGINT UNSIGNED NULL,
    `decision_reason` VARCHAR(500) NULL,
    `cancelled_at` DATETIME(3) NULL,
    `cancel_reason` VARCHAR(500) NULL,
    `actual_end_date` DATE NULL,
    `actual_end_half` BOOLEAN NOT NULL DEFAULT false,
    `actual_days` DECIMAL(7, 2) NULL,
    `return_reason` VARCHAR(500) NULL,
    `returned_at` DATETIME(3) NULL,
    `returned_by_id` BIGINT UNSIGNED NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `updated_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `hr_leave_requests_public_id_key`(`public_id`),
    INDEX `hr_leave_requests_company_id_status_start_date_idx`(`company_id`, `status`, `start_date`),
    INDEX `hr_leave_requests_employee_id_company_id_status_start_date_idx`(`employee_id`, `company_id`, `status`, `start_date`),
    INDEX `hr_leave_requests_leave_type_id_company_id_idx`(`leave_type_id`, `company_id`),
    UNIQUE INDEX `hr_leave_requests_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `hr_leave_requests` ADD CONSTRAINT `hr_leave_requests_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `hr_leave_requests` ADD CONSTRAINT `hr_leave_requests_employee_id_company_id_fkey` FOREIGN KEY (`employee_id`, `company_id`) REFERENCES `employees`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `hr_leave_requests` ADD CONSTRAINT `hr_leave_requests_leave_type_id_company_id_fkey` FOREIGN KEY (`leave_type_id`, `company_id`) REFERENCES `hr_leave_types`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `hr_leave_requests` ADD CONSTRAINT `hr_leave_requests_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `hr_leave_requests` ADD CONSTRAINT `hr_leave_requests_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `hr_leave_requests` ADD CONSTRAINT `hr_leave_requests_submitted_by_id_fkey` FOREIGN KEY (`submitted_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `hr_leave_requests` ADD CONSTRAINT `hr_leave_requests_decided_by_id_fkey` FOREIGN KEY (`decided_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `hr_leave_requests` ADD CONSTRAINT `hr_leave_requests_returned_by_id_fkey` FOREIGN KEY (`returned_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `hr_leave_requests` ADD CONSTRAINT `hr_leave_requests_dates_chk` CHECK (`end_date` >= `start_date` AND `days` > 0);
ALTER TABLE `hr_leave_requests` ADD CONSTRAINT `hr_leave_requests_pending_chk` CHECK (`status` <> 'PENDING_APPROVAL' OR (`submitted_at` IS NOT NULL AND `active_snapshot_hash_sha256` IS NOT NULL));
ALTER TABLE `hr_leave_requests` ADD CONSTRAINT `hr_leave_requests_decided_chk` CHECK (`status` NOT IN ('APPROVED', 'REJECTED') OR (`decided_at` IS NOT NULL AND `decided_by_id` IS NOT NULL));
ALTER TABLE `hr_leave_requests` ADD CONSTRAINT `hr_leave_requests_cancel_chk` CHECK ((`status` = 'CANCELLED') = (`cancelled_at` IS NOT NULL));
ALTER TABLE `hr_leave_requests` ADD CONSTRAINT `hr_leave_requests_actual_chk` CHECK (`actual_end_date` IS NULL OR (`status` = 'APPROVED' AND `actual_end_date` BETWEEN `start_date` AND `end_date` AND `actual_days` > 0 AND `actual_days` <= `days` AND `returned_at` IS NOT NULL AND `returned_by_id` IS NOT NULL));

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('hr.leave.request', 'human_resources', 'تقديم طلب إجازة للموظف المرتبط بالحساب ومتابعته')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` = 'hr.leave.request'
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
