-- ADR-035 contract step: every accounting document and warehouse belongs to a
-- branch. Release 3b-3 already writes the branch on every insert; rows written
-- before branches (or by an older release) are filed under the head office.

-- Every company has had a head office since 20261216100000 (and provisioning
-- creates one). Should a NULL row remain without one, the ALTER below fails
-- and the deploy stops on the previous release.

UPDATE `accounting_documents` d
JOIN `branches` b ON b.`company_id` = d.`company_id` AND b.`is_head_office` = true
SET d.`branch_id` = b.`id`
WHERE d.`branch_id` IS NULL;

UPDATE `warehouses` w
JOIN `branches` b ON b.`company_id` = w.`company_id` AND b.`is_head_office` = true
SET w.`branch_id` = b.`id`
WHERE w.`branch_id` IS NULL;

-- MySQL 8 refuses to modify a column that a foreign key uses, so each foreign
-- key is dropped, the column tightened, and the same foreign key re-added.
ALTER TABLE `accounting_documents` DROP FOREIGN KEY `accounting_documents_branch_id_company_id_fkey`;
ALTER TABLE `accounting_documents` MODIFY `branch_id` BIGINT UNSIGNED NOT NULL;
ALTER TABLE `accounting_documents` ADD CONSTRAINT `accounting_documents_branch_id_company_id_fkey`
  FOREIGN KEY (`branch_id`, `company_id`) REFERENCES `branches`(`id`, `company_id`)
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `warehouses` DROP FOREIGN KEY `warehouses_branch_id_company_id_fkey`;
ALTER TABLE `warehouses` MODIFY `branch_id` BIGINT UNSIGNED NOT NULL;
ALTER TABLE `warehouses` ADD CONSTRAINT `warehouses_branch_id_company_id_fkey`
  FOREIGN KEY (`branch_id`, `company_id`) REFERENCES `branches`(`id`, `company_id`)
  ON DELETE RESTRICT ON UPDATE RESTRICT;
