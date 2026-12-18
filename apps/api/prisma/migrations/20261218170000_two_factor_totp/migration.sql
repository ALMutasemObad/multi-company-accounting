-- ADR-073: optional second factor (authenticator-app TOTP + recovery codes).
-- Expand-only: two new tables and two nullable/defaulted session columns.
-- Rollback: see rollback.sql in this folder.

ALTER TABLE `sessions`
  ADD COLUMN `mfa_pending_user_id` BIGINT UNSIGNED NULL,
  ADD COLUMN `mfa_failed_attempts` TINYINT UNSIGNED NOT NULL DEFAULT 0;

CREATE INDEX `sessions_mfa_pending_user_id_idx` ON `sessions`(`mfa_pending_user_id`);

ALTER TABLE `sessions`
  ADD CONSTRAINT `sessions_mfa_pending_user_id_fkey`
    FOREIGN KEY (`mfa_pending_user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE `user_totp_credentials` (
  `user_id` BIGINT UNSIGNED NOT NULL,
  `secret_ciphertext` VARBINARY(128) NOT NULL,
  `confirmed_at` DATETIME(3) NULL,
  `last_used_step` BIGINT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`user_id`),
  CONSTRAINT `user_totp_credentials_user_id_fkey`
    FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `user_mfa_recovery_codes` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT UNSIGNED NOT NULL,
  `code_hash` BINARY(32) NOT NULL,
  `used_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `user_mfa_recovery_codes_user_hash_key`(`user_id`, `code_hash`),
  CONSTRAINT `user_mfa_recovery_codes_user_id_fkey`
    FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
