-- Rollback for 20261222180000_hr_company_holidays (ADR-050).
-- Refuses while a request was counted with holidays: without them its days could not be recounted.
SET @counted = (SELECT COUNT(*) FROM `hr_leave_requests` WHERE `holiday_dates` <> '');
SET @guard = IF(@counted > 0,
  'SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Refusing holiday rollback; leave requests were counted with holidays''',
  'DO 0');
PREPARE holidays_guard FROM @guard;
EXECUTE holidays_guard;
DEALLOCATE PREPARE holidays_guard;

ALTER TABLE `hr_leave_requests` DROP COLUMN `holiday_dates`;
DROP TABLE `hr_company_holidays`;
