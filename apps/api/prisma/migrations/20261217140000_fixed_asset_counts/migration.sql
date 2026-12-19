-- ADR-038: field counts of fixed-asset cards. A count snapshots the cards of one
-- branch, records what was found, and on completion may move found cards to
-- where they were seen. Nothing here writes the ledger.

-- CreateTable
CREATE TABLE `fixed_asset_counts` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `branch_id` BIGINT UNSIGNED NOT NULL,
    `category_id` BIGINT UNSIGNED NULL,
    `code` VARCHAR(40) NOT NULL,
    `location_filter` VARCHAR(200) NULL,
    `notes` VARCHAR(500) NULL,
    `status` ENUM('OPEN', 'COMPLETED', 'CANCELLED') NOT NULL DEFAULT 'OPEN',
    `apply_moves` BOOLEAN NOT NULL DEFAULT false,
    `cancel_reason` VARCHAR(500) NULL,
    `opened_by_id` BIGINT UNSIGNED NOT NULL,
    `completed_by_id` BIGINT UNSIGNED NULL,
    `completed_at` DATETIME(3) NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `fixed_asset_counts_company_id_status_created_at_idx`(`company_id`, `status`, `created_at`),
    INDEX `fixed_asset_counts_branch_id_company_id_idx`(`branch_id`, `company_id`),
    INDEX `fixed_asset_counts_category_id_company_id_idx`(`category_id`, `company_id`),
    INDEX `fixed_asset_counts_opened_by_id_idx`(`opened_by_id`),
    INDEX `fixed_asset_counts_completed_by_id_idx`(`completed_by_id`),
    UNIQUE INDEX `fixed_asset_counts_company_id_code_key`(`company_id`, `code`),
    UNIQUE INDEX `fixed_asset_counts_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `fixed_asset_count_lines` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `count_id` BIGINT UNSIGNED NOT NULL,
    `asset_id` BIGINT UNSIGNED NULL,
    `in_scope` BOOLEAN NOT NULL DEFAULT true,
    `expected_branch_id` BIGINT UNSIGNED NULL,
    `expected_location` VARCHAR(200) NULL,
    `expected_custodian` VARCHAR(160) NULL,
    `result` ENUM('PENDING', 'FOUND', 'FOUND_ELSEWHERE', 'MISSING', 'UNREGISTERED') NOT NULL DEFAULT 'PENDING',
    `observed_location` VARCHAR(200) NULL,
    `observed_custodian` VARCHAR(160) NULL,
    `unregistered_description` VARCHAR(300) NULL,
    `unregistered_serial` VARCHAR(120) NULL,
    `note` VARCHAR(500) NULL,
    `scanned_by_id` BIGINT UNSIGNED NULL,
    `scanned_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `fixed_asset_count_lines_company_id_count_id_result_idx`(`company_id`, `count_id`, `result`),
    INDEX `fixed_asset_count_lines_count_id_company_id_idx`(`count_id`, `company_id`),
    INDEX `fixed_asset_count_lines_asset_id_company_id_idx`(`asset_id`, `company_id`),
    INDEX `fixed_asset_count_lines_scanned_by_id_idx`(`scanned_by_id`),
    UNIQUE INDEX `fixed_asset_count_lines_count_id_asset_id_key`(`count_id`, `asset_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `fixed_asset_counts` ADD CONSTRAINT `fixed_asset_counts_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_counts` ADD CONSTRAINT `fixed_asset_counts_branch_id_company_id_fkey` FOREIGN KEY (`branch_id`, `company_id`) REFERENCES `branches`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_counts` ADD CONSTRAINT `fixed_asset_counts_category_id_company_id_fkey` FOREIGN KEY (`category_id`, `company_id`) REFERENCES `fixed_asset_categories`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_counts` ADD CONSTRAINT `fixed_asset_counts_opened_by_id_fkey` FOREIGN KEY (`opened_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_counts` ADD CONSTRAINT `fixed_asset_counts_completed_by_id_fkey` FOREIGN KEY (`completed_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_count_lines` ADD CONSTRAINT `fixed_asset_count_lines_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_count_lines` ADD CONSTRAINT `fixed_asset_count_lines_count_id_company_id_fkey` FOREIGN KEY (`count_id`, `company_id`) REFERENCES `fixed_asset_counts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_count_lines` ADD CONSTRAINT `fixed_asset_count_lines_asset_id_company_id_fkey` FOREIGN KEY (`asset_id`, `company_id`) REFERENCES `fixed_assets`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_count_lines` ADD CONSTRAINT `fixed_asset_count_lines_scanned_by_id_fkey` FOREIGN KEY (`scanned_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE `fixed_asset_counts` ADD CONSTRAINT `fixed_asset_counts_cancel_reason_chk` CHECK (
  (`status` = 'CANCELLED' AND `cancel_reason` IS NOT NULL)
  OR (`status` <> 'CANCELLED' AND `cancel_reason` IS NULL)
);
ALTER TABLE `fixed_asset_counts` ADD CONSTRAINT `fixed_asset_counts_completion_chk` CHECK (
  (`status` = 'OPEN' AND `completed_at` IS NULL AND `completed_by_id` IS NULL)
  OR (`status` <> 'OPEN' AND `completed_at` IS NOT NULL AND `completed_by_id` IS NOT NULL)
);
ALTER TABLE `fixed_asset_count_lines` ADD CONSTRAINT `fixed_asset_count_lines_unregistered_chk` CHECK (
  (`result` = 'UNREGISTERED' AND `asset_id` IS NULL AND `unregistered_description` IS NOT NULL)
  OR (`result` <> 'UNREGISTERED' AND `asset_id` IS NOT NULL)
);

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('fixed_asset_counts.enter', 'fixed_assets', 'تسجيل نتائج جرد الأصول الثابتة بمسح الكود أو الرقم التسلسلي'),
  ('fixed_asset_counts.manage', 'fixed_assets', 'فتح جرد الأصول الثابتة وإقفاله وإلغاؤه')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('fixed_asset_counts.enter', 'fixed_asset_counts.manage')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
