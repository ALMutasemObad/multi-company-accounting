-- Rollback for 20261222190000_attendance_records (ADR-051).
-- Refuses while attendance was recorded: the records exist nowhere else.
SET @recorded = (SELECT COUNT(*) FROM `attendance_records`);
SET @guard = IF(@recorded > 0,
  'SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Refusing attendance rollback; attendance was recorded''',
  'DO 0');
PREPARE attendance_guard FROM @guard;
EXECUTE attendance_guard;
DEALLOCATE PREPARE attendance_guard;

DELETE `role_permissions` FROM `role_permissions`
JOIN `permissions` ON `permissions`.`id` = `role_permissions`.`permission_id`
WHERE `permissions`.`code` LIKE 'attendance.%';
DELETE FROM `permissions` WHERE `code` LIKE 'attendance.%';

DROP TABLE `attendance_records`;
