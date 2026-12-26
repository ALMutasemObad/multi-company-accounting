-- ADR-120: which customer and supplier of a company stand for another company of the same group.
-- No ledger or document effect; balances are read from each company's own journal lines.
CREATE TABLE `intercompany_counterparties` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `organization_id` BIGINT UNSIGNED NOT NULL,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `counterparty_company_id` BIGINT UNSIGNED NOT NULL,
    `customer_id` BIGINT UNSIGNED NULL,
    `supplier_id` BIGINT UNSIGNED NULL,
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `intercompany_counterparties_organization_id_idx`(`organization_id`),
    INDEX `intercompany_counterparties_counterparty_company_id_idx`(`counterparty_company_id`),
    UNIQUE INDEX `intercompany_counterparties_company_id_counterparty_company__key`(`company_id`, `counterparty_company_id`),
    UNIQUE INDEX `intercompany_counterparties_customer_id_company_id_key`(`customer_id`, `company_id`),
    UNIQUE INDEX `intercompany_counterparties_supplier_id_company_id_key`(`supplier_id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `intercompany_counterparties` ADD CONSTRAINT `intercompany_counterparties_organization_id_fkey` FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `intercompany_counterparties` ADD CONSTRAINT `intercompany_counterparties_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `intercompany_counterparties` ADD CONSTRAINT `intercompany_counterparties_counterparty_company_id_fkey` FOREIGN KEY (`counterparty_company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `intercompany_counterparties` ADD CONSTRAINT `intercompany_counterparties_customer_id_company_id_fkey` FOREIGN KEY (`customer_id`, `company_id`) REFERENCES `customers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `intercompany_counterparties` ADD CONSTRAINT `intercompany_counterparties_supplier_id_company_id_fkey` FOREIGN KEY (`supplier_id`, `company_id`) REFERENCES `suppliers`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE `intercompany_counterparties`
    ADD CONSTRAINT `intercompany_counterparties_distinct_companies_chk` CHECK (`company_id` <> `counterparty_company_id`),
    ADD CONSTRAINT `intercompany_counterparties_party_present_chk` CHECK (`customer_id` IS NOT NULL OR `supplier_id` IS NOT NULL);
