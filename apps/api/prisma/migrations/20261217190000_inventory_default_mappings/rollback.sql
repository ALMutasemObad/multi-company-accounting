-- Rollback for 20261217190000_inventory_default_mappings.
-- Removes only the rows this migration backfilled. Rows seeded for new
-- companies or set by an administrator are kept, because the previous code
-- ignores them. Deploy the previous application version before running this.
DELETE FROM `company_accounting_default_mappings`
WHERE `source` = 'LEGACY_BACKFILL'
  AND `version` = 0
  AND `key` IN ('INVENTORY_ASSET', 'INVENTORY_COGS', 'INVENTORY_GAIN', 'INVENTORY_LOSS', 'INVENTORY_OPENING_EQUITY');
