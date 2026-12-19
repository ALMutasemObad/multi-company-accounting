-- DESTRUCTIVE: removes the fixed-asset label permission and its role grants.
DELETE `role_permissions`
FROM `role_permissions`
JOIN `permissions` ON `permissions`.`id` = `role_permissions`.`permission_id`
WHERE `permissions`.`code` = 'fixed_assets.print';

DELETE FROM `permissions`
WHERE `code` = 'fixed_assets.print';
