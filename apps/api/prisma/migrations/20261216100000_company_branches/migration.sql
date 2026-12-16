-- ADR-035: branches inside one company. Every existing company gets a head
-- office branch, and every existing warehouse is assigned to it, so no report
-- changes for single-branch companies.

CREATE TABLE `branches` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT UNSIGNED NOT NULL,
  `code` VARCHAR(40) NOT NULL,
  `name_ar` VARCHAR(160) NOT NULL,
  `name_en` VARCHAR(160) NULL,
  `address` VARCHAR(300) NULL,
  `is_head_office` BOOLEAN NOT NULL DEFAULT false,
  `head_office_key` BOOLEAN NULL,
  `is_active` BOOLEAN NOT NULL DEFAULT true,
  `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  INDEX `branches_company_id_is_active_name_ar_idx`(`company_id`, `is_active`, `name_ar`),
  UNIQUE INDEX `branches_company_id_code_key`(`company_id`, `code`),
  UNIQUE INDEX `branches_id_company_id_key`(`id`, `company_id`),
  UNIQUE INDEX `branches_company_id_head_office_key_key`(`company_id`, `head_office_key`),
  PRIMARY KEY (`id`),
  CONSTRAINT `branches_head_office_key_check` CHECK (
    (`is_head_office` = true AND `head_office_key` = true AND `is_active` = true)
    OR (`is_head_office` = false AND `head_office_key` IS NULL)
  ),
  CONSTRAINT `branches_company_id_fkey`
    FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`)
    ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `branches`
  (`company_id`, `code`, `name_ar`, `name_en`, `is_head_office`, `head_office_key`, `is_active`, `version`, `created_at`, `updated_at`)
SELECT `id`, 'BR-000001', 'الفرع الرئيسي', 'Head office', true, true, true, 0, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM `companies`;

INSERT INTO `master_data_code_sequences`
  (`company_id`, `entity_type`, `prefix`, `next_number`, `padding`, `created_at`, `updated_at`)
SELECT `id`, 'BRANCH', 'BR-', 2, 6, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM `companies`;

ALTER TABLE `warehouses` ADD COLUMN `branch_id` BIGINT UNSIGNED NULL AFTER `company_id`;

UPDATE `warehouses` w
JOIN `branches` b ON b.`company_id` = w.`company_id` AND b.`is_head_office` = true
SET w.`branch_id` = b.`id`;

-- Expand only: the column stays NULL-able so the previous application, which
-- does not know branches, can still create warehouses during and after the
-- deploy. The current application always sets it; a later migration fills any
-- remaining NULL with the head office and makes it NOT NULL (ADR-035).

CREATE INDEX `warehouses_branch_id_company_id_idx` ON `warehouses`(`branch_id`, `company_id`);

ALTER TABLE `warehouses` ADD CONSTRAINT `warehouses_branch_id_company_id_fkey`
  FOREIGN KEY (`branch_id`, `company_id`) REFERENCES `branches`(`id`, `company_id`)
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `cash_bank_accounts` ADD COLUMN `branch_id` BIGINT UNSIGNED NULL;

CREATE INDEX `cash_bank_accounts_branch_id_company_id_idx` ON `cash_bank_accounts`(`branch_id`, `company_id`);

ALTER TABLE `cash_bank_accounts` ADD CONSTRAINT `cash_bank_accounts_branch_id_company_id_fkey`
  FOREIGN KEY (`branch_id`, `company_id`) REFERENCES `branches`(`id`, `company_id`)
  ON DELETE RESTRICT ON UPDATE RESTRICT;
