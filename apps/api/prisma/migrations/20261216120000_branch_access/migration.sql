-- ADR-035 phase 1b: which branches a user may work in, and the branch a
-- session works in. Both tables are new, so the previous application is
-- unaffected: no rows means every branch, exactly as before.

CREATE TABLE `user_branch_access` (
  `company_id` BIGINT UNSIGNED NOT NULL,
  `user_id` BIGINT UNSIGNED NOT NULL,
  `branch_id` BIGINT UNSIGNED NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX `user_branch_access_branch_id_company_id_idx`(`branch_id`, `company_id`),
  INDEX `user_branch_access_user_id_company_id_idx`(`user_id`, `company_id`),
  PRIMARY KEY (`company_id`, `user_id`, `branch_id`),
  CONSTRAINT `user_branch_access_user_id_company_id_fkey`
    FOREIGN KEY (`user_id`, `company_id`) REFERENCES `user_companies`(`user_id`, `company_id`)
    ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `user_branch_access_branch_id_company_id_fkey`
    FOREIGN KEY (`branch_id`, `company_id`) REFERENCES `branches`(`id`, `company_id`)
    ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `session_branch_selections` (
  `session_id` BIGINT UNSIGNED NOT NULL,
  `company_id` BIGINT UNSIGNED NOT NULL,
  `branch_id` BIGINT UNSIGNED NOT NULL,
  `selected_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX `session_branch_selections_branch_id_company_id_idx`(`branch_id`, `company_id`),
  PRIMARY KEY (`session_id`, `company_id`),
  CONSTRAINT `session_branch_selections_session_id_fkey`
    FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`)
    ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `session_branch_selections_branch_id_company_id_fkey`
    FOREIGN KEY (`branch_id`, `company_id`) REFERENCES `branches`(`id`, `company_id`)
    ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
