-- Expand-only operational rollback (ADR-076).
-- Deploy the previous application binary and keep these tables and permissions
-- in place. The previous binary does not reference them, and the journals
-- already drafted from templates stay ordinary manual journals.
-- Dropping the schema would lose which due dates each template already drafted.
--
-- A later forward migration may archive or remove an unused schema only after
-- an explicit retention review. This rollback intentionally performs no DDL
-- and no data mutation on both empty and used databases.
SELECT
  (SELECT COUNT(*) FROM `recurring_journal_templates`) AS `retained_recurring_journal_templates`,
  (SELECT COUNT(*) FROM `recurring_journal_template_lines`) AS `retained_recurring_journal_template_lines`,
  (SELECT COUNT(*) FROM `recurring_journal_runs`) AS `retained_recurring_journal_runs`;
