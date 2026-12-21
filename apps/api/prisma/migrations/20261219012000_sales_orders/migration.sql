-- ADR-075: quotations that become sales orders, with no ledger effect, and the sales invoices drafted from them.


-- CreateTable
CREATE TABLE `sales_orders` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `quotation_code` VARCHAR(40) NOT NULL,
    `order_code` VARCHAR(40) NULL,
    `customer_id` BIGINT UNSIGNED NOT NULL,
    `warehouse_id` BIGINT UNSIGNED NULL,
    `currency_id` BIGINT UNSIGNED NOT NULL,
    `quotation_date` DATE NOT NULL,
    `valid_until` DATE NULL,
    `status` ENUM('DRAFT', 'SENT', 'CONFIRMED', 'CLOSED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
    `customer_name_snapshot` VARCHAR(200) NOT NULL,
    `total` DECIMAL(19, 4) NOT NULL,
    `notes` VARCHAR(1000) NULL,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `confirmed_by_id` BIGINT UNSIGNED NULL,
    `sent_at` DATETIME(3) NULL,
    `confirmed_at` DATETIME(3) NULL,
    `closed_at` DATETIME(3) NULL,
    `cancelled_at` DATETIME(3) NULL,
    `cancel_reason` VARCHAR(500) NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `sales_orders_company_id_status_quotation_date_id_idx`(`company_id`, `status`, `quotation_date`, `id`),
    INDEX `sales_orders_customer_id_company_id_idx`(`customer_id`, `company_id`),
    INDEX `sales_orders_warehouse_id_company_id_idx`(`warehouse_id`, `company_id`),
    INDEX `sales_orders_currency_id_idx`(`currency_id`),
    INDEX `sales_orders_created_by_id_idx`(`created_by_id`),
    INDEX `sales_orders_confirmed_by_id_idx`(`confirmed_by_id`),
    UNIQUE INDEX `sales_orders_company_id_quotation_code_key`(`company_id`, `quotation_code`),
    UNIQUE INDEX `sales_orders_company_id_order_code_key`(`company_id`, `order_code`),
    UNIQUE INDEX `sales_orders_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sales_order_lines` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `sales_order_id` BIGINT UNSIGNED NOT NULL,
    `line_number` SMALLINT UNSIGNED NOT NULL,
    `inventory_item_id` BIGINT UNSIGNED NULL,
    `description` VARCHAR(500) NOT NULL,
    `quantity` DECIMAL(19, 6) NOT NULL,
    `unit_price` DECIMAL(19, 4) NOT NULL,
    `discount_amount` DECIMAL(19, 4) NOT NULL,
    `net_amount` DECIMAL(19, 4) NOT NULL,
    `revenue_account_id` BIGINT UNSIGNED NOT NULL,
    `cost_center_id` BIGINT UNSIGNED NULL,
    `tax_rate_id` BIGINT UNSIGNED NULL,

    INDEX `sales_order_lines_sales_order_id_company_id_idx`(`sales_order_id`, `company_id`),
    INDEX `sales_order_lines_inventory_item_id_company_id_idx`(`inventory_item_id`, `company_id`),
    INDEX `sales_order_lines_revenue_account_id_company_id_idx`(`revenue_account_id`, `company_id`),
    INDEX `sales_order_lines_cost_center_id_company_id_idx`(`cost_center_id`, `company_id`),
    INDEX `sales_order_lines_tax_rate_id_company_id_idx`(`tax_rate_id`, `company_id`),
    UNIQUE INDEX `sales_order_lines_sales_order_id_line_number_key`(`sales_order_id`, `line_number`),
    UNIQUE INDEX `sales_order_lines_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sales_order_invoices` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `sales_order_id` BIGINT UNSIGNED NOT NULL,
    `sales_invoice_id` BIGINT UNSIGNED NOT NULL,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `sales_order_invoices_sales_invoice_id_key`(`sales_invoice_id`),
    INDEX `sales_order_invoices_sales_order_id_company_id_idx`(`sales_order_id`, `company_id`),
    INDEX `sales_order_invoices_created_by_id_idx`(`created_by_id`),
    UNIQUE INDEX `sales_order_invoices_id_company_id_key`(`id`, `company_id`),
    UNIQUE INDEX `sales_order_invoices_sales_invoice_id_company_id_key`(`sales_invoice_id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sales_order_invoice_lines` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `sales_order_invoice_id` BIGINT UNSIGNED NOT NULL,
    `sales_order_line_id` BIGINT UNSIGNED NOT NULL,
    `quantity` DECIMAL(19, 6) NOT NULL,

    INDEX `sales_order_invoice_lines_sales_order_invoice_id_company_id_idx`(`sales_order_invoice_id`, `company_id`),
    INDEX `sales_order_invoice_lines_sales_order_line_id_company_id_idx`(`sales_order_line_id`, `company_id`),
    UNIQUE INDEX `sales_order_invoice_lines_sales_order_invoice_id_sales_order_key`(`sales_order_invoice_id`, `sales_order_line_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `sales_orders` ADD CONSTRAINT `sales_orders_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sales_orders` ADD CONSTRAINT `sales_orders_customer_id_company_id_fkey` FOREIGN KEY (`customer_id`, `company_id`) REFERENCES `customers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sales_orders` ADD CONSTRAINT `sales_orders_warehouse_id_company_id_fkey` FOREIGN KEY (`warehouse_id`, `company_id`) REFERENCES `warehouses`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sales_orders` ADD CONSTRAINT `sales_orders_currency_id_fkey` FOREIGN KEY (`currency_id`) REFERENCES `currencies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sales_orders` ADD CONSTRAINT `sales_orders_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sales_orders` ADD CONSTRAINT `sales_orders_confirmed_by_id_fkey` FOREIGN KEY (`confirmed_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sales_order_lines` ADD CONSTRAINT `sales_order_lines_sales_order_id_company_id_fkey` FOREIGN KEY (`sales_order_id`, `company_id`) REFERENCES `sales_orders`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sales_order_lines` ADD CONSTRAINT `sales_order_lines_inventory_item_id_company_id_fkey` FOREIGN KEY (`inventory_item_id`, `company_id`) REFERENCES `inventory_items`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sales_order_lines` ADD CONSTRAINT `sales_order_lines_revenue_account_id_company_id_fkey` FOREIGN KEY (`revenue_account_id`, `company_id`) REFERENCES `accounts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sales_order_lines` ADD CONSTRAINT `sales_order_lines_cost_center_id_company_id_fkey` FOREIGN KEY (`cost_center_id`, `company_id`) REFERENCES `cost_centers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sales_order_lines` ADD CONSTRAINT `sales_order_lines_tax_rate_id_company_id_fkey` FOREIGN KEY (`tax_rate_id`, `company_id`) REFERENCES `tax_rates`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sales_order_invoices` ADD CONSTRAINT `sales_order_invoices_sales_order_id_company_id_fkey` FOREIGN KEY (`sales_order_id`, `company_id`) REFERENCES `sales_orders`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sales_order_invoices` ADD CONSTRAINT `sales_order_invoices_sales_invoice_id_company_id_fkey` FOREIGN KEY (`sales_invoice_id`, `company_id`) REFERENCES `sales_invoices`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sales_order_invoices` ADD CONSTRAINT `sales_order_invoices_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sales_order_invoice_lines` ADD CONSTRAINT `sales_order_invoice_lines_sales_order_invoice_id_company_id_fkey` FOREIGN KEY (`sales_order_invoice_id`, `company_id`) REFERENCES `sales_order_invoices`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sales_order_invoice_lines` ADD CONSTRAINT `sales_order_invoice_lines_sales_order_line_id_company_id_fkey` FOREIGN KEY (`sales_order_line_id`, `company_id`) REFERENCES `sales_order_lines`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE `sales_orders` ADD CONSTRAINT `sales_orders_total_chk` CHECK (`total` >= 0);
ALTER TABLE `sales_orders` ADD CONSTRAINT `sales_orders_valid_until_chk` CHECK (`valid_until` IS NULL OR `valid_until` >= `quotation_date`);
ALTER TABLE `sales_order_lines` ADD CONSTRAINT `sales_order_lines_amounts_chk` CHECK (`quantity` > 0 AND `unit_price` >= 0 AND `discount_amount` >= 0 AND `net_amount` >= 0);
ALTER TABLE `sales_order_invoice_lines` ADD CONSTRAINT `sales_order_invoice_lines_quantity_chk` CHECK (`quantity` > 0);

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('sales_orders.view', 'sales_orders', 'عرض عروض الأسعار وأوامر البيع'),
  ('sales_orders.manage', 'sales_orders', 'إنشاء عروض الأسعار وإرسالها وتأكيدها أوامر بيع وإلغاؤها وإقفالها')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('sales_orders.view', 'sales_orders.manage')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
