-- ADR-071: post-dated cheque register and cheque holding accounts.
-- Expand-only. Rollback: drop `cheques`, then drop `cash_bank_accounts`.`holds_cheques`
-- (no other table reads either; see ADR-071).
ALTER TABLE `cash_bank_accounts` ADD COLUMN `holds_cheques` BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE `cheques` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT UNSIGNED NOT NULL,
  `direction` ENUM('INCOMING', 'OUTGOING') NOT NULL,
  `status` ENUM('PENDING', 'DEPOSITED', 'CLEARED', 'RETURNED') NOT NULL DEFAULT 'PENDING',
  `cheque_number` VARCHAR(60) NOT NULL,
  `bank_name` VARCHAR(160) NULL,
  `due_date` DATE NOT NULL,
  `currency_id` BIGINT UNSIGNED NOT NULL,
  `exchange_rate` DECIMAL(19, 8) NOT NULL,
  `amount` DECIMAL(19, 4) NOT NULL,
  `receipt_id` BIGINT UNSIGNED NULL,
  `payment_id` BIGINT UNSIGNED NULL,
  `holding_cash_bank_account_id` BIGINT UNSIGNED NOT NULL,
  `bank_cash_bank_account_id` BIGINT UNSIGNED NULL,
  `clearance_transfer_id` BIGINT UNSIGNED NULL,
  `deposited_at` DATE NULL,
  `cleared_at` DATE NULL,
  `returned_at` DATETIME(3) NULL,
  `return_reason` VARCHAR(500) NULL,
  `notes` VARCHAR(1000) NULL,
  `version` INT UNSIGNED NOT NULL DEFAULT 0,
  `created_by` BIGINT UNSIGNED NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `cheques_receipt_id_key` (`receipt_id`),
  UNIQUE KEY `cheques_payment_id_key` (`payment_id`),
  UNIQUE KEY `cheques_clearance_transfer_id_key` (`clearance_transfer_id`),
  UNIQUE KEY `cheques_id_company_id_key` (`id`, `company_id`),
  UNIQUE KEY `cheques_receipt_id_company_id_key` (`receipt_id`, `company_id`),
  UNIQUE KEY `cheques_payment_id_company_id_key` (`payment_id`, `company_id`),
  UNIQUE KEY `cheques_clearance_transfer_id_company_id_key` (`clearance_transfer_id`, `company_id`),
  KEY `cheques_company_id_status_due_date_idx` (`company_id`, `status`, `due_date`),
  KEY `cheques_company_id_direction_due_date_idx` (`company_id`, `direction`, `due_date`),
  KEY `cheques_holding_cash_bank_account_id_company_id_idx` (`holding_cash_bank_account_id`, `company_id`),
  KEY `cheques_bank_cash_bank_account_id_company_id_idx` (`bank_cash_bank_account_id`, `company_id`),
  KEY `cheques_currency_id_idx` (`currency_id`),
  CONSTRAINT `cheques_amount_chk` CHECK (`amount` > 0 AND `exchange_rate` > 0),
  CONSTRAINT `cheques_source_chk` CHECK (
    (`direction` = 'INCOMING' AND `receipt_id` IS NOT NULL AND `payment_id` IS NULL)
    OR (`direction` = 'OUTGOING' AND `payment_id` IS NOT NULL AND `receipt_id` IS NULL)
  ),
  CONSTRAINT `cheques_cleared_chk` CHECK (
    (`status` = 'CLEARED') = (`clearance_transfer_id` IS NOT NULL AND `cleared_at` IS NOT NULL AND `bank_cash_bank_account_id` IS NOT NULL)
  ),
  CONSTRAINT `cheques_deposit_chk` CHECK (`status` <> 'DEPOSITED' OR (`direction` = 'INCOMING' AND `bank_cash_bank_account_id` IS NOT NULL AND `deposited_at` IS NOT NULL)),
  CONSTRAINT `cheques_returned_chk` CHECK ((`status` = 'RETURNED') = (`returned_at` IS NOT NULL AND `return_reason` IS NOT NULL)),
  CONSTRAINT `cheques_distinct_accounts_chk` CHECK (`bank_cash_bank_account_id` IS NULL OR `bank_cash_bank_account_id` <> `holding_cash_bank_account_id`),
  CONSTRAINT `cheques_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `cheques_currency_id_fkey` FOREIGN KEY (`currency_id`) REFERENCES `currencies` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `cheques_receipt_company_fkey` FOREIGN KEY (`receipt_id`, `company_id`) REFERENCES `receipts` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `cheques_payment_company_fkey` FOREIGN KEY (`payment_id`, `company_id`) REFERENCES `payments` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `cheques_holding_account_company_fkey` FOREIGN KEY (`holding_cash_bank_account_id`, `company_id`) REFERENCES `cash_bank_accounts` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `cheques_bank_account_company_fkey` FOREIGN KEY (`bank_cash_bank_account_id`, `company_id`) REFERENCES `cash_bank_accounts` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `cheques_clearance_transfer_company_fkey` FOREIGN KEY (`clearance_transfer_id`, `company_id`) REFERENCES `cash_transfers` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `permissions` (`code`, `module`, `description_ar`)
VALUES
  ('cheques.view', 'cheques', 'عرض سجل الشيكات الآجلة'),
  ('cheques.manage', 'cheques', 'تسجيل الشيكات وإيداعها وتسجيل ارتدادها'),
  ('cheques.post', 'cheques', 'تحصيل الشيكات بقيد تحويل إلى البنك')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('cheques.view', 'cheques.manage', 'cheques.post')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
