# Payslip

This guide describes the screen as it is in the system now.

- **Screen:** "Payroll runs", then "View run" for the month you want.
- **Permission:** `payroll.view` for a user who is the organization's owner.
  A non-owner sees neither the amounts nor the print buttons.
- **When it appears:** after the run is approved or posted to the accounts.
  Draft, calculated, and awaiting-approval runs have no payslips because their
  amounts may still change.
- **What happens:** the "Print payslip" button beside an employee opens the
  print dialog for their payslip alone, and "Print all payslips" prints a
  separate page for each employee. To save as PDF, choose "Save as PDF" in
  the print dialog. The payslip shows earnings, deductions, and net pay as
  approved.
- **What does not happen:** the payslip is not emailed to the employee,
  adjustment notes do not appear on it, and printing creates no journal entry
  or payment voucher.
