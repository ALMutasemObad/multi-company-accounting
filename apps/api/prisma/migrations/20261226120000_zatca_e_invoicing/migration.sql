-- ADR-150: ZATCA e-invoicing. Owned by the E-Invoicing context; no change to existing tables.
-- Off for every company until it is switched on in settings.
CREATE TABLE `e_invoicing_settings` (
    `company_id` BIGINT UNSIGNED NOT NULL,
    `is_enabled` BOOLEAN NOT NULL DEFAULT false,
    `invoice_type_mode` ENUM('SIMPLIFIED_ONLY', 'BY_BUYER') NOT NULL DEFAULT 'SIMPLIFIED_ONLY',
    `seller_name` VARCHAR(200) NOT NULL,
    `vat_number` CHAR(15) NOT NULL,
    `other_id_scheme` VARCHAR(3) NOT NULL,
    `other_id_value` VARCHAR(50) NOT NULL,
    `street` VARCHAR(200) NOT NULL,
    `building_number` CHAR(4) NOT NULL,
    `additional_number` VARCHAR(10) NULL,
    `district` VARCHAR(120) NOT NULL,
    `city` VARCHAR(120) NOT NULL,
    `postal_code` CHAR(5) NOT NULL,
    `environment` ENUM('NONE', 'DEVELOPER_PORTAL', 'SIMULATION') NOT NULL DEFAULT 'NONE',
    `enabled_at` DATETIME(3) NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`company_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `e_invoice_buyer_profiles` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `customer_id` BIGINT UNSIGNED NOT NULL,
    `vat_number` CHAR(15) NULL,
    `other_id_scheme` VARCHAR(3) NULL,
    `other_id_value` VARCHAR(50) NULL,
    `street` VARCHAR(200) NOT NULL,
    `building_number` CHAR(4) NULL,
    `additional_number` VARCHAR(10) NULL,
    `district` VARCHAR(120) NULL,
    `city` VARCHAR(120) NOT NULL,
    `postal_code` VARCHAR(10) NULL,
    `country_code` CHAR(2) NOT NULL DEFAULT 'SA',
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `e_invoice_buyer_profiles_company_id_idx`(`company_id`),
    UNIQUE INDEX `e_invoice_buyer_profiles_customer_id_company_id_key`(`customer_id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `e_invoice_tax_categories` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `tax_rate_id` BIGINT UNSIGNED NOT NULL,
    `category` ENUM('Z', 'E', 'O') NOT NULL,
    `exemption_reason_code` VARCHAR(20) NOT NULL,
    `exemption_reason` VARCHAR(300) NOT NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `e_invoice_tax_categories_company_id_idx`(`company_id`),
    UNIQUE INDEX `e_invoice_tax_categories_tax_rate_id_company_id_key`(`tax_rate_id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `e_invoice_chains` (
    `company_id` BIGINT UNSIGNED NOT NULL,
    `last_counter` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `last_hash` VARCHAR(88) NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`company_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `e_invoice_documents` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `sales_invoice_id` BIGINT UNSIGNED NOT NULL,
    `accounting_document_id` BIGINT UNSIGNED NOT NULL,
    `document_number` VARCHAR(60) NOT NULL,
    `counter` INTEGER UNSIGNED NOT NULL,
    `uuid` CHAR(36) NOT NULL,
    `invoice_kind` ENUM('STANDARD', 'SIMPLIFIED') NOT NULL,
    `type_code` CHAR(3) NOT NULL,
    `issue_timestamp` VARCHAR(19) NOT NULL,
    `previous_hash` VARCHAR(88) NOT NULL,
    `invoice_hash` VARCHAR(44) NOT NULL,
    `qr` TEXT NOT NULL,
    `xml` MEDIUMTEXT NOT NULL,
    `currency_code` CHAR(3) NOT NULL,
    `payable_amount` DECIMAL(19, 2) NOT NULL,
    `tax_amount` DECIMAL(19, 2) NOT NULL,
    `submission_status` ENUM('NOT_SUBMITTED', 'REPORTED', 'CLEARED', 'REJECTED') NOT NULL DEFAULT 'NOT_SUBMITTED',
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `e_invoice_documents_uuid_key`(`uuid`),
    INDEX `e_invoice_documents_company_id_created_at_idx`(`company_id`, `created_at`),
    UNIQUE INDEX `e_invoice_documents_company_id_counter_key`(`company_id`, `counter`),
    UNIQUE INDEX `e_invoice_documents_sales_invoice_id_company_id_key`(`sales_invoice_id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `e_invoicing_settings` ADD CONSTRAINT `e_invoicing_settings_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `e_invoice_buyer_profiles` ADD CONSTRAINT `e_invoice_buyer_profiles_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `e_invoice_buyer_profiles` ADD CONSTRAINT `e_invoice_buyer_profiles_customer_id_company_id_fkey` FOREIGN KEY (`customer_id`, `company_id`) REFERENCES `customers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `e_invoice_tax_categories` ADD CONSTRAINT `e_invoice_tax_categories_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `e_invoice_tax_categories` ADD CONSTRAINT `e_invoice_tax_categories_tax_rate_id_company_id_fkey` FOREIGN KEY (`tax_rate_id`, `company_id`) REFERENCES `tax_rates`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `e_invoice_chains` ADD CONSTRAINT `e_invoice_chains_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `e_invoice_documents` ADD CONSTRAINT `e_invoice_documents_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `e_invoice_documents` ADD CONSTRAINT `e_invoice_documents_sales_invoice_id_company_id_fkey` FOREIGN KEY (`sales_invoice_id`, `company_id`) REFERENCES `sales_invoices`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `e_invoice_documents`
    ADD CONSTRAINT `e_invoice_documents_counter_positive_chk` CHECK (`counter` > 0),
    ADD CONSTRAINT `e_invoice_documents_type_code_chk` CHECK (`type_code` IN ('388', '381', '383'));
ALTER TABLE `e_invoice_buyer_profiles`
    ADD CONSTRAINT `e_invoice_buyer_profiles_identity_chk` CHECK (`vat_number` IS NOT NULL OR (`other_id_scheme` IS NOT NULL AND `other_id_value` IS NOT NULL));

INSERT INTO `permissions` (`code`, `module`, `description_ar`)
VALUES
  ('e_invoicing.view', 'e_invoicing', 'عرض إعدادات الفوترة الإلكترونية وسجل الفواتير الإلكترونية'),
  ('e_invoicing.manage', 'e_invoicing', 'إدارة إعدادات الفوترة الإلكترونية وملفات المشترين وفئات الضريبة')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('e_invoicing.view', 'e_invoicing.manage')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
