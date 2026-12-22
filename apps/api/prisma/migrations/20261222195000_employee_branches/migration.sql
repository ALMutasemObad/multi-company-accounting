-- ADR-035 phase 3b-3: an employee may belong to a branch. The column is
-- nullable (null = head office), so the previous release keeps working.
ALTER TABLE `employees` ADD COLUMN `branch_id` BIGINT UNSIGNED NULL AFTER `work_location`;

CREATE INDEX `employees_branch_id_company_id_idx` ON `employees`(`branch_id`, `company_id`);

ALTER TABLE `employees` ADD CONSTRAINT `employees_branch_id_company_id_fkey`
  FOREIGN KEY (`branch_id`, `company_id`) REFERENCES `branches`(`id`, `company_id`)
  ON DELETE RESTRICT ON UPDATE RESTRICT;
