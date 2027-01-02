-- ADR-181: a company may refuse to confirm a sales order that is short of stock.
-- Opt-in: no row means off, so no existing company changes and nothing is backfilled.
CREATE TABLE `sales_order_settings` (
    `company_id` BIGINT UNSIGNED NOT NULL,
    `block_confirm_on_shortage` BOOLEAN NOT NULL DEFAULT false,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `updated_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `sales_order_settings_updated_by_id_idx`(`updated_by_id`),
    PRIMARY KEY (`company_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `sales_order_settings` ADD CONSTRAINT `sales_order_settings_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `sales_order_settings` ADD CONSTRAINT `sales_order_settings_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Confirming despite a shortage is its own right; sales_orders.manage does not include it.
INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('sales_orders.override_shortage', 'sales_orders', 'تأكيد أمر بيع رغم نقص المخزون بسبب مسجل')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` = 'sales_orders.override_shortage'
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
