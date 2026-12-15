-- ADR-033: purchase orders with no ledger effect, and the invoices drafted from them.

-- CreateTable
CREATE TABLE `purchase_orders` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `supplier_id` BIGINT UNSIGNED NOT NULL,
    `warehouse_id` BIGINT UNSIGNED NULL,
    `currency_id` BIGINT UNSIGNED NOT NULL,
    `order_date` DATE NOT NULL,
    `expected_date` DATE NULL,
    `status` ENUM('DRAFT', 'APPROVED', 'CLOSED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
    `supplier_name_snapshot` VARCHAR(200) NOT NULL,
    `total` DECIMAL(19, 4) NOT NULL,
    `notes` VARCHAR(1000) NULL,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `approved_by_id` BIGINT UNSIGNED NULL,
    `approved_at` DATETIME(3) NULL,
    `closed_at` DATETIME(3) NULL,
    `cancelled_at` DATETIME(3) NULL,
    `cancel_reason` VARCHAR(500) NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `purchase_orders_company_id_status_order_date_id_idx`(`company_id`, `status`, `order_date`, `id`),
    INDEX `purchase_orders_supplier_id_company_id_idx`(`supplier_id`, `company_id`),
    INDEX `purchase_orders_warehouse_id_company_id_idx`(`warehouse_id`, `company_id`),
    INDEX `purchase_orders_currency_id_idx`(`currency_id`),
    INDEX `purchase_orders_created_by_id_idx`(`created_by_id`),
    INDEX `purchase_orders_approved_by_id_idx`(`approved_by_id`),
    UNIQUE INDEX `purchase_orders_company_id_code_key`(`company_id`, `code`),
    UNIQUE INDEX `purchase_orders_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `purchase_order_lines` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `purchase_order_id` BIGINT UNSIGNED NOT NULL,
    `line_number` SMALLINT UNSIGNED NOT NULL,
    `inventory_item_id` BIGINT UNSIGNED NULL,
    `description` VARCHAR(500) NOT NULL,
    `quantity` DECIMAL(19, 6) NOT NULL,
    `unit_price` DECIMAL(19, 4) NOT NULL,
    `discount_amount` DECIMAL(19, 4) NOT NULL,
    `net_amount` DECIMAL(19, 4) NOT NULL,
    `debit_account_id` BIGINT UNSIGNED NOT NULL,
    `cost_center_id` BIGINT UNSIGNED NULL,
    `tax_rate_id` BIGINT UNSIGNED NULL,

    INDEX `purchase_order_lines_purchase_order_id_company_id_idx`(`purchase_order_id`, `company_id`),
    INDEX `purchase_order_lines_inventory_item_id_company_id_idx`(`inventory_item_id`, `company_id`),
    INDEX `purchase_order_lines_debit_account_id_company_id_idx`(`debit_account_id`, `company_id`),
    INDEX `purchase_order_lines_cost_center_id_company_id_idx`(`cost_center_id`, `company_id`),
    INDEX `purchase_order_lines_tax_rate_id_company_id_idx`(`tax_rate_id`, `company_id`),
    UNIQUE INDEX `purchase_order_lines_purchase_order_id_line_number_key`(`purchase_order_id`, `line_number`),
    UNIQUE INDEX `purchase_order_lines_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `purchase_order_invoices` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `purchase_order_id` BIGINT UNSIGNED NOT NULL,
    `purchase_invoice_id` BIGINT UNSIGNED NOT NULL,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `purchase_order_invoices_purchase_invoice_id_key`(`purchase_invoice_id`),
    INDEX `purchase_order_invoices_purchase_order_id_company_id_idx`(`purchase_order_id`, `company_id`),
    INDEX `purchase_order_invoices_created_by_id_idx`(`created_by_id`),
    UNIQUE INDEX `purchase_order_invoices_id_company_id_key`(`id`, `company_id`),
    UNIQUE INDEX `purchase_order_invoices_purchase_invoice_id_company_id_key`(`purchase_invoice_id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `purchase_order_invoice_lines` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `purchase_order_invoice_id` BIGINT UNSIGNED NOT NULL,
    `purchase_order_line_id` BIGINT UNSIGNED NOT NULL,
    `quantity` DECIMAL(19, 6) NOT NULL,

    INDEX `purchase_order_invoice_lines_purchase_order_invoice_id_compa_idx`(`purchase_order_invoice_id`, `company_id`),
    INDEX `purchase_order_invoice_lines_purchase_order_line_id_company__idx`(`purchase_order_line_id`, `company_id`),
    UNIQUE INDEX `purchase_order_invoice_lines_purchase_order_invoice_id_purch_key`(`purchase_order_invoice_id`, `purchase_order_line_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `purchase_orders` ADD CONSTRAINT `purchase_orders_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_orders` ADD CONSTRAINT `purchase_orders_supplier_id_company_id_fkey` FOREIGN KEY (`supplier_id`, `company_id`) REFERENCES `suppliers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_orders` ADD CONSTRAINT `purchase_orders_warehouse_id_company_id_fkey` FOREIGN KEY (`warehouse_id`, `company_id`) REFERENCES `warehouses`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_orders` ADD CONSTRAINT `purchase_orders_currency_id_fkey` FOREIGN KEY (`currency_id`) REFERENCES `currencies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_orders` ADD CONSTRAINT `purchase_orders_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_orders` ADD CONSTRAINT `purchase_orders_approved_by_id_fkey` FOREIGN KEY (`approved_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_order_lines` ADD CONSTRAINT `purchase_order_lines_purchase_order_id_company_id_fkey` FOREIGN KEY (`purchase_order_id`, `company_id`) REFERENCES `purchase_orders`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_order_lines` ADD CONSTRAINT `purchase_order_lines_inventory_item_id_company_id_fkey` FOREIGN KEY (`inventory_item_id`, `company_id`) REFERENCES `inventory_items`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_order_lines` ADD CONSTRAINT `purchase_order_lines_debit_account_id_company_id_fkey` FOREIGN KEY (`debit_account_id`, `company_id`) REFERENCES `accounts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_order_lines` ADD CONSTRAINT `purchase_order_lines_cost_center_id_company_id_fkey` FOREIGN KEY (`cost_center_id`, `company_id`) REFERENCES `cost_centers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_order_lines` ADD CONSTRAINT `purchase_order_lines_tax_rate_id_company_id_fkey` FOREIGN KEY (`tax_rate_id`, `company_id`) REFERENCES `tax_rates`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_order_invoices` ADD CONSTRAINT `purchase_order_invoices_purchase_order_id_company_id_fkey` FOREIGN KEY (`purchase_order_id`, `company_id`) REFERENCES `purchase_orders`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_order_invoices` ADD CONSTRAINT `purchase_order_invoices_purchase_invoice_id_company_id_fkey` FOREIGN KEY (`purchase_invoice_id`, `company_id`) REFERENCES `purchase_invoices`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_order_invoices` ADD CONSTRAINT `purchase_order_invoices_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_order_invoice_lines` ADD CONSTRAINT `purchase_order_invoice_lines_purchase_order_invoice_id_comp_fkey` FOREIGN KEY (`purchase_order_invoice_id`, `company_id`) REFERENCES `purchase_order_invoices`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `purchase_order_invoice_lines` ADD CONSTRAINT `purchase_order_invoice_lines_purchase_order_line_id_company_fkey` FOREIGN KEY (`purchase_order_line_id`, `company_id`) REFERENCES `purchase_order_lines`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `purchase_orders` ADD CONSTRAINT `purchase_orders_total_chk` CHECK (`total` >= 0);
ALTER TABLE `purchase_order_lines` ADD CONSTRAINT `purchase_order_lines_amounts_chk` CHECK (`quantity` > 0 AND `unit_price` >= 0 AND `discount_amount` >= 0 AND `net_amount` >= 0);
ALTER TABLE `purchase_order_invoice_lines` ADD CONSTRAINT `purchase_order_invoice_lines_quantity_chk` CHECK (`quantity` > 0);

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('purchase_orders.view', 'purchase_orders', 'عرض أوامر الشراء'),
  ('purchase_orders.manage', 'purchase_orders', 'إنشاء أوامر الشراء واعتمادها وإلغاؤها وإقفالها')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('purchase_orders.view', 'purchase_orders.manage')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
