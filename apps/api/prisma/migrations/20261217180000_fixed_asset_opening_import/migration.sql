-- ADR-040: the opening fixed-asset register can be imported from a file. Each
-- card remembers the file's own row key so a replayed file skips what it
-- already created instead of doubling the register.
ALTER TABLE `fixed_assets`
  ADD COLUMN `import_source_key` VARCHAR(120) NULL;

CREATE UNIQUE INDEX `fixed_assets_company_id_import_source_key_key`
  ON `fixed_assets`(`company_id`, `import_source_key`);
