-- Rollback for 20261221050000_purchase_requests (ADR-092).
-- Refuses while any purchase request or purchase-request approval exists, so no history is lost.
SET @purchase_requests = (SELECT COUNT(*) FROM `purchase_requests`)
  + (SELECT COUNT(*) FROM `approval_requests` WHERE `subject_type` = 'PURCHASE_REQUEST');
SET @guard = IF(@purchase_requests > 0,
  'SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Refusing purchase request rollback; purchase requests exist''',
  'DO 0');
PREPARE purchase_requests_guard FROM @guard;
EXECUTE purchase_requests_guard;
DEALLOCATE PREPARE purchase_requests_guard;

DELETE `role_permissions` FROM `role_permissions`
JOIN `permissions` ON `permissions`.`id` = `role_permissions`.`permission_id`
WHERE `permissions`.`code` IN ('purchase_requests.view', 'purchase_requests.manage');
DELETE FROM `permissions` WHERE `code` IN ('purchase_requests.view', 'purchase_requests.manage');

DROP TABLE `purchase_request_lines`;
DROP TABLE `purchase_requests`;
DELETE FROM `master_data_code_sequences` WHERE `entity_type` = 'PURCHASE_REQUEST';

ALTER TABLE `approval_requests` MODIFY `subject_type` ENUM('FINANCIAL_CLOSE_RUN','PROFESSIONAL_TIMESHEET','EMPLOYEE_EXPENSE_CLAIM','PAYROLL_RUN','STOCK_COUNT_SESSION','FIXED_ASSET_DISPOSAL') NOT NULL;
