-- Expand-only operational rollback.
-- Deploy the previous application binary and retain leave types, balances,
-- the movement ledger, and the two company leave-setting columns. The
-- previous binary does not reference them. Destructive removal requires an
-- explicit retention review and a later forward migration.
SELECT
  (SELECT COUNT(*) FROM `hr_leave_types`) AS `retained_hr_leave_types`,
  (SELECT COUNT(*) FROM `hr_leave_balances`) AS `retained_hr_leave_balances`,
  (SELECT COUNT(*) FROM `hr_leave_balance_movements`) AS `retained_hr_leave_balance_movements`;
