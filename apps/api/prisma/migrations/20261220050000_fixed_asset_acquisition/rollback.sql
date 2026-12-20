-- Expand-only operational rollback (ADR-048).
-- Deploy the previous application binary and keep these columns in place. The
-- previous binary neither reads nor writes them; cards created from purchase
-- lines stay ordinary cards with their cost and date.
--
-- A later forward migration may remove the columns only after an explicit
-- retention review. This rollback intentionally performs no DDL and no data
-- mutation on both empty and used databases.
SELECT
  (SELECT COUNT(*) FROM `fixed_assets` WHERE `purchase_invoice_line_id` IS NOT NULL) AS `retained_cards_from_purchase_lines`;
