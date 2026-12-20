-- ADR-062: minimum and optional reorder quantity per item per warehouse.
-- Expand-only: one new table, no change to existing tables or data.
-- CreateTable
CREATE TABLE `inventory_reorder_levels` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `warehouse_id` BIGINT UNSIGNED NOT NULL,
    `inventory_item_id` BIGINT UNSIGNED NOT NULL,
    `minimum_quantity` DECIMAL(19, 6) NOT NULL,
    `reorder_quantity` DECIMAL(19, 6) NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `inventory_reorder_levels_company_id_inventory_item_id_warehou_idx`(`company_id`, `inventory_item_id`, `warehouse_id`),
    UNIQUE INDEX `inventory_reorder_levels_company_id_warehouse_id_inventory_i_key`(`company_id`, `warehouse_id`, `inventory_item_id`),
    UNIQUE INDEX `inventory_reorder_levels_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `inventory_reorder_levels` ADD CONSTRAINT `inventory_reorder_levels_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `inventory_reorder_levels` ADD CONSTRAINT `inventory_reorder_levels_warehouse_id_company_id_fkey` FOREIGN KEY (`warehouse_id`, `company_id`) REFERENCES `warehouses`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `inventory_reorder_levels` ADD CONSTRAINT `inventory_reorder_levels_inventory_item_id_company_id_fkey` FOREIGN KEY (`inventory_item_id`, `company_id`) REFERENCES `inventory_items`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `inventory_reorder_levels` ADD CONSTRAINT `inventory_reorder_levels_minimum_quantity_chk`
  CHECK (`minimum_quantity` >= 0);
ALTER TABLE `inventory_reorder_levels` ADD CONSTRAINT `inventory_reorder_levels_reorder_quantity_chk`
  CHECK (`reorder_quantity` IS NULL OR `reorder_quantity` >= 0);
