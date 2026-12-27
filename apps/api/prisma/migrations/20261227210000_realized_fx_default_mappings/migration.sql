-- ADR-023 ADM-5B: receipts and payments post realized FX gain and loss to the
-- company's default mapping rows. Backfill only the exact base-template
-- accounts that are eligible leaves of the required class, the same accounts
-- the old template lookup used. Anything else stays UNMAPPED until an
-- administrator sets it in Default accounts.
INSERT INTO `company_accounting_default_mappings` (`company_id`, `key`, `account_id`, `version`, `source`)
SELECT a.`company_id`, k.`mapping_key`, a.`id`, 0, 'LEGACY_BACKFILL'
FROM (
  SELECT 'REALIZED_FX_GAIN' AS `mapping_key`, 'realized-fx-gain' AS `template_key`, 'REVENUE' AS `account_class`
  UNION ALL SELECT 'REALIZED_FX_LOSS', 'realized-fx-loss', 'EXPENSE'
) k
JOIN `accounts` a ON a.`source_template_code` = 'SMALL_BUSINESS_GENERAL' AND a.`source_template_key` = k.`template_key`
JOIN `account_types` t ON t.`id` = a.`account_type_id` AND t.`class` = k.`account_class`
WHERE a.`is_active` = 1 AND a.`allows_posting` = 1
  AND NOT EXISTS (SELECT 1 FROM `accounts` c WHERE c.`parent_account_id` = a.`id` AND c.`company_id` = a.`company_id`)
  AND NOT EXISTS (
    SELECT 1 FROM `company_accounting_default_mappings` m
    WHERE m.`company_id` = a.`company_id` AND m.`key` = k.`mapping_key`
  );
