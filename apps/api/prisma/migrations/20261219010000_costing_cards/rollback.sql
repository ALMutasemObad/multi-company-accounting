-- Rollback for 20261219010000_costing_cards (ADR-061). Drops saved cost cards.
DELETE `role_permissions` FROM `role_permissions`
JOIN `permissions` ON `permissions`.`id` = `role_permissions`.`permission_id`
WHERE `permissions`.`code` IN ('costing.calculate', 'costing.view', 'costing.manage');
DELETE FROM `permissions` WHERE `code` IN ('costing.calculate', 'costing.view', 'costing.manage');
DROP TABLE IF EXISTS `costing_cards`;
