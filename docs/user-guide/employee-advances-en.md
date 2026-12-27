# Employee advances and petty cash

This guide describes the screen as it is in the system now, and is the only
reference for advances and petty cash.
For leave requests see [Leave requests](leave-requests-en.md).

Cycle summary: draft → disbursement with an immediate journal entry → partial
or full settlement → "Settled" when the remaining amount reaches zero.

- **Screen:** "Employee advances" in the side menu, and the "Outstanding per
  employee" table at the top of the screen shows for each employee the number
  of their open advances, their total outstanding, and the nearest settlement
  due date.
- **Permissions:** `employee_advances.view` to view,
  `employee_advances.manage` to create and cancel drafts, and
  `employee_advances.post` for disbursement, settlement, and reversal.
  Choosing a cash box also needs `cash_bank_accounts.view`.

## 1. Creating an advance or petty cash

"New advance or petty cash" button: choose the employee, the type, the amount
in the company's base currency, the purpose, and the settlement due date if
any. An advance is money for the employee themselves; petty cash is money
they spend on the company. It is saved as a draft with no accounting effect,
and cancelling it with a reason keeps it visible as "Cancelled".

- No new advance for an employee whose service has ended, and no advances in
  a foreign currency.
- The optional monthly installment on an advance (not on petty cash, and not
  exceeding its amount) is a suggestion for the payroll run, and is not
  deducted on its own.

## 2. Disbursement

"Disburse" button: choose the date and the cash box or bank. The journal
entry posts immediately for the recorded amount: debit employee advances,
credit the cash box, and the document number and amount appear in
"Outstanding per employee". The cash account must be active, must not be a
cheques-under-collection account, and must be among the user's branches.

There is no draft payment voucher editable from another screen, and no extra
approval before disbursement; and whoever created the draft does not disburse
it unless they hold the disbursement permission. A draft alone does not mean
the money has left.

## 3. Settlement

"Settle" button for part or all of the outstanding amount, with a date not
earlier than the disbursement date and a mandatory statement, and the
settlement cannot exceed the outstanding amount. Each method has an immediate
journal entry crediting the employee advances account:

- **Salary deduction:** debit the deductions payable account. The easiest way
  is for the owner to add the installment in "Payroll runs" with the "Add
  advance installments" button, so the advance settles on its own when the
  run posts (next section). Use the manual settlement here only if the amount
  was entered in the run as a deduction for another party, so the deductions
  account is closed out.
- **Company expense:** for what the employee spent from petty cash, debit the
  default employee expenses account, with an optional cost center.
- **Cash return:** for what they returned to the cash box or bank you chose,
  debiting that cash box or bank.

When the outstanding amount reaches zero the advance shows "Settled".
Settling an advance of an employee whose service ended after disbursement
remains possible.

## 4. Deducting the advance from the payroll run (ADR-109)

- **Screen:** "Payroll runs", the "Add advance installments" button in the
  period's earnings and deductions, for a draft or calculated period.
  **Permission:** the owner with `payroll.runs.manage`.
- The button adds an "Advance recovery" line for each open advance of the
  period's employees, at the installment recorded on it or the available
  amount, whichever is less, and if no installment is recorded, at the whole
  available amount. Review the amounts — you may edit them — then save and
  recalculate; nothing is deducted before the owner saves it.
- When the run posts, the advances settle at the same moment dated the last
  day of the period, and reversing the run restores them.
- Petty cash is not shown, nor an advance disbursed after the period's end,
  nor what another unposted period has already planned. If the advance is
  settled after the run is approved, posting the run is refused until that
  settlement is reversed.

## 5. Reversal and overdue amounts

- From "Details", any standing settlement is reversed with a reversal entry
  dated no earlier than the settlement date; its amount returns to the
  outstanding balance and it stays visible with its reversal date. A
  settlement that came from a payroll run is reversed only by reversing the
  run, and a reversed settlement cannot be reversed again.
- "Reverse disbursement" is available only when no standing settlement
  exists — if one does, it must be reversed first — with a date no earlier
  than the disbursement and no earlier than any previous settlement reversal,
  and a mandatory reason, and it ends the advance as cancelled.
- No deleting journal entries or settlements; correction is always a reversal
  entry that keeps the trail visible.
- An "Overdue" mark appears if the settlement due date has passed and the
  employee still has a balance. The mark is for display only: no message is
  sent to them and no late charge is calculated.

## 6. Exporting the advances and petty cash register

- **Screen:** "Employee advances", the CSV, Excel, and PDF buttons beside the
  status filter.
- **Permission:** `employee_advances.view`.
- **What happens:** a file downloads with all advances and petty cash matching
  the chosen status filter, with columns for employee number and name, type,
  purpose, status, currency, amount, settled, outstanding, disbursement date,
  settlement due date, and document number, with the same figures the screen
  shows.
- **What does not happen:** the export changes nothing and carries no payroll
  or salary data, and the outstanding amount in it is zero for drafts and
  cancelled items because the money never left.
