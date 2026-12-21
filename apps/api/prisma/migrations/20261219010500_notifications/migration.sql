-- ADR-072: in-app notifications for approval events.
-- Expand-only. Rollback: DROP TABLE `notifications` (nothing else references it).
CREATE TABLE `notifications` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT UNSIGNED NOT NULL,
  `recipient_user_id` BIGINT UNSIGNED NOT NULL,
  `kind` ENUM('APPROVAL_REQUESTED', 'APPROVAL_APPROVED', 'APPROVAL_REJECTED') NOT NULL,
  `event_key` VARCHAR(120) NOT NULL,
  `approval_request_id` BIGINT UNSIGNED NULL,
  `subject_type` VARCHAR(40) NOT NULL,
  `read_at` DATETIME(3) NULL,
  `emailed_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `notifications_recipient_user_id_event_key_key` (`recipient_user_id`, `event_key`),
  KEY `notifications_inbox_idx` (`company_id`, `recipient_user_id`, `read_at`, `created_at`),
  KEY `notifications_approval_request_idx` (`approval_request_id`, `company_id`),
  CONSTRAINT `notifications_event_key_chk` CHECK (CHAR_LENGTH(TRIM(`event_key`)) > 0),
  CONSTRAINT `notifications_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `notifications_recipient_user_id_fkey` FOREIGN KEY (`recipient_user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `notifications_approval_request_company_fkey` FOREIGN KEY (`approval_request_id`, `company_id`) REFERENCES `approval_requests` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
