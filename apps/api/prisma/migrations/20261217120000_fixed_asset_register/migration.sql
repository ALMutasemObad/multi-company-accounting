-- ADR-037: the light fixed-asset register. Categories map to ledger accounts
-- and asset cards record what the company owns, in which branch, where and with
-- whom. Nothing here writes the ledger.

-- CreateTable
CREATE TABLE `fixed_asset_categories` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `name_ar` VARCHAR(160) NOT NULL,
    `name_en` VARCHAR(160) NULL,
    `asset_account_id` BIGINT UNSIGNED NOT NULL,
    `accumulated_depreciation_account_id` BIGINT UNSIGNED NULL,
    `depreciation_expense_account_id` BIGINT UNSIGNED NULL,
    `useful_life_months` SMALLINT UNSIGNED NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `fixed_asset_categories_company_id_is_active_name_ar_idx`(`company_id`, `is_active`, `name_ar`),
    INDEX `fixed_asset_categories_asset_account_id_company_id_idx`(`asset_account_id`, `company_id`),
    INDEX `fixed_asset_categories_accumulated_depreciation_account_id_c_idx`(`accumulated_depreciation_account_id`, `company_id`),
    INDEX `fixed_asset_categories_depreciation_expense_account_id_compa_idx`(`depreciation_expense_account_id`, `company_id`),
    UNIQUE INDEX `fixed_asset_categories_company_id_code_key`(`company_id`, `code`),
    UNIQUE INDEX `fixed_asset_categories_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `fixed_assets` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `branch_id` BIGINT UNSIGNED NOT NULL,
    `category_id` BIGINT UNSIGNED NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `name_ar` VARCHAR(200) NOT NULL,
    `name_en` VARCHAR(200) NULL,
    `description` VARCHAR(500) NULL,
    `serial_number` VARCHAR(120) NULL,
    `acquisition_date` DATE NOT NULL,
    `acquisition_cost` DECIMAL(19, 4) NOT NULL,
    `location` VARCHAR(200) NULL,
    `custodian_name` VARCHAR(160) NULL,
    `status` ENUM('IN_USE', 'IN_STORAGE', 'UNDER_MAINTENANCE', 'VOIDED') NOT NULL DEFAULT 'IN_USE',
    `void_reason` VARCHAR(500) NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `fixed_assets_company_id_branch_id_status_idx`(`company_id`, `branch_id`, `status`),
    INDEX `fixed_assets_branch_id_company_id_idx`(`branch_id`, `company_id`),
    INDEX `fixed_assets_category_id_company_id_idx`(`category_id`, `company_id`),
    INDEX `fixed_assets_company_id_name_ar_idx`(`company_id`, `name_ar`),
    UNIQUE INDEX `fixed_assets_company_id_code_key`(`company_id`, `code`),
    UNIQUE INDEX `fixed_assets_id_company_id_key`(`id`, `company_id`),
    UNIQUE INDEX `fixed_assets_company_id_serial_number_key`(`company_id`, `serial_number`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `fixed_asset_categories` ADD CONSTRAINT `fixed_asset_categories_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_categories` ADD CONSTRAINT `fixed_asset_categories_asset_account_id_company_id_fkey` FOREIGN KEY (`asset_account_id`, `company_id`) REFERENCES `accounts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_categories` ADD CONSTRAINT `fixed_asset_categories_accumulated_depreciation_account_id__fkey` FOREIGN KEY (`accumulated_depreciation_account_id`, `company_id`) REFERENCES `accounts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_asset_categories` ADD CONSTRAINT `fixed_asset_categories_depreciation_expense_account_id_comp_fkey` FOREIGN KEY (`depreciation_expense_account_id`, `company_id`) REFERENCES `accounts`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_assets` ADD CONSTRAINT `fixed_assets_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_assets` ADD CONSTRAINT `fixed_assets_branch_id_company_id_fkey` FOREIGN KEY (`branch_id`, `company_id`) REFERENCES `branches`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `fixed_assets` ADD CONSTRAINT `fixed_assets_category_id_company_id_fkey` FOREIGN KEY (`category_id`, `company_id`) REFERENCES `fixed_asset_categories`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE `fixed_assets` ADD CONSTRAINT `fixed_assets_acquisition_cost_chk` CHECK (`acquisition_cost` >= 0);
ALTER TABLE `fixed_assets` ADD CONSTRAINT `fixed_assets_void_reason_chk` CHECK (
  (`status` = 'VOIDED' AND `void_reason` IS NOT NULL)
  OR (`status` <> 'VOIDED' AND `void_reason` IS NULL)
);
ALTER TABLE `fixed_asset_categories` ADD CONSTRAINT `fixed_asset_categories_useful_life_chk` CHECK (`useful_life_months` IS NULL OR `useful_life_months` > 0);

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('fixed_assets.view', 'fixed_assets', 'عرض سجل الأصول الثابتة وفئاتها'),
  ('fixed_assets.manage', 'fixed_assets', 'إدارة الأصول الثابتة وفئاتها وإلغاء البطاقات المدخلة بالخطأ')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('fixed_assets.view', 'fixed_assets.manage')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
