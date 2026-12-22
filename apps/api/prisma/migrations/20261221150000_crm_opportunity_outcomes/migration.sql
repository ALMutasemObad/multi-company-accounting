-- ADR-082: close a CRM opportunity as won or lost, reopen it, and open a
-- professional project or legal matter from a won opportunity.
-- Expand-only: one nullable column, its key and foreign key, one check, and
-- one permission. No backfill; existing rows keep project_id NULL.

ALTER TABLE `crm_opportunities`
  ADD COLUMN `project_id` BIGINT UNSIGNED NULL AFTER `lost_at`,
  ADD UNIQUE KEY `crm_opportunities_project_company_key` (`project_id`, `company_id`),
  ADD CONSTRAINT `crm_opportunities_project_won_chk` CHECK (`project_id` IS NULL OR `stage` = 'WON'),
  ADD CONSTRAINT `crm_opportunities_project_company_fkey` FOREIGN KEY (`project_id`, `company_id`) REFERENCES `professional_projects` (`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('crm.reopen', 'crm', 'إعادة فتح فرصة مغلقة بالفوز أو الخسارة مع ذكر السبب')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` = 'crm.reopen'
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
