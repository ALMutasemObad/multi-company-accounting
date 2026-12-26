-- ADR-111: each employee's salary bank account, sealed by the payroll vault. No ledger effect.
CREATE TABLE `payroll_bank_accounts` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `public_id` CHAR(36) NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `employee_id` BIGINT UNSIGNED NOT NULL,
    `encrypted_details` JSON NOT NULL,
    `iban_last4` CHAR(4) NOT NULL,
    `bank_code` VARCHAR(10) NOT NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `updated_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `payroll_bank_accounts_public_id_key`(`public_id`),
    INDEX `payroll_bank_accounts_company_id_idx`(`company_id`),
    UNIQUE INDEX `payroll_bank_accounts_employee_id_company_id_key`(`employee_id`, `company_id`),
    UNIQUE INDEX `payroll_bank_accounts_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `payroll_bank_accounts` ADD CONSTRAINT `payroll_bank_accounts_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `payroll_bank_accounts` ADD CONSTRAINT `payroll_bank_accounts_employee_id_company_id_fkey` FOREIGN KEY (`employee_id`, `company_id`) REFERENCES `employees`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
