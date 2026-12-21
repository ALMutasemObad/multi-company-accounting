-- ADR-063: an item's default bin location and shelf per warehouse.
-- Expand-only: one new table, no change to existing tables or data.
-- CreateTable
CREATE TABLE `inventory_bin_locations` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `warehouse_id` BIGINT UNSIGNED NOT NULL,
    `inventory_item_id` BIGINT UNSIGNED NOT NULL,
    `location` VARCHAR(300) NULL,
    `shelf` VARCHAR(120) NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `inventory_bin_locations_company_item_warehouse_idx`(`company_id`, `inventory_item_id`, `warehouse_id`),
    UNIQUE INDEX `inventory_bin_locations_company_warehouse_item_key`(`company_id`, `warehouse_id`, `inventory_item_id`),
    UNIQUE INDEX `inventory_bin_locations_id_company_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `inventory_bin_locations` ADD CONSTRAINT `inventory_bin_locations_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `inventory_bin_locations` ADD CONSTRAINT `inventory_bin_locations_warehouse_id_company_id_fkey` FOREIGN KEY (`warehouse_id`, `company_id`) REFERENCES `warehouses`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `inventory_bin_locations` ADD CONSTRAINT `inventory_bin_locations_inventory_item_id_company_id_fkey` FOREIGN KEY (`inventory_item_id`, `company_id`) REFERENCES `inventory_items`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `inventory_bin_locations` ADD CONSTRAINT `inventory_bin_locations_location_or_shelf_chk`
  CHECK (`location` IS NOT NULL OR `shelf` IS NOT NULL);
