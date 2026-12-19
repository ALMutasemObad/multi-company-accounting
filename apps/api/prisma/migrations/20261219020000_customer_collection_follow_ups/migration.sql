-- CreateTable
CREATE TABLE `customer_collection_follow_ups` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `customer_id` BIGINT UNSIGNED NOT NULL,
    `sales_invoice_id` BIGINT UNSIGNED NULL,
    `contacted_on` DATE NOT NULL,
    `channel` ENUM('CALL', 'EMAIL', 'VISIT', 'MESSAGE', 'OTHER') NOT NULL,
    `outcome` ENUM('PROMISED_TO_PAY', 'DISPUTED', 'NO_ANSWER', 'PAYMENT_CLAIMED', 'OTHER') NOT NULL,
    `note` VARCHAR(1000) NOT NULL,
    `promised_payment_date` DATE NULL,
    `promised_amount` DECIMAL(19, 4) NULL,
    `next_follow_up_on` DATE NULL,
    `status` ENUM('ACTIVE', 'VOIDED') NOT NULL DEFAULT 'ACTIVE',
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `voided_by_id` BIGINT UNSIGNED NULL,
    `voided_at` DATETIME(3) NULL,
    `void_reason` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `customer_collection_follow_ups_company_id_customer_id_status_idx`(`company_id`, `customer_id`, `status`, `contacted_on`),
    INDEX `customer_collection_follow_ups_company_id_status_next_follow_idx`(`company_id`, `status`, `next_follow_up_on`),
    INDEX `customer_collection_follow_ups_sales_invoice_id_company_id_idx`(`sales_invoice_id`, `company_id`),
    UNIQUE INDEX `customer_collection_follow_ups_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `customer_collection_follow_ups` ADD CONSTRAINT `customer_collection_follow_ups_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_collection_follow_ups` ADD CONSTRAINT `customer_collection_follow_ups_customer_id_company_id_fkey` FOREIGN KEY (`customer_id`, `company_id`) REFERENCES `customers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_collection_follow_ups` ADD CONSTRAINT `customer_collection_follow_ups_sales_invoice_id_company_id_fkey` FOREIGN KEY (`sales_invoice_id`, `company_id`) REFERENCES `sales_invoices`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_collection_follow_ups` ADD CONSTRAINT `customer_collection_follow_ups_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_collection_follow_ups` ADD CONSTRAINT `customer_collection_follow_ups_voided_by_id_fkey` FOREIGN KEY (`voided_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- ADR-078: a promise to pay exists only with that outcome, and always has a date and a positive amount.
ALTER TABLE `customer_collection_follow_ups`
  ADD CONSTRAINT `collection_follow_ups_promise_chk` CHECK (
    (`outcome` = 'PROMISED_TO_PAY' AND `promised_payment_date` IS NOT NULL AND `promised_amount` IS NOT NULL AND `promised_amount` > 0)
    OR (`outcome` <> 'PROMISED_TO_PAY' AND `promised_payment_date` IS NULL AND `promised_amount` IS NULL)
  ),
  ADD CONSTRAINT `collection_follow_ups_dates_chk` CHECK (
    (`promised_payment_date` IS NULL OR `promised_payment_date` >= `contacted_on`)
    AND (`next_follow_up_on` IS NULL OR `next_follow_up_on` >= `contacted_on`)
  ),
  -- voided_by_id is left out: its foreign key sets it to NULL, and MariaDB forbids such a column in a CHECK.
  ADD CONSTRAINT `collection_follow_ups_void_chk` CHECK (
    (`status` = 'ACTIVE' AND `voided_at` IS NULL AND `void_reason` IS NULL)
    OR (`status` = 'VOIDED' AND `voided_at` IS NOT NULL AND `void_reason` IS NOT NULL)
  ),
  ADD CONSTRAINT `collection_follow_ups_note_chk` CHECK (CHAR_LENGTH(`note`) >= 3);

INSERT INTO `permissions` (`code`, `module`, `description_ar`)
VALUES
  ('collections.view', 'collections', 'عرض لوحة التحصيل وسجل متابعات العملاء'),
  ('collections.manage', 'collections', 'تسجيل متابعات التحصيل وإلغاؤها')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('collections.view', 'collections.manage')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
