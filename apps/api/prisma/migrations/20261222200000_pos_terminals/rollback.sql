-- ADR-107 rollback. Shifts keep their cash account; only the terminal link is lost.
DELETE `role_permissions` FROM `role_permissions`
JOIN `permissions` ON `permissions`.`id` = `role_permissions`.`permission_id`
WHERE `permissions`.`code` = 'pos.terminals.manage';
DELETE FROM `permissions` WHERE `code` = 'pos.terminals.manage';
ALTER TABLE `pos_shifts` DROP FOREIGN KEY `pos_shifts_terminal_id_company_id_fkey`;
DROP INDEX `pos_shifts_terminal_id_company_id_idx` ON `pos_shifts`;
ALTER TABLE `pos_shifts` DROP COLUMN `terminal_id`;
DROP TABLE `pos_terminals`;
DELETE FROM `master_data_code_sequences` WHERE `entity_type` = 'POS_TERMINAL';
