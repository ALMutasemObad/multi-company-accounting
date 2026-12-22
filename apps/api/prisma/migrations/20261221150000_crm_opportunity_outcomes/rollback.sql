-- Expand-only operational rollback (ADR-082).
-- Deploy the previous application binary and keep the column, its keys and
-- the permission in place. The previous binary does not read project_id, and
-- projects opened from opportunities keep working on their own.
-- Dropping the column would lose which project each won opportunity opened.
--
-- A later forward migration may remove an unused column only after an
-- explicit retention review. This rollback intentionally performs no DDL and
-- no data mutation on both empty and used databases.
SELECT
  (SELECT COUNT(*) FROM `crm_opportunities` WHERE `project_id` IS NOT NULL) AS `retained_crm_opportunity_projects`,
  (SELECT COUNT(*) FROM `crm_opportunities` WHERE `stage` IN ('WON', 'LOST')) AS `retained_closed_crm_opportunities`;
