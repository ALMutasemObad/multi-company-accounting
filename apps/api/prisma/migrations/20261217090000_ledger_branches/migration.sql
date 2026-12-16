-- ADR-035 phase 2 (expand): accounting documents and journal lines carry the
-- branch. Both columns stay NULL-able so the previous application, which does
-- not know branches, keeps working during and after the deploy. Existing rows
-- belong to the head office, so every report stays exactly as it was. The
-- current posting engine always sets the branch; a later migration fills any
-- row the previous application posted meanwhile and makes the columns required.

ALTER TABLE `accounting_documents` ADD COLUMN `branch_id` BIGINT UNSIGNED NULL AFTER `fiscal_period_id`;

UPDATE `accounting_documents` d
JOIN `branches` b ON b.`company_id` = d.`company_id` AND b.`is_head_office` = true
SET d.`branch_id` = b.`id`
WHERE d.`branch_id` IS NULL;

CREATE INDEX `accounting_documents_branch_id_company_id_idx` ON `accounting_documents`(`branch_id`, `company_id`);

ALTER TABLE `accounting_documents` ADD CONSTRAINT `accounting_documents_branch_id_company_id_fkey`
  FOREIGN KEY (`branch_id`, `company_id`) REFERENCES `branches`(`id`, `company_id`)
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `journal_lines` ADD COLUMN `branch_id` BIGINT UNSIGNED NULL AFTER `cost_center_id`;

UPDATE `journal_lines` l
JOIN `branches` b ON b.`company_id` = l.`company_id` AND b.`is_head_office` = true
SET l.`branch_id` = b.`id`
WHERE l.`branch_id` IS NULL;

CREATE INDEX `journal_lines_company_id_branch_id_account_id_idx` ON `journal_lines`(`company_id`, `branch_id`, `account_id`);
CREATE INDEX `journal_lines_branch_id_company_id_idx` ON `journal_lines`(`branch_id`, `company_id`);

ALTER TABLE `journal_lines` ADD CONSTRAINT `journal_lines_branch_id_company_id_fkey`
  FOREIGN KEY (`branch_id`, `company_id`) REFERENCES `branches`(`id`, `company_id`)
  ON DELETE RESTRICT ON UPDATE RESTRICT;
