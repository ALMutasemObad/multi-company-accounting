-- ADR-065: fixed-asset maintenance log. The cost is information only.
-- Expand-only: one new table and one new enum type in the schema, no change
-- to existing tables or data.
-- CreateTable
CREATE TABLE `fixed_asset_maintenance_records` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `fixed_asset_id` BIGINT UNSIGNED NOT NULL,
    `active_fixed_asset_id` BIGINT UNSIGNED NULL,
    `sent_date` DATE NOT NULL,
    `expected_return_date` DATE NULL,
    `returned_date` DATE NULL,
    `vendor_name` VARCHAR(160) NOT NULL,
    `description` VARCHAR(500) NOT NULL,
    `cost` DECIMAL(19, 4) NULL,
    `status` ENUM('OPEN', 'RETURNED', 'CANCELLED') NOT NULL DEFAULT 'OPEN',
    `previous_status` ENUM('IN_USE', 'IN_STORAGE', 'UNDER_MAINTENANCE', 'VOIDED', 'DISPOSED') NOT NULL,
    `cancel_reason` VARCHAR(500) NULL,
    `asset_version` INTEGER UNSIGNED NOT NULL,
    `opened_by_id` BIGINT UNSIGNED NOT NULL,
    `closed_by_id` BIGINT UNSIGNED NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `fixed_asset_maintenance_company_asset_date_idx`(`company_id`, `fixed_asset_id`, `sent_date`, `id`),
    INDEX `fixed_asset_maintenance_opened_by_idx`(`opened_by_id`),
    INDEX `fixed_asset_maintenance_closed_by_idx`(`closed_by_id`),
    UNIQUE INDEX `fixed_asset_maintenance_id_company_id_key`(`id`, `company_id`),
    UNIQUE INDEX `fixed_asset_maintenance_active_asset_key`(`company_id`, `active_fixed_asset_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `fixed_asset_maintenance_records` ADD CONSTRAINT `fixed_asset_maintenance_records_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_maintenance_records` ADD CONSTRAINT `fixed_asset_maintenance_records_fixed_asset_id_company_id_fkey` FOREIGN KEY (`fixed_asset_id`, `company_id`) REFERENCES `fixed_assets`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_maintenance_records` ADD CONSTRAINT `fixed_asset_maintenance_records_opened_by_id_fkey` FOREIGN KEY (`opened_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_maintenance_records` ADD CONSTRAINT `fixed_asset_maintenance_records_closed_by_id_fkey` FOREIGN KEY (`closed_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `fixed_asset_maintenance_records` ADD CONSTRAINT `fixed_asset_maintenance_records_cost_chk`
  CHECK (`cost` IS NULL OR `cost` >= 0);
