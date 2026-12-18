-- Costing calculator permissions. The calculator is an administrative,
-- non-posting bounded context; this migration creates no costing tables and
-- grants the new permissions only to the existing system ADMINISTRATOR role.
INSERT INTO `permissions` (`code`, `module`, `description_ar`)
VALUES
  ('costing.calculate', 'costing', 'حساب تكاليف المنتجات والخدمات دون حفظ'),
  ('costing.view', 'costing', 'عرض بطاقات ومجمعات ومحفوظات التكاليف غير الحساسة'),
  ('costing.manage', 'costing', 'حفظ بطاقات وسيناريوهات ولقطات التكاليف وأرشفتها'),
  ('costing.rates.manage', 'costing', 'إدارة مجمعات ومحركات ومعدلات التكاليف'),
  ('costing.sensitive.view', 'costing', 'عرض واستخدام معدلات عمالة التكاليف الحساسة'),
  ('costing.reports.view', 'costing', 'عرض تقارير ومقارنات التكاليف المحفوظة'),
  ('costing.reports.export', 'costing', 'تصدير حسابات وتقارير التكاليف')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('costing.calculate', 'costing.view', 'costing.manage', 'costing.rates.manage', 'costing.sensitive.view', 'costing.reports.view', 'costing.reports.export')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
