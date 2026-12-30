-- Operational rollback for ADR-122. Companies that turned bank reconciliation on
-- through the setting go back to the environment rollout stage alone.
DROP TABLE `bank_reconciliation_company_settings`;
