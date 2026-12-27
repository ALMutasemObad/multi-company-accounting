-- ADR-023 ADM-4: a new customer or supplier created without an account gets the
-- company's default receivable or payable account. Backfill only the exact
-- base-template control accounts that are eligible leaves of the required
-- class. Anything else stays UNMAPPED until an administrator sets it in Default
-- accounts, and creating a party without an account is refused until then.
-- Existing customers and suppliers keep the account they already have.
INSERT INTO `company_accounting_default_mappings` (`company_id`, `key`, `account_id`, `version`, `source`)
SELECT a.`company_id`, k.`mapping_key`, a.`id`, 0, 'LEGACY_BACKFILL'
FROM (
  SELECT 'CUSTOMER_RECEIVABLE_DEFAULT' AS `mapping_key`, 'receivables' AS `template_key`, 'ASSET' AS `account_class`
  UNION ALL SELECT 'SUPPLIER_PAYABLE_DEFAULT', 'payables', 'LIABILITY'
) k
JOIN `accounts` a ON a.`source_template_code` = 'SMALL_BUSINESS_GENERAL' AND a.`source_template_key` = k.`template_key`
JOIN `account_types` t ON t.`id` = a.`account_type_id` AND t.`class` = k.`account_class`
WHERE a.`is_active` = 1 AND a.`allows_posting` = 1 AND a.`is_control_account` = 1
  AND NOT EXISTS (SELECT 1 FROM `accounts` c WHERE c.`parent_account_id` = a.`id` AND c.`company_id` = a.`company_id`)
  AND NOT EXISTS (
    SELECT 1 FROM `company_accounting_default_mappings` m
    WHERE m.`company_id` = a.`company_id` AND m.`key` = k.`mapping_key`
  );
