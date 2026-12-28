-- ADR-123: automatic reorder. A per-company opt-in (off by default; no row means off)
-- and the source of a purchase request, so a request the system made is visible as such.
-- No ledger, stock or order effect.
ALTER TABLE `purchase_requests` ADD COLUMN `source` ENUM('MANUAL', 'REORDER_REPORT', 'AUTO_REORDER') NOT NULL DEFAULT 'MANUAL';

CREATE INDEX `purchase_requests_company_id_source_status_warehouse_id_idx` ON `purchase_requests`(`company_id`, `source`, `status`, `warehouse_id`);

CREATE TABLE `inventory_auto_reorder_settings` (
    `company_id` BIGINT UNSIGNED NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `updated_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `inventory_auto_reorder_settings_updated_by_id_idx`(`updated_by_id`),
    PRIMARY KEY (`company_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `inventory_auto_reorder_settings` ADD CONSTRAINT `inventory_auto_reorder_settings_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `inventory_auto_reorder_settings` ADD CONSTRAINT `inventory_auto_reorder_settings_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
