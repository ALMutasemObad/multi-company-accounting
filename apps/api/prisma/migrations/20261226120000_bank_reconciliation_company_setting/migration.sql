-- ADR-122: bank reconciliation turned on per company as a company setting.
-- Additive only: a missing row means OFF, so every existing company stays OFF.
CREATE TABLE `bank_reconciliation_company_settings` (
  `company_id` BIGINT UNSIGNED NOT NULL,
  `stage` ENUM('OFF', 'SHADOW', 'REVIEW', 'CLOSE') NOT NULL DEFAULT 'OFF',
  `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
  `updated_by_id` BIGINT UNSIGNED NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  INDEX `bank_reconciliation_company_settings_updated_by_id_idx`(`updated_by_id`),
  PRIMARY KEY (`company_id`),
  CONSTRAINT `bank_reconciliation_company_settings_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `bank_reconciliation_company_settings_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
