-- Expand-only operational rollback (ADR-109).
-- Deploy the previous application binary and keep the columns and index in
-- place: the previous binary does not reference them. Dropping them would lose
-- which payroll run each salary deduction came from. The previous binary cannot
-- open a payroll run that already holds an advance recovery, so reverse and
-- clear those runs first; the count below says how many settlements are linked.
SELECT
  (SELECT COUNT(*) FROM `employee_advance_settlements`
    WHERE `payroll_run_public_id` IS NOT NULL AND `reversed_on` IS NULL) AS `linked_payroll_settlements`,
  (SELECT COUNT(*) FROM `employee_advances`
    WHERE `installment_amount` IS NOT NULL) AS `advances_with_installment`;
