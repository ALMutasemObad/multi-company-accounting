-- ADR-023 (ADM-2 + ADM-5C): Core Accounting owns company default accounts.
CREATE TABLE `company_accounting_default_mappings` (
  `company_id` BIGINT UNSIGNED NOT NULL,
  `key` ENUM('CUSTOMER_RECEIVABLE_DEFAULT', 'SUPPLIER_PAYABLE_DEFAULT', 'SALES_REVENUE_DEFAULT', 'SERVICE_REVENUE_DEFAULT', 'PURCHASE_EXPENSE_DEFAULT', 'INVENTORY_ASSET', 'INVENTORY_COGS', 'INVENTORY_GAIN', 'INVENTORY_LOSS', 'INVENTORY_OPENING_EQUITY', 'REALIZED_FX_GAIN', 'REALIZED_FX_LOSS', 'RETAINED_EARNINGS') NOT NULL,
  `account_id` BIGINT UNSIGNED NOT NULL,
  `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
  `source` ENUM('TEMPLATE_SEED', 'LEGACY_BACKFILL', 'MANUAL') NOT NULL,
  `created_by_id` BIGINT UNSIGNED NULL,
  `updated_by_id` BIGINT UNSIGNED NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`company_id`, `key`),
  INDEX `company_accounting_default_mappings_account_id_company_id_idx` (`account_id`, `company_id`),
  CONSTRAINT `company_accounting_default_mappings_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `company_accounting_default_mappings_account_id_company_id_fkey` FOREIGN KEY (`account_id`, `company_id`) REFERENCES `accounts` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Deterministic backfill, only for keys whose consumer already reads rows
-- (RETAINED_EARNINGS: the annual close). Other keys are backfilled when their
-- consumer moves. Only the exact base-template account qualifies, and only when
-- it is an eligible leaf posting account of the required class; anything else
-- stays UNMAPPED for an administrator. There is no guessing by name.
INSERT INTO `company_accounting_default_mappings` (`company_id`, `key`, `account_id`, `version`, `source`)
SELECT a.`company_id`, 'RETAINED_EARNINGS', a.`id`, 0, 'LEGACY_BACKFILL'
FROM `accounts` a
JOIN `account_types` t ON t.`id` = a.`account_type_id`
WHERE a.`source_template_code` = 'SMALL_BUSINESS_GENERAL' AND a.`source_template_key` = 'retained-earnings'
  AND a.`is_active` = 1 AND a.`allows_posting` = 1 AND t.`class` = 'EQUITY'
  AND NOT EXISTS (SELECT 1 FROM `accounts` c WHERE c.`parent_account_id` = a.`id` AND c.`company_id` = a.`company_id`);

-- Legacy retained earnings: companies whose chart predates template keys used
-- the code 3300 at runtime. Keep that behaviour only when exactly one eligible
-- equity account carries the code; the provenance is LEGACY_BACKFILL.
INSERT INTO `company_accounting_default_mappings` (`company_id`, `key`, `account_id`, `version`, `source`)
SELECT a.`company_id`, 'RETAINED_EARNINGS', a.`id`, 0, 'LEGACY_BACKFILL'
FROM `accounts` a
JOIN `account_types` t ON t.`id` = a.`account_type_id`
WHERE a.`code` = '3300' AND a.`is_active` = 1 AND a.`allows_posting` = 1 AND t.`class` = 'EQUITY'
  AND NOT EXISTS (SELECT 1 FROM `accounts` c WHERE c.`parent_account_id` = a.`id` AND c.`company_id` = a.`company_id`)
  AND NOT EXISTS (
    SELECT 1 FROM `company_accounting_default_mappings` m
    WHERE m.`company_id` = a.`company_id` AND m.`key` = 'RETAINED_EARNINGS'
  );
