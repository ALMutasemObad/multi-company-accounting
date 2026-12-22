-- Rollback for 20261222170000_hr_leave_requests (ADR-050).
-- Refuses while any leave request or leave approval exists, so no history is lost.
SET @leave_requests = (SELECT COUNT(*) FROM `hr_leave_requests`)
  + (SELECT COUNT(*) FROM `approval_requests` WHERE `subject_type` = 'LEAVE_REQUEST');
SET @guard = IF(@leave_requests > 0,
  'SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Refusing leave request rollback; leave requests exist''',
  'DO 0');
PREPARE leave_requests_guard FROM @guard;
EXECUTE leave_requests_guard;
DEALLOCATE PREPARE leave_requests_guard;

DELETE `role_permissions` FROM `role_permissions`
JOIN `permissions` ON `permissions`.`id` = `role_permissions`.`permission_id`
WHERE `permissions`.`code` = 'hr.leave.request';
DELETE FROM `permissions` WHERE `code` = 'hr.leave.request';

DROP TABLE `hr_leave_requests`;
ALTER TABLE `employees` DROP COLUMN `manual_leave_status`;

ALTER TABLE `approval_requests` MODIFY `subject_type` ENUM('FINANCIAL_CLOSE_RUN','PROFESSIONAL_TIMESHEET','EMPLOYEE_EXPENSE_CLAIM','PAYROLL_RUN','STOCK_COUNT_SESSION','FIXED_ASSET_DISPOSAL','PURCHASE_REQUEST') NOT NULL;
