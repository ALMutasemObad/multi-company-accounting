-- ADR-042: stock count variances above a company value threshold need an
-- ADR-005 approval. Expansion only; the control is off until a threshold is set.
ALTER TABLE `approval_requests` MODIFY `subject_type` ENUM('FINANCIAL_CLOSE_RUN','PROFESSIONAL_TIMESHEET','EMPLOYEE_EXPENSE_CLAIM','PAYROLL_RUN','STOCK_COUNT_SESSION') NOT NULL;

ALTER TABLE `stock_count_sessions`
  ADD COLUMN `approval_variance_value_base` DECIMAL(19, 4) NULL,
  ADD COLUMN `approval_snapshot_hash_sha256` BINARY(32) NULL;

CREATE TABLE `inventory_count_settings` (
  `company_id` BIGINT UNSIGNED NOT NULL,
  `variance_approval_threshold_base` DECIMAL(19, 4) NULL,
  `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
  `updated_by_id` BIGINT UNSIGNED NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  INDEX `inventory_count_settings_updated_by_id_idx`(`updated_by_id`),
  PRIMARY KEY (`company_id`),
  CONSTRAINT `inventory_count_settings_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `inventory_count_settings_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
