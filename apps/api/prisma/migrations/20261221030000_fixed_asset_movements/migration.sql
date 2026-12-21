-- ADR-064: fixed-asset movement history (branch, location, custodian).
-- Expand-only: one new table, no change to existing tables or data.
-- CreateTable
CREATE TABLE `fixed_asset_movements` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `fixed_asset_id` BIGINT UNSIGNED NOT NULL,
    `effective_date` DATE NOT NULL,
    `from_branch_id` BIGINT UNSIGNED NOT NULL,
    `to_branch_id` BIGINT UNSIGNED NOT NULL,
    `from_location` VARCHAR(200) NULL,
    `to_location` VARCHAR(200) NULL,
    `from_custodian_name` VARCHAR(160) NULL,
    `to_custodian_name` VARCHAR(160) NULL,
    `reason` VARCHAR(500) NOT NULL,
    `asset_version` INTEGER UNSIGNED NOT NULL,
    `actor_user_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `fixed_asset_movements_company_asset_date_idx`(`company_id`, `fixed_asset_id`, `effective_date`, `id`),
    INDEX `fixed_asset_movements_from_branch_idx`(`from_branch_id`, `company_id`),
    INDEX `fixed_asset_movements_to_branch_idx`(`to_branch_id`, `company_id`),
    INDEX `fixed_asset_movements_actor_idx`(`actor_user_id`),
    UNIQUE INDEX `fixed_asset_movements_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `fixed_asset_movements` ADD CONSTRAINT `fixed_asset_movements_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_movements` ADD CONSTRAINT `fixed_asset_movements_fixed_asset_id_company_id_fkey` FOREIGN KEY (`fixed_asset_id`, `company_id`) REFERENCES `fixed_assets`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_movements` ADD CONSTRAINT `fixed_asset_movements_from_branch_id_company_id_fkey` FOREIGN KEY (`from_branch_id`, `company_id`) REFERENCES `branches`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_movements` ADD CONSTRAINT `fixed_asset_movements_to_branch_id_company_id_fkey` FOREIGN KEY (`to_branch_id`, `company_id`) REFERENCES `branches`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_movements` ADD CONSTRAINT `fixed_asset_movements_actor_user_id_fkey` FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
