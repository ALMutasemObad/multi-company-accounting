-- ADR-039: printing fixed-asset labels is its own permission, granted to the
-- administrator role. No table changes: labels read the asset register.
INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('fixed_assets.print', 'fixed_assets', 'طباعة ملصقات الأصول الثابتة بكود الأصل')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` = 'fixed_assets.print'
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
