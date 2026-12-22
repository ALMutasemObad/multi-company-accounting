-- ADR-105 rollback. Dropping the policy returns every company to optional shifts.
DELETE `role_permissions` FROM `role_permissions`
JOIN `permissions` ON `permissions`.`id` = `role_permissions`.`permission_id`
WHERE `permissions`.`code` = 'pos.shifts.manage';
DELETE FROM `permissions` WHERE `code` = 'pos.shifts.manage';
DROP TABLE `pos_settings`;
