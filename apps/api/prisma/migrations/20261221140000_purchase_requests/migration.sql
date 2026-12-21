-- ADR-092: purchase requests approved through the shared approval engine before a purchase order.
ALTER TABLE `approval_requests` MODIFY `subject_type` ENUM('FINANCIAL_CLOSE_RUN','PROFESSIONAL_TIMESHEET','EMPLOYEE_EXPENSE_CLAIM','PAYROLL_RUN','STOCK_COUNT_SESSION','FIXED_ASSET_DISPOSAL', 'PURCHASE_REQUEST') NOT NULL;

-- CreateTable
CREATE TABLE `purchase_requests` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `public_id` CHAR(36) NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `status` ENUM('DRAFT', 'AWAITING_APPROVAL', 'APPROVED', 'ORDERED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
    `request_date` DATE NOT NULL,
    `needed_by` DATE NULL,
    `warehouse_id` BIGINT UNSIGNED NULL,
    `suggested_supplier_id` BIGINT UNSIGNED NULL,
    `purpose` VARCHAR(1000) NOT NULL,
    `estimated_total` DECIMAL(19, 4) NOT NULL,
    `active_snapshot_hash_sha256` BINARY(32) NULL,
    `requested_by_id` BIGINT UNSIGNED NOT NULL,
    `submitted_at` DATETIME(3) NULL,
    `approved_by_id` BIGINT UNSIGNED NULL,
    `approved_at` DATETIME(3) NULL,
    `last_rejection_reason` VARCHAR(1000) NULL,
    `purchase_order_id` BIGINT UNSIGNED NULL,
    `ordered_at` DATETIME(3) NULL,
    `cancelled_at` DATETIME(3) NULL,
    `cancel_reason` VARCHAR(500) NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `purchase_requests_company_id_status_request_date_id_idx`(`company_id`, `status`, `request_date`, `id`),
    INDEX `purchase_requests_warehouse_id_company_id_idx`(`warehouse_id`, `company_id`),
    INDEX `purchase_requests_suggested_supplier_id_company_id_idx`(`suggested_supplier_id`, `company_id`),
    INDEX `purchase_requests_requested_by_id_idx`(`requested_by_id`),
    INDEX `purchase_requests_approved_by_id_idx`(`approved_by_id`),
    UNIQUE INDEX `purchase_requests_public_id_key`(`public_id`),
    UNIQUE INDEX `purchase_requests_company_id_code_key`(`company_id`, `code`),
    UNIQUE INDEX `purchase_requests_id_company_id_key`(`id`, `company_id`),
    UNIQUE INDEX `purchase_requests_purchase_order_id_company_id_key`(`purchase_order_id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `purchase_request_lines` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `purchase_request_id` BIGINT UNSIGNED NOT NULL,
    `line_number` SMALLINT UNSIGNED NOT NULL,
    `inventory_item_id` BIGINT UNSIGNED NULL,
    `description` VARCHAR(500) NOT NULL,
    `quantity` DECIMAL(19, 6) NOT NULL,
    `estimated_unit_price` DECIMAL(19, 4) NOT NULL,
    `estimated_amount` DECIMAL(19, 4) NOT NULL,
    `cost_center_id` BIGINT UNSIGNED NULL,

    INDEX `purchase_request_lines_purchase_request_id_company_id_idx`(`purchase_request_id`, `company_id`),
    INDEX `purchase_request_lines_inventory_item_id_company_id_idx`(`inventory_item_id`, `company_id`),
    INDEX `purchase_request_lines_cost_center_id_company_id_idx`(`cost_center_id`, `company_id`),
    UNIQUE INDEX `purchase_request_lines_purchase_request_id_line_number_key`(`purchase_request_id`, `line_number`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `purchase_requests` ADD CONSTRAINT `purchase_requests_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_requests` ADD CONSTRAINT `purchase_requests_warehouse_id_company_id_fkey` FOREIGN KEY (`warehouse_id`, `company_id`) REFERENCES `warehouses`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_requests` ADD CONSTRAINT `purchase_requests_suggested_supplier_id_company_id_fkey` FOREIGN KEY (`suggested_supplier_id`, `company_id`) REFERENCES `suppliers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_requests` ADD CONSTRAINT `purchase_requests_requested_by_id_fkey` FOREIGN KEY (`requested_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_requests` ADD CONSTRAINT `purchase_requests_approved_by_id_fkey` FOREIGN KEY (`approved_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_requests` ADD CONSTRAINT `purchase_requests_purchase_order_id_company_id_fkey` FOREIGN KEY (`purchase_order_id`, `company_id`) REFERENCES `purchase_orders`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_request_lines` ADD CONSTRAINT `purchase_request_lines_purchase_request_id_company_id_fkey` FOREIGN KEY (`purchase_request_id`, `company_id`) REFERENCES `purchase_requests`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_request_lines` ADD CONSTRAINT `purchase_request_lines_inventory_item_id_company_id_fkey` FOREIGN KEY (`inventory_item_id`, `company_id`) REFERENCES `inventory_items`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_request_lines` ADD CONSTRAINT `purchase_request_lines_cost_center_id_company_id_fkey` FOREIGN KEY (`cost_center_id`, `company_id`) REFERENCES `cost_centers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `purchase_request_lines` ADD CONSTRAINT `purchase_request_lines_quantity_chk` CHECK (`quantity` > 0);
ALTER TABLE `purchase_request_lines` ADD CONSTRAINT `purchase_request_lines_price_chk` CHECK (`estimated_unit_price` >= 0 AND `estimated_amount` >= 0);
ALTER TABLE `purchase_requests` ADD CONSTRAINT `purchase_requests_cancel_chk` CHECK ((`status` = 'CANCELLED') = (`cancelled_at` IS NOT NULL));
ALTER TABLE `purchase_requests` ADD CONSTRAINT `purchase_requests_order_chk` CHECK ((`status` = 'ORDERED') = (`purchase_order_id` IS NOT NULL));

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('purchase_requests.view', 'purchase_requests', 'عرض طلبات الشراء'),
  ('purchase_requests.manage', 'purchase_requests', 'إنشاء طلبات الشراء وتعديلها وإرسالها للاعتماد وإلغاؤها')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('purchase_requests.view', 'purchase_requests.manage')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
