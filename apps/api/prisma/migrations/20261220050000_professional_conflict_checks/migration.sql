
-- ADR-081 (F2): conflict-of-interest checks before a legal matter is opened.
-- CreateTable
CREATE TABLE `professional_conflict_checks` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `subject` VARCHAR(200) NOT NULL,
    `customer_id` BIGINT UNSIGNED NULL,
    `status` ENUM('PENDING', 'CLEARED', 'DECLINED') NOT NULL DEFAULT 'PENDING',
    `searched_at` DATETIME(3) NOT NULL,
    `matches_capped` BOOLEAN NOT NULL DEFAULT false,
    `decision_reason` VARCHAR(1000) NULL,
    `decided_by_id` BIGINT UNSIGNED NULL,
    `decided_at` DATETIME(3) NULL,
    `project_id` BIGINT UNSIGNED NULL,
    `created_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 1,

    INDEX `professional_conflict_checks_company_id_status_created_at_idx`(`company_id`, `status`, `created_at`),
    INDEX `professional_conflict_checks_customer_id_company_id_idx`(`customer_id`, `company_id`),
    INDEX `professional_conflict_checks_created_by_id_idx`(`created_by_id`),
    INDEX `professional_conflict_checks_decided_by_id_idx`(`decided_by_id`),
    UNIQUE INDEX `professional_conflict_checks_company_id_code_key`(`company_id`, `code`),
    UNIQUE INDEX `professional_conflict_checks_id_company_id_key`(`id`, `company_id`),
    UNIQUE INDEX `professional_conflict_checks_project_id_company_id_key`(`project_id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `professional_conflict_parties` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `conflict_check_id` BIGINT UNSIGNED NOT NULL,
    `party_number` SMALLINT UNSIGNED NOT NULL,
    `role` ENUM('CLIENT', 'ADVERSE', 'RELATED') NOT NULL,
    `name` VARCHAR(200) NOT NULL,
    `normalized_name` VARCHAR(200) NOT NULL,
    `is_alias` BOOLEAN NOT NULL DEFAULT false,

    INDEX `professional_conflict_parties_conflict_check_id_company_id_idx`(`conflict_check_id`, `company_id`),
    INDEX `professional_conflict_parties_company_id_normalized_name_idx`(`company_id`, `normalized_name`),
    UNIQUE INDEX `professional_conflict_parties_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `professional_conflict_matches` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `conflict_check_id` BIGINT UNSIGNED NOT NULL,
    `party_id` BIGINT UNSIGNED NOT NULL,
    `source` ENUM('PARTY', 'CUSTOMER') NOT NULL,
    `kind` ENUM('EXACT', 'CONTAINS') NOT NULL,
    `source_party_id` BIGINT UNSIGNED NULL,
    `source_customer_id` BIGINT UNSIGNED NULL,
    `matched_name` VARCHAR(200) NOT NULL,

    INDEX `professional_conflict_matches_conflict_check_id_company_id_idx`(`conflict_check_id`, `company_id`),
    INDEX `professional_conflict_matches_party_id_company_id_idx`(`party_id`, `company_id`),
    INDEX `professional_conflict_matches_source_party_id_company_id_idx`(`source_party_id`, `company_id`),
    INDEX `professional_conflict_matches_source_customer_id_company_id_idx`(`source_customer_id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `professional_conflict_checks` ADD CONSTRAINT `professional_conflict_checks_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `professional_conflict_checks` ADD CONSTRAINT `professional_conflict_checks_customer_id_company_id_fkey` FOREIGN KEY (`customer_id`, `company_id`) REFERENCES `customers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `professional_conflict_checks` ADD CONSTRAINT `professional_conflict_checks_project_id_company_id_fkey` FOREIGN KEY (`project_id`, `company_id`) REFERENCES `professional_projects`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `professional_conflict_checks` ADD CONSTRAINT `professional_conflict_checks_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `professional_conflict_checks` ADD CONSTRAINT `professional_conflict_checks_decided_by_id_fkey` FOREIGN KEY (`decided_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `professional_conflict_parties` ADD CONSTRAINT `professional_conflict_parties_conflict_check_id_company_id_fkey` FOREIGN KEY (`conflict_check_id`, `company_id`) REFERENCES `professional_conflict_checks`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `professional_conflict_matches` ADD CONSTRAINT `professional_conflict_matches_conflict_check_id_company_id_fkey` FOREIGN KEY (`conflict_check_id`, `company_id`) REFERENCES `professional_conflict_checks`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `professional_conflict_matches` ADD CONSTRAINT `professional_conflict_matches_party_id_company_id_fkey` FOREIGN KEY (`party_id`, `company_id`) REFERENCES `professional_conflict_parties`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `professional_conflict_matches` ADD CONSTRAINT `professional_conflict_matches_source_party_id_company_id_fkey` FOREIGN KEY (`source_party_id`, `company_id`) REFERENCES `professional_conflict_parties`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `professional_conflict_matches` ADD CONSTRAINT `professional_conflict_matches_source_customer_id_company_id_fkey` FOREIGN KEY (`source_customer_id`, `company_id`) REFERENCES `customers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE `professional_conflict_checks` ADD CONSTRAINT `professional_conflict_checks_decision_chk`
  CHECK ((`status` = 'PENDING') = (`decided_at` IS NULL) AND (`status` = 'PENDING') = (`decided_by_id` IS NULL) AND (`status` = 'PENDING') = (`decision_reason` IS NULL));
ALTER TABLE `professional_conflict_checks` ADD CONSTRAINT `professional_conflict_checks_project_chk`
  CHECK (`project_id` IS NULL OR `status` = 'CLEARED');
ALTER TABLE `professional_conflict_matches` ADD CONSTRAINT `professional_conflict_matches_source_chk`
  CHECK ((`source` = 'PARTY' AND `source_party_id` IS NOT NULL AND `source_customer_id` IS NULL)
      OR (`source` = 'CUSTOMER' AND `source_customer_id` IS NOT NULL AND `source_party_id` IS NULL));

INSERT INTO `permissions` (`code`, `module`, `description_ar`) VALUES
  ('professional_conflict_checks.view', 'professional_projects', 'عرض فحوص تعارض المصالح وأطرافها ونتائجها'),
  ('professional_conflict_checks.manage', 'professional_projects', 'إنشاء فحوص تعارض المصالح وإعادة البحث فيها'),
  ('professional_conflict_checks.decide', 'professional_projects', 'اتخاذ قرار فحص تعارض المصالح بالسماح أو الرفض')
ON DUPLICATE KEY UPDATE `module` = VALUES(`module`), `description_ar` = VALUES(`description_ar`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT `roles`.`id`, `permissions`.`id`
FROM `roles`
JOIN `permissions` ON `permissions`.`code` IN ('professional_conflict_checks.view', 'professional_conflict_checks.manage', 'professional_conflict_checks.decide')
WHERE `roles`.`code` = 'ADMINISTRATOR' AND `roles`.`is_system_role` = TRUE;
