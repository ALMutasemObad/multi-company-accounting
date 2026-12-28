-- Expand-only operational rollback (ADR-123).
-- Deploy the previous application binary and keep the new column and table in place.
-- The previous binary does not read them: every existing insert path leaves
-- `purchase_requests.source` at its default, and the settings table is ignored, so
-- no automatic request is made while the old binary runs.
-- Dropping them would erase which requests the system made and who turned the
-- feature on, with no reason to destroy that history.
--
-- This rollback intentionally performs no DDL and no data mutation.
SELECT
  (SELECT COUNT(*) FROM `inventory_auto_reorder_settings`) AS `retained_inventory_auto_reorder_settings`,
  (SELECT COUNT(*) FROM `purchase_requests` WHERE `source` = 'AUTO_REORDER') AS `retained_auto_reorder_purchase_requests`;
