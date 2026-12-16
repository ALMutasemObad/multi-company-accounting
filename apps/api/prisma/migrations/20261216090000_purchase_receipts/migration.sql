
-- CreateTable
CREATE TABLE `purchase_receipts` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `purchase_order_id` BIGINT UNSIGNED NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `receipt_date` DATE NOT NULL,
    `supplier_delivery_note` VARCHAR(100) NULL,
    `notes` VARCHAR(1000) NULL,
    `status` ENUM('RECEIVED', 'CANCELLED') NOT NULL DEFAULT 'RECEIVED',
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `cancelled_by_id` BIGINT UNSIGNED NULL,
    `cancelled_at` DATETIME(3) NULL,
    `cancel_reason` VARCHAR(500) NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 1,

    INDEX `purchase_receipts_purchase_order_id_company_id_idx`(`purchase_order_id`, `company_id`),
    INDEX `purchase_receipts_created_by_id_idx`(`created_by_id`),
    INDEX `purchase_receipts_cancelled_by_id_idx`(`cancelled_by_id`),
    UNIQUE INDEX `purchase_receipts_company_id_code_key`(`company_id`, `code`),
    UNIQUE INDEX `purchase_receipts_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `purchase_receipt_lines` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `purchase_receipt_id` BIGINT UNSIGNED NOT NULL,
    `purchase_order_line_id` BIGINT UNSIGNED NOT NULL,
    `quantity` DECIMAL(19, 6) NOT NULL,

    INDEX `purchase_receipt_lines_purchase_receipt_id_company_id_idx`(`purchase_receipt_id`, `company_id`),
    INDEX `purchase_receipt_lines_purchase_order_line_id_company_id_idx`(`purchase_order_line_id`, `company_id`),
    UNIQUE INDEX `purchase_receipt_lines_purchase_receipt_id_purchase_order_li_key`(`purchase_receipt_id`, `purchase_order_line_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;


-- AddForeignKey
ALTER TABLE `purchase_receipts` ADD CONSTRAINT `purchase_receipts_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
-- AddForeignKey
ALTER TABLE `purchase_receipts` ADD CONSTRAINT `purchase_receipts_purchase_order_id_company_id_fkey` FOREIGN KEY (`purchase_order_id`, `company_id`) REFERENCES `purchase_orders`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
-- AddForeignKey
ALTER TABLE `purchase_receipts` ADD CONSTRAINT `purchase_receipts_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
-- AddForeignKey
ALTER TABLE `purchase_receipts` ADD CONSTRAINT `purchase_receipts_cancelled_by_id_fkey` FOREIGN KEY (`cancelled_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
-- AddForeignKey
ALTER TABLE `purchase_receipt_lines` ADD CONSTRAINT `purchase_receipt_lines_purchase_receipt_id_company_id_fkey` FOREIGN KEY (`purchase_receipt_id`, `company_id`) REFERENCES `purchase_receipts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
-- AddForeignKey
ALTER TABLE `purchase_receipt_lines` ADD CONSTRAINT `purchase_receipt_lines_purchase_order_line_id_company_id_fkey` FOREIGN KEY (`purchase_order_line_id`, `company_id`) REFERENCES `purchase_order_lines`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `purchase_receipt_lines` ADD CONSTRAINT `purchase_receipt_lines_quantity_chk` CHECK (`quantity` > 0);
ALTER TABLE `purchase_receipts` ADD CONSTRAINT `purchase_receipts_cancel_chk` CHECK ((`status` = 'CANCELLED') = (`cancelled_at` IS NOT NULL));

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('purchase_orders.receive', 'purchase_orders', 'تسجيل استلام البضاعة لأوامر الشراء وإلغاؤه')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` = 'purchase_orders.receive'
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
