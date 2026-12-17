-- Operational rollback for ADR-042. Fails closed while a stock count approval
-- request exists, because narrowing the enum would corrupt it.
DROP TABLE `inventory_count_settings`;

ALTER TABLE `stock_count_sessions`
  DROP COLUMN `approval_snapshot_hash_sha256`,
  DROP COLUMN `approval_variance_value_base`;

ALTER TABLE `approval_requests` MODIFY `subject_type` ENUM('FINANCIAL_CLOSE_RUN','PROFESSIONAL_TIMESHEET','EMPLOYEE_EXPENSE_CLAIM','PAYROLL_RUN') NOT NULL;
