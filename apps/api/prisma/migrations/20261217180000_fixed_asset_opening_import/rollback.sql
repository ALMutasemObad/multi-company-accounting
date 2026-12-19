-- DESTRUCTIVE: drops the opening-import row keys; imported cards stay, but a
-- replayed file would then create them again.
DROP INDEX `fixed_assets_company_id_import_source_key_key` ON `fixed_assets`;

ALTER TABLE `fixed_assets`
  DROP COLUMN `import_source_key`;
