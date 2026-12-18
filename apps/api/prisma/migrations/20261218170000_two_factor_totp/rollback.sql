-- Rollback for 20261218170000_two_factor_totp.
-- Deploy the previous application version first. Run only if no user has
-- enrolled: enrolled users would otherwise lose their second factor.
ALTER TABLE `sessions`
  DROP FOREIGN KEY `sessions_mfa_pending_user_id_fkey`;
ALTER TABLE `sessions`
  DROP INDEX `sessions_mfa_pending_user_id_idx`,
  DROP COLUMN `mfa_pending_user_id`,
  DROP COLUMN `mfa_failed_attempts`;
DROP TABLE `user_mfa_recovery_codes`;
DROP TABLE `user_totp_credentials`;
