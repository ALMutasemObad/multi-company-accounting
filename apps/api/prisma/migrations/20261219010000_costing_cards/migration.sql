-- ADR-061: costing calculator. Saved cost cards and the costing permissions.
-- Expand-only: a new table and new permission rows. Nothing here posts to the
-- ledger or touches stock, COGS or selling prices.
CREATE TABLE `costing_cards` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `name` VARCHAR(200) NOT NULL,
    `object_kind` ENUM('PRODUCT', 'SERVICE') NOT NULL,
    `currency_code` CHAR(3) NOT NULL,
    `calculation_version` VARCHAR(20) NOT NULL,
    `input_snapshot` JSON NOT NULL,
    `input_hash` VARCHAR(80) NOT NULL,
    `full_cost_per_output` DECIMAL(19, 4) NOT NULL,
    `price_ex_tax_per_output` DECIMAL(19, 4) NULL,
    `notes` VARCHAR(1000) NULL,
    `status` ENUM('ACTIVE', 'ARCHIVED') NOT NULL DEFAULT 'ACTIVE',
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `updated_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `costing_cards_company_id_status_updated_at_idx`(`company_id`, `status`, `updated_at`),
    INDEX `costing_cards_created_by_id_idx`(`created_by_id`),
    INDEX `costing_cards_updated_by_id_idx`(`updated_by_id`),
    UNIQUE INDEX `costing_cards_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `costing_cards` ADD CONSTRAINT `costing_cards_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `costing_cards` ADD CONSTRAINT `costing_cards_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `costing_cards` ADD CONSTRAINT `costing_cards_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

INSERT INTO `permissions` (`code`, `module`, `description_ar`)
VALUES
  ('costing.calculate', 'costing', 'حساب تكلفة منتج أو خدمة وسعرها دون حفظ'),
  ('costing.view', 'costing', 'عرض بطاقات التكلفة المحفوظة'),
  ('costing.manage', 'costing', 'حفظ بطاقات التكلفة وتعديلها وأرشفتها')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('costing.calculate', 'costing.view', 'costing.manage')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
