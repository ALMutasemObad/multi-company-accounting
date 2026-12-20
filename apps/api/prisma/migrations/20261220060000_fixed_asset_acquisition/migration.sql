-- ADR-048: a fixed-asset card created from a posted purchase invoice line.
-- The invoice already debited the category's asset account, so no journal is
-- written; the card only records where its cost came from. Expand-only.
ALTER TABLE `fixed_assets`
  ADD COLUMN `purchase_invoice_line_id` BIGINT UNSIGNED NULL,
  ADD COLUMN `active_purchase_invoice_line_id` BIGINT UNSIGNED NULL,
  ADD COLUMN `acquisition_unit_number` SMALLINT UNSIGNED NULL,
  ADD COLUMN `acquisition_unit_count` SMALLINT UNSIGNED NULL,
  ADD UNIQUE KEY `fixed_assets_active_purchase_line_unit_key` (`company_id`, `active_purchase_invoice_line_id`, `acquisition_unit_number`),
  ADD KEY `fixed_assets_purchase_invoice_line_id_idx` (`purchase_invoice_line_id`),
  ADD CONSTRAINT `fixed_assets_purchase_line_chk` CHECK (
    (`purchase_invoice_line_id` IS NULL AND `active_purchase_invoice_line_id` IS NULL
      AND `acquisition_unit_number` IS NULL AND `acquisition_unit_count` IS NULL)
    OR (`purchase_invoice_line_id` IS NOT NULL
      AND `acquisition_unit_count` BETWEEN 1 AND 200
      AND `acquisition_unit_number` BETWEEN 1 AND `acquisition_unit_count`
      AND (`active_purchase_invoice_line_id` IS NULL OR `active_purchase_invoice_line_id` = `purchase_invoice_line_id`))
  ),
  ADD CONSTRAINT `fixed_assets_purchase_invoice_line_id_fkey` FOREIGN KEY (`purchase_invoice_line_id`) REFERENCES `purchase_invoice_lines` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
