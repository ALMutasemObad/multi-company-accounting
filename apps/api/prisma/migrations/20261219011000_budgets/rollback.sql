-- Rollback for 20261218200000_budgets (ADR-074).
-- Deploy the previous application version first. This deletes every budget.
DELETE `role_permissions` FROM `role_permissions`
JOIN `permissions` ON `permissions`.`id` = `role_permissions`.`permission_id`
WHERE `permissions`.`code` IN ('budgets.view', 'budgets.manage', 'budgets.approve');
DELETE FROM `permissions` WHERE `code` IN ('budgets.view', 'budgets.manage', 'budgets.approve');
DROP TABLE IF EXISTS `budget_lines`;
DROP TABLE IF EXISTS `budgets`;
