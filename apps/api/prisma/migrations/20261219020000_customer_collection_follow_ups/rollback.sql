-- ADR-078 rollback is read-only: the follow-up log is operational history.
-- Count what a later, separately approved migration would have to export before dropping the table.
SELECT COUNT(*) AS follow_ups, SUM(`status` = 'ACTIVE') AS active_follow_ups
FROM `customer_collection_follow_ups`;
SELECT `code` FROM `permissions` WHERE `code` IN ('collections.view', 'collections.manage');
