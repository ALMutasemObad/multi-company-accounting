-- ADR-077: bank reconciliation group matches. Expand-only: two new tables.
-- CreateTable
CREATE TABLE `bank_reconciliation_groups` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `session_id` BIGINT UNSIGNED NOT NULL,
    `currency_code` CHAR(3) NOT NULL,
    `total_amount` DECIMAL(19, 4) NOT NULL,
    `line_count` SMALLINT UNSIGNED NOT NULL,
    `movement_count` SMALLINT UNSIGNED NOT NULL,
    `note` VARCHAR(500) NULL,
    `status` ENUM('APPROVED', 'RELEASED') NOT NULL DEFAULT 'APPROVED',
    `version` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `approved_by_id` BIGINT UNSIGNED NOT NULL,
    `approved_at` DATETIME(3) NOT NULL,
    `released_by_id` BIGINT UNSIGNED NULL,
    `released_at` DATETIME(3) NULL,
    `release_reason` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `bank_reconciliation_groups_company_id_session_id_status_id_idx`(`company_id`, `session_id`, `status`, `id`),
    INDEX `bank_reconciliation_groups_session_id_company_id_idx`(`session_id`, `company_id`),
    INDEX `bank_reconciliation_groups_approved_by_id_approved_at_idx`(`approved_by_id`, `approved_at`),
    INDEX `bank_reconciliation_groups_released_by_id_released_at_idx`(`released_by_id`, `released_at`),
    UNIQUE INDEX `bank_reconciliation_groups_id_company_id_key`(`id`, `company_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `bank_reconciliation_group_members` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `company_id` BIGINT UNSIGNED NOT NULL,
    `group_id` BIGINT UNSIGNED NOT NULL,
    `kind` ENUM('STATEMENT_LINE', 'BOOK_MOVEMENT') NOT NULL,
    `bank_statement_line_id` BIGINT UNSIGNED NULL,
    `book_movement_key` VARCHAR(120) NULL,
    `book_movement_date` DATE NULL,
    `amount` DECIMAL(19, 4) NOT NULL,
    `book_reference` VARCHAR(160) NULL,
    `book_document_type` VARCHAR(40) NULL,
    `book_document_number` VARCHAR(60) NULL,
    `active_bank_statement_line_id` BIGINT UNSIGNED NULL,
    `active_book_movement_key` VARCHAR(120) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `bank_reconciliation_group_members_group_id_company_id_idx`(`group_id`, `company_id`),
    INDEX `bank_reconciliation_group_members_bank_statement_line_id_com_idx`(`bank_statement_line_id`, `company_id`),
    INDEX `bank_reconciliation_group_members_company_id_book_movement_k_idx`(`company_id`, `book_movement_key`),
    UNIQUE INDEX `bank_reconciliation_group_members_company_id_active_bank_sta_key`(`company_id`, `active_bank_statement_line_id`),
    UNIQUE INDEX `bank_reconciliation_group_members_company_id_active_book_mov_key`(`company_id`, `active_book_movement_key`),
    UNIQUE INDEX `bank_reconciliation_group_members_group_id_bank_statement_li_key`(`group_id`, `bank_statement_line_id`),
    UNIQUE INDEX `bank_reconciliation_group_members_group_id_book_movement_key_key`(`group_id`, `book_movement_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `bank_reconciliation_groups` ADD CONSTRAINT `bank_reconciliation_groups_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `bank_reconciliation_groups` ADD CONSTRAINT `bank_reconciliation_groups_session_id_company_id_fkey` FOREIGN KEY (`session_id`, `company_id`) REFERENCES `bank_reconciliation_sessions`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `bank_reconciliation_groups` ADD CONSTRAINT `bank_reconciliation_groups_approved_by_id_fkey` FOREIGN KEY (`approved_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `bank_reconciliation_groups` ADD CONSTRAINT `bank_reconciliation_groups_released_by_id_fkey` FOREIGN KEY (`released_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `bank_reconciliation_group_members` ADD CONSTRAINT `bank_reconciliation_group_members_company_id_fkey` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `bank_reconciliation_group_members` ADD CONSTRAINT `bank_reconciliation_group_members_group_id_company_id_fkey` FOREIGN KEY (`group_id`, `company_id`) REFERENCES `bank_reconciliation_groups`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `bank_reconciliation_group_members` ADD CONSTRAINT `bank_reconciliation_group_members_bank_statement_line_id_co_fkey` FOREIGN KEY (`bank_statement_line_id`, `company_id`) REFERENCES `bank_statement_lines`(`id`, `company_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Header invariants: a group joins at least three members, one line and one
-- book movement at least, and records its release fully or not at all.
ALTER TABLE `bank_reconciliation_groups`
  ADD CONSTRAINT `bank_reconciliation_groups_counts_chk` CHECK (`line_count` BETWEEN 1 AND 50 AND `movement_count` BETWEEN 1 AND 50 AND `line_count` + `movement_count` >= 3),
  ADD CONSTRAINT `bank_reconciliation_groups_status_chk` CHECK ((`status` = 'APPROVED' AND `released_by_id` IS NULL AND `released_at` IS NULL AND `release_reason` IS NULL) OR (`status` = 'RELEASED' AND `released_by_id` IS NOT NULL AND `released_at` IS NOT NULL AND `release_reason` IS NOT NULL));

-- Member invariants: a member is either a statement line or a book movement,
-- and its active claim, when held, is its own line or key.
ALTER TABLE `bank_reconciliation_group_members`
  ADD CONSTRAINT `bank_reconciliation_group_members_kind_chk` CHECK ((`kind` = 'STATEMENT_LINE' AND `bank_statement_line_id` IS NOT NULL AND `book_movement_key` IS NULL AND `book_movement_date` IS NULL AND `book_reference` IS NULL AND `book_document_type` IS NULL AND `book_document_number` IS NULL AND `active_book_movement_key` IS NULL AND (`active_bank_statement_line_id` IS NULL OR `active_bank_statement_line_id` = `bank_statement_line_id`)) OR (`kind` = 'BOOK_MOVEMENT' AND `bank_statement_line_id` IS NULL AND `book_movement_key` IS NOT NULL AND `book_movement_date` IS NOT NULL AND `book_document_type` IS NOT NULL AND `book_document_number` IS NOT NULL AND `active_bank_statement_line_id` IS NULL AND (`active_book_movement_key` IS NULL OR `active_book_movement_key` = `book_movement_key`))),
  ADD CONSTRAINT `bank_reconciliation_group_members_amount_chk` CHECK (`amount` <> 0);
