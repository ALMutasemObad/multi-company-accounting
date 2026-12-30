-- ADR-124: the percentage of a group company the group holds, for non-controlling interest in
-- consolidated statements. No row means 100%. No ledger or document effect.
CREATE TABLE `organization_company_ownerships` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `organization_id` BIGINT UNSIGNED NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `ownership_percent` DECIMAL(7, 4) NOT NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 1,
    `updated_by_id` BIGINT UNSIGNED NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `organization_company_ownerships_company_id_key`(`company_id`),
    INDEX `organization_company_ownerships_organization_id_idx`(`organization_id`),
    INDEX `organization_company_ownerships_updated_by_id_idx`(`updated_by_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `organization_company_ownerships` ADD CONSTRAINT `organization_company_ownerships_organization_id_fkey` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `organization_company_ownerships` ADD CONSTRAINT `organization_company_ownerships_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `organization_company_ownerships` ADD CONSTRAINT `organization_company_ownerships_updated_by_id_fkey` FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `organization_company_ownerships`
    ADD CONSTRAINT `organization_company_ownerships_percent_chk` CHECK (`ownership_percent` > 0 AND `ownership_percent` <= 100);
