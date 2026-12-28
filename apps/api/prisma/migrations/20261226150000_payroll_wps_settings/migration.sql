-- ADR-112: the establishment details of the Wages Protection System file, one row per company.
CREATE TABLE `payroll_wps_settings` (
    `company_id` BIGINT UNSIGNED NOT NULL,
    `debit_iban` VARCHAR(34) NOT NULL,
    `establishment_bank_id` VARCHAR(10) NOT NULL,
    `mol_establishment_id` VARCHAR(15) NOT NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `updated_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`company_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `payroll_wps_settings` ADD CONSTRAINT `payroll_wps_settings_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
