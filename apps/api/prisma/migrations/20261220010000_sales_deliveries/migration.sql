
-- ADR-080: delivery notes against confirmed sales orders. Operational record only.
-- CreateTable
CREATE TABLE `sales_deliveries` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `sales_order_id` BIGINT UNSIGNED NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `delivery_date` DATE NOT NULL,
    `received_by` VARCHAR(200) NULL,
    `notes` VARCHAR(1000) NULL,
    `status` ENUM('DELIVERED', 'CANCELLED') NOT NULL DEFAULT 'DELIVERED',
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `cancelled_by_id` BIGINT UNSIGNED NULL,
    `cancelled_at` DATETIME(3) NULL,
    `cancel_reason` VARCHAR(500) NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 1,

    INDEX `sales_deliveries_sales_order_id_company_id_idx`(`sales_order_id`, `company_id`),
    INDEX `sales_deliveries_created_by_id_idx`(`created_by_id`),
    INDEX `sales_deliveries_cancelled_by_id_idx`(`cancelled_by_id`),
    UNIQUE INDEX `sales_deliveries_company_id_code_key`(`company_id`, `code`),
    UNIQUE INDEX `sales_deliveries_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sales_delivery_lines` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `sales_delivery_id` BIGINT UNSIGNED NOT NULL,
    `sales_order_line_id` BIGINT UNSIGNED NOT NULL,
    `quantity` DECIMAL(19, 6) NOT NULL,

    INDEX `sales_delivery_lines_sales_delivery_id_company_id_idx`(`sales_delivery_id`, `company_id`),
    INDEX `sales_delivery_lines_sales_order_line_id_company_id_idx`(`sales_order_line_id`, `company_id`),
    UNIQUE INDEX `sales_delivery_lines_sales_delivery_id_sales_order_line_id_key`(`sales_delivery_id`, `sales_order_line_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `sales_deliveries` ADD CONSTRAINT `sales_deliveries_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
-- AddForeignKey
ALTER TABLE `sales_deliveries` ADD CONSTRAINT `sales_deliveries_sales_order_id_company_id_fkey` FOREIGN KEY (`sales_order_id`, `company_id`) REFERENCES `sales_orders`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
-- AddForeignKey
ALTER TABLE `sales_deliveries` ADD CONSTRAINT `sales_deliveries_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
-- AddForeignKey
ALTER TABLE `sales_deliveries` ADD CONSTRAINT `sales_deliveries_cancelled_by_id_fkey` FOREIGN KEY (`cancelled_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
-- AddForeignKey
ALTER TABLE `sales_delivery_lines` ADD CONSTRAINT `sales_delivery_lines_sales_delivery_id_company_id_fkey` FOREIGN KEY (`sales_delivery_id`, `company_id`) REFERENCES `sales_deliveries`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
-- AddForeignKey
ALTER TABLE `sales_delivery_lines` ADD CONSTRAINT `sales_delivery_lines_sales_order_line_id_company_id_fkey` FOREIGN KEY (`sales_order_line_id`, `company_id`) REFERENCES `sales_order_lines`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `sales_delivery_lines` ADD CONSTRAINT `sales_delivery_lines_quantity_chk` CHECK (`quantity` > 0);
ALTER TABLE `sales_deliveries` ADD CONSTRAINT `sales_deliveries_cancel_chk` CHECK ((`status` = 'CANCELLED') = (`cancelled_at` IS NOT NULL));

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('sales_orders.deliver', 'sales_orders', 'تسجيل إذن تسليم البضاعة لأوامر البيع وإلغاؤه')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` = 'sales_orders.deliver'
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
