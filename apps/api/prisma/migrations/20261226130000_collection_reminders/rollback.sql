-- ADR-140 rollback is read-only: the reminder log is operational history.
-- First turn every policy off; then count what a later, separately approved migration would export before dropping the tables.
SELECT COUNT(*) AS policies, SUM(`enabled`) AS enabled_policies FROM `collection_reminder_policies`;
SELECT COUNT(*) AS opt_outs FROM `collection_reminder_opt_outs`;
SELECT `status`, COUNT(*) AS reminders FROM `collection_reminders` GROUP BY `status`;
SELECT `code` FROM `permissions` WHERE `code` = 'collections.reminders.manage';
