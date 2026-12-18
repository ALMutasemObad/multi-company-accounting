-- Expand-only operational rollback (ADR-077).
-- Deploy the previous application binary and keep these tables in place. The
-- previous binary does not read them, so lines resolved only by a group look
-- unresolved to it: release those groups or classify the lines before closing
-- a session with the previous binary.
--
-- This rollback intentionally performs no DDL and no data mutation on both
-- empty and used databases.
SELECT
  (SELECT COUNT(*) FROM `bank_reconciliation_groups` WHERE `status` = 'APPROVED') AS `active_bank_reconciliation_groups`,
  (SELECT COUNT(*) FROM `bank_reconciliation_group_members`) AS `retained_bank_reconciliation_group_members`;
