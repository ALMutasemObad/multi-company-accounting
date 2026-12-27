-- ADR-140: automatic collection reminders by email with the customer's open invoices.

-- CreateTable
CREATE TABLE `collection_reminder_policies` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `first_reminder_days` SMALLINT UNSIGNED NOT NULL DEFAULT 7,
    `repeat_every_days` SMALLINT UNSIGNED NOT NULL DEFAULT 7,
    `min_past_due_amount` DECIMAL(19, 4) NULL,
    `pause_while_promised` BOOLEAN NOT NULL DEFAULT true,
    `send_hour` TINYINT UNSIGNED NOT NULL DEFAULT 9,
    `subject_template` VARCHAR(200) NOT NULL,
    `body_template` TEXT NOT NULL,
    `reply_to_email` VARCHAR(320) NULL,
    `last_run_on` DATE NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 1,
    `updated_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `collection_reminder_policies_company_id_key`(`company_id`),
    INDEX `collection_reminder_policies_enabled_last_run_on_idx`(`enabled`, `last_run_on`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `collection_reminder_opt_outs` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `customer_id` BIGINT UNSIGNED NOT NULL,
    `reason` VARCHAR(500) NOT NULL,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `collection_reminder_opt_outs_customer_id_company_id_key`(`customer_id`, `company_id`),
    INDEX `collection_reminder_opt_outs_company_id_created_at_idx`(`company_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `collection_reminders` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `public_id` CHAR(36) NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `customer_id` BIGINT UNSIGNED NOT NULL,
    `run_date` DATE NOT NULL,
    `trigger_source` ENUM('SCHEDULED', 'MANUAL') NOT NULL,
    `requested_by_id` BIGINT UNSIGNED NULL,
    `recipient_email` VARCHAR(320) NOT NULL,
    `past_due` DECIMAL(19, 4) NOT NULL,
    `total_outstanding` DECIMAL(19, 4) NOT NULL,
    `overdue_invoices` INTEGER UNSIGNED NOT NULL,
    `oldest_days_overdue` INTEGER UNSIGNED NOT NULL,
    `currency_code` VARCHAR(3) NOT NULL,
    `status` ENUM('QUEUED', 'SENT', 'SIMULATED', 'SKIPPED', 'FAILED') NOT NULL DEFAULT 'QUEUED',
    `provider_message_id` VARCHAR(160) NULL,
    `failure_code` VARCHAR(80) NULL,
    `processed_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `collection_reminders_public_id_key`(`public_id`),
    UNIQUE INDEX `collection_reminders_company_id_customer_id_run_date_key`(`company_id`, `customer_id`, `run_date`),
    UNIQUE INDEX `collection_reminders_id_company_id_key`(`id`, `company_id`),
    INDEX `collection_reminders_company_id_run_date_idx`(`company_id`, `run_date`),
    INDEX `collection_reminders_company_id_status_idx`(`company_id`, `status`),
    INDEX `collection_reminders_customer_id_company_id_run_date_idx`(`customer_id`, `company_id`, `run_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `collection_reminder_policies` ADD CONSTRAINT `collection_reminder_policies_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `collection_reminder_policies` ADD CONSTRAINT `collection_reminder_policies_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `collection_reminder_opt_outs` ADD CONSTRAINT `collection_reminder_opt_outs_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `collection_reminder_opt_outs` ADD CONSTRAINT `collection_reminder_opt_outs_customer_id_company_id_fkey` FOREIGN KEY (`customer_id`, `company_id`) REFERENCES `customers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `collection_reminder_opt_outs` ADD CONSTRAINT `collection_reminder_opt_outs_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `collection_reminders` ADD CONSTRAINT `collection_reminders_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `collection_reminders` ADD CONSTRAINT `collection_reminders_customer_id_company_id_fkey` FOREIGN KEY (`customer_id`, `company_id`) REFERENCES `customers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `collection_reminders` ADD CONSTRAINT `collection_reminders_requested_by_id_fkey` FOREIGN KEY (`requested_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- ADR-140: the policy limits match the API, so a direct write cannot schedule nonsense.
ALTER TABLE `collection_reminder_policies`
  ADD CONSTRAINT `collection_reminder_policies_limits_chk` CHECK (
    `first_reminder_days` BETWEEN 1 AND 365
    AND `repeat_every_days` BETWEEN 1 AND 90
    AND `send_hour` <= 23
    AND (`min_past_due_amount` IS NULL OR `min_past_due_amount` > 0)
    AND CHAR_LENGTH(`subject_template`) >= 3
    AND CHAR_LENGTH(`body_template`) BETWEEN 10 AND 4000
  );

ALTER TABLE `collection_reminder_opt_outs`
  ADD CONSTRAINT `collection_reminder_opt_outs_reason_chk` CHECK (CHAR_LENGTH(`reason`) >= 3);

-- requested_by_id is left out: its foreign key sets it to NULL, and MariaDB forbids such a column in a CHECK.
ALTER TABLE `collection_reminders`
  ADD CONSTRAINT `collection_reminders_amounts_chk` CHECK (`past_due` > 0 AND `total_outstanding` >= `past_due`),
  ADD CONSTRAINT `collection_reminders_result_chk` CHECK (
    (`status` = 'QUEUED' AND `processed_at` IS NULL)
    OR (`status` <> 'QUEUED' AND `processed_at` IS NOT NULL)
  );

INSERT INTO `permissions` (`code`, `module`, `description_ar`)
VALUES
  ('collections.reminders.manage', 'collections', 'إعداد تذكير التحصيل الآلي واستثناء العملاء وإرسال التذكير يدويًا')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` = 'collections.reminders.manage'
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
