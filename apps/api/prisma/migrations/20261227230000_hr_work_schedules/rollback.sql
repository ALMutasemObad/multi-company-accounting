-- Rollback for 20261227230000_hr_work_schedules (ADR-053 slice 1).
-- Deploy the previous application version before running this. The table is
-- new in this migration and nothing else references it yet, so dropping it
-- removes only the schedules created since; attendance and leave counting
-- never read it in this slice.
DROP TABLE `hr_work_schedules`;
