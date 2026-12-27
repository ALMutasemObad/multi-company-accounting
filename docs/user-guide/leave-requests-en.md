# Leave requests

This guide describes the screen as it is in the system now, and is the only
reference for leave requests.
For advances and petty cash see [Employee advances](employee-advances-en.md).

Cycle summary: draft request → send for approval → a decision in the approvals
inbox deducts the balance → cancellation or early return gives back the unused
days.

- **Screen:** "Leave requests" in the side menu.
- **Permissions:** `hr.leave.request` to submit requests, `hr.leave.view` to
  see the company's requests, and `hr.leave.manage` for cancellation, early
  return, requesting for another employee, and closing the leave year.
  Approval needs `approvals.decide`, and opening the approvals inbox needs
  `approvals.view`; there is no leave-specific approval permission.
- **Before you start:** the HR administrator defines the leave types, weekend
  days, and public holidays from the "Human Resources" screen, and links the
  employee's account to their record; if the account is not linked, the screen
  asks for it to be linked.

## 1. Submitting a request

"Request leave" button: choose the type, the first day and the last day, a
half day at the start or end if the type allows it, and an optional reason.
It is saved as a draft you can edit, and "Discard draft" moves it to cancelled
without erasing its record. For someone with no account, the HR administrator
submits on their behalf with "Request for an employee".

- A draft deducts no balance, reserves no days, and blocks no other request.
  There are no attachments or medical reports on a request; only the type,
  the period, and the optional reason.
- Two overlapping requests for the same employee are not accepted; overlap
  and sufficient balance are checked when sending.
- The system counts working days or calendar days according to the type's
  setting, excluding the company's configured weekend days and the recorded
  public holidays when counting working days; types that count calendar days
  count a public holiday as a leave day.

## 2. Sending and approval

"Send for approval" makes the request "Waiting for approval" and fixes its
calculated days and calculation parameters — including the holiday days it
was calculated with — as they are at sending time. A pending request shows in
"Waiting for approval" and in "My balances" and deducts nothing; the pending
figure is for display only. After sending there is no editing: "Withdraw"
cancels it (and only the person who sent it can withdraw it), and to correct
it you submit a new request.

The request appears on the "Approvals" screen with the employee's name, the
type, the period, and the number of days. Neither the person who sent it nor
the employee whose leave it is can approve it, even if HR sent it for them,
and the system does not require the approver to be the direct manager. At
decision time, overlap and balance are rechecked as they stand at that moment:

- Approval deducts the days from the balance with a deduction movement
  referencing the request, and is refused if the balance is insufficient.
  Leave spanning two years deducts each year's part from that year's balance,
  and if one year's balance cannot cover its part the whole approval is
  refused; no borrowing from a later year and no partial approval, and a
  negative balance is allowed only if the type is configured with a limit.
- Leave types configured not to deduct a balance are approved and their period
  recorded with no balance movement.
- Rejection needs a written reason, and moves the request to "Rejected" with
  no balance movement.
- Approval posts no journal entry and reduces no salary.

## 3. After approval

Cancellation and early return need `hr.leave.manage` and a mandatory reason in
both cases, and neither needs a new approval request.

- **Cancel leave:** available as long as no calculated day of it has passed,
  even if its calendar period has started on a weekend, and it returns all
  deducted days with a reversal movement and the request becomes "Cancelled".
- **Record early return:** after at least one calculated day has been taken,
  enter the last day the employee actually took as leave, not the first
  working day, with a half day if the type allows it. Taken days are
  calculated with the request's parameters at sending time, the remaining
  days return with a partial reversal movement, the request stays "Approved"
  with its actual days and its planned end still shown, and the returned days
  are freed for a new request.
- No early return dated after the planned end; an extension is a new request
  with a new approval. No second early return after the first; an entry error
  is corrected with a documented balance adjustment with a reason from HR.
  And if no calculated day has been taken yet, the route is cancellation, not
  early return.

The employee's status changes to "On leave" and back to "Active" automatically
according to an approved leave period of a type configured to change status:
immediately on approval, cancellation, or early return if today's coverage
changed, and by a periodic reconciliation within an hour otherwise.

## 4. Salary

Approved leave does not reduce salary, and an employee on approved leave stays
in the payroll run at full pay. For unpaid leave, add an "absence deduction"
for the employee in "Payroll runs".

## 5. Public holidays

Public holidays are recorded per company from the "Human Resources" screen
(ADR-050): added as a span of up to 31 days and deleted day by day. A holiday
is not counted for types that count working days, and types that count
calendar days do count it.

A holiday announced late does not change requests sent before it, because each
request's days are fixed on it at sending time. The system shows how many
requests it covers, so add a one-day "adjustment" to the balance of each
employee who is owed one.

## 6. Closing the leave year

After the year ends, from "Human Resources" then "Leave", type the year and
press "Close leave year" (ADR-050, with `hr.leave.manage`). The preview shows
for each employee what remains, what carries over, and what expires.
Carry-over is up to the type's cap, which is half the entitlement if nothing
else is set, and the excess expires. A negative balance carries over in full
because it is days taken in advance against next year's entitlement, and the
new year's grant is written for everyone whose balance was closed if not
already granted.

- Every pending request in that year must be decided first.
- If closing is interrupted, confirm again; what was closed does not repeat.
  Days returned after closing by a late-recorded early return are closed by
  repeating it, with what carried over earlier counted against the cap.
- The balance of someone whose service ended before the next year is not
  closed, so it stays as a reference for final settlement, and deactivated
  types are not touched.
- The leave-year balances statement downloads as an Excel file, with the total
  of each movement type.
