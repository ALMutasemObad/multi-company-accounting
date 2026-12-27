# Daily attendance

From **Human Resources → Attendance**. Viewing needs the `attendance.view`
permission and recording needs `attendance.manage`.

## Recording a day

1. The screen opens on today's sheet. Change the date to record an earlier day.
2. Choose the status for everyone who was late or absent, then press **Mark
   the rest present**. This does not include anyone on full-day leave.
3. Enter the check-in and check-out times if you want working hours
   calculated. A check-out earlier than the check-in means the next day.
4. Press **Save**. The changed rows are saved together.

To correct a day, open its date and edit the row. To delete a record, choose
**Not recorded**. You cannot record your own attendance.

## Month summary

Shows for each employee the working days, present days, late days, absence,
leave, unrecorded days, and working hours, up to today. Approved leave and
public holidays come in automatically from their own screens.

**Download Excel** saves the summary for all employees, or for those matching
the search.

## Closing the month

After the month ends and you have reviewed it, press **Close month** in its
summary. This needs the `attendance.close` permission. After closing, no day
of the month and no employee total changes, even if leave is approved or a
holiday is added later. Review the **Not recorded** column before closing,
because it does not block it.

To correct, press **Reopen month**, write the reason, then edit and close it
again.

## Salary

Absence is not deducted from salary automatically. If you want to deduct it,
add it as a variable allowance of absence type in the payroll run.
