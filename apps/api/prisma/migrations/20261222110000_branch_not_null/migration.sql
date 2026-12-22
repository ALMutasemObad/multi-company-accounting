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

ALTER TABLE `accounting_documents` MODIFY `branch_id` BIGINT UNSIGNED NOT NULL;
ALTER TABLE `warehouses` MODIFY `branch_id` BIGINT UNSIGNED NOT NULL;
