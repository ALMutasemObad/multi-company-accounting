-- Expand-only operational rollback (ADR-081).
-- Deploy the previous application binary and keep these tables and the
-- permissions in place. The previous binary does not reference them, and legal
-- matters already opened keep working because the link lives only on the
-- conflict check row.
-- Dropping the schema would lose the audit record of who cleared which matter
-- and why, which a law firm must keep.
--
-- A later forward migration may archive or remove an unused schema only after
-- an explicit retention review. This rollback intentionally performs no DDL
-- and no data mutation on both empty and used databases.
SELECT
  (SELECT COUNT(*) FROM `professional_conflict_checks`) AS `retained_professional_conflict_checks`,
  (SELECT COUNT(*) FROM `professional_conflict_parties`) AS `retained_professional_conflict_parties`,
  (SELECT COUNT(*) FROM `professional_conflict_matches`) AS `retained_professional_conflict_matches`;
