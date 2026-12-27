# Point of Sale: Shifts, Closing, Returns, and Terminals

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

## 1. Choosing a terminal and the session context

- **Screen:** "Point of sale", cashier session setup.
- **Permission:** `pos.view` to view terminals, and `pos.checkout` to sell.
- **What happens:** Choosing an active terminal fills in the warehouse and
  the cash box linked to it, then the cashier reviews the context and
  confirms it as usual. The browser remembers the last terminal chosen in
  it, to make starting next time easier.
- **What does not happen:** The browser remembering the terminal is not a
  device identity and does not prove the sale was made from it; the server
  checks of branch, warehouse, and cash box run on every sale as they are.
  A cash box with no terminal works as before, by choosing the warehouse
  and the cash box separately.

## 2. Opening a cash drawer shift

- **Screen:** "Point of sale", the "Cash drawer shift" panel after choosing
  the cash box in the session setup.
- **Permission:** `pos.shifts` to open, and `pos.view` to view.
- **What happens:** A shift is opened in the current cashier's name on an
  active cash box, with a non-negative opening balance (up to four decimal
  places). A cash box has only one open shift at a time, so a second
  cashier cannot open a shift on the same cash box. If the active terminal
  owns the cash box, the shift is linked to it and the link stays as it was
  at opening even if the terminal's cash box changes later.
- **What does not happen:** Opening the shift posts no journal entry and
  does not move the cash box balance in the books; the opening balance is a
  drawer count figure that enters only the expected cash calculation. A
  closed shift is not reopened and is not deleted.

## 3. Selling and returning during a shift

- **Screen:** "Point of sale", the sale basket and the returns panel.
- **Permission:** `pos.checkout` to sell, and `pos.returns` for a return.
- **What happens:** A sale or return on a cash box with an open shift in the
  same cashier's name is linked to the shift, so it enters its report
  figures. If the open shift is in another cashier's name, the sale and
  the refund from this cash box are refused until that cashier or a
  supervisor closes it. A cash box with no shift works with the usual
  behaviour unless the company enables requiring a shift (step 7).
- **What does not happen:** The link to the shift does not change the sale
  or return entry itself; it is a link for tracking and closing only.

## 4. Cash returns and refunding money

- **Screen:** "Point of sale", the returns panel on an earlier point of
  sale sale.
- **Permission:** `pos.returns`.
- **What happens:** The original sale and the return quantities for each
  line are chosen, provided the total returned from a line — across all
  returns — does not exceed what was sold from it. The whole operation is
  done at once: a credit note with the original sale lines and prices and
  the discount spread proportionally over the quantity, a cash refund
  voucher to the customer from the cash box or bank, inventory returned,
  and the customer's balance brought back to zero. The net effect: revenue
  and tax debited, the cash box credited, inventory back at its cost, and
  the customer's statement stays balanced.
- **What does not happen:** There is no return without an original point of
  sale sale, and the return is in the base currency only. There is no
  reversal of the refund voucher; a mistaken return is corrected with a
  new sale. The tax rate used is the line's current rate, as in an
  ordinary credit note.

## 5. Closing the shift and the Z report

- **Screen:** "Point of sale", the "Cash drawer shift" panel, the "Close
  shift" button.
- **Permission:** `pos.shifts` for closing by the shift owner, and
  `pos.view` to view the report.
- **What happens:** The report shows the opening balance, cash sales,
  refunded amounts, and expected cash (opening + the shift's posted sales
  − its posted refunds, in the base currency). The cashier counts the
  actual cash and enters it; the difference is the counted amount minus
  the expected, and any non-zero difference requires a closing note
  explaining its reason. On closing, the Z report figures are frozen in
  the shift and do not change afterwards, and they appear in "Previous
  shifts" with the option to print them from the browser window.
- **What does not happen:** A matching close (zero difference) posts no
  journal entry. The frozen figures are not recalculated in the interface,
  so a later change to documents does not change a closed shift's report.

## 6. Cash difference at closing

- **Screen:** The same "Cash drawer shift" panel, when entering a counted
  amount that differs from the expected.
- **Permission:** `pos.shifts`, and the cash shortage and overage account
  set in the default accounts.
- **What happens:** Closing with a difference posts at the same moment a
  shortage/overage entry: a shortage debits the cash shortage and overage
  account and credits the cash box account, and an overage the reverse, by
  the difference amount with a description carrying the shift number and
  the closing note, so the cash box balance in the books matches the
  counted cash. The entry appears in the report as the "Cash
  shortage/overage entry".
- **What does not happen:** If posting is not possible — no account set, or
  a closed period — the whole closing is refused and the shift stays open;
  there is no frozen difference without an entry. A company with no
  account set can close only a matching shift until it sets one. A mistaken
  difference entry is not edited from the shift; correcting it is by an
  opposing manual journal entry written by the accountant.

## 7. Supervisor closing and the require-a-shift policy

- **Screen:** "Point of sale", the "Cash drawer shift" panel and the shift
  policy setting.
- **Permission:** `pos.shifts.manage` for supervisor closing and for
  changing the policy, with `pos.view` and `pos.checkout` to open the
  panel.
- **What happens:** If a cashier leaves without closing, a supervisor can
  count the cash and close their shift with a mandatory note explaining
  the reason; the closing runs its full path the same way (freezing the Z
  report and the difference entry if any), and the name of who opened the
  shift and who closed it stay recorded. Enabling "Require an open shift
  before a sale or cash refund" refuses sales and returns from any cash
  box with no open shift on it, for every cashier in the company.
- **What does not happen:** The policy is off by default, and it does not
  affect bank accounts because shifts are not opened on them. A sale that
  started before the policy was enabled may complete without a shift; the
  policy is organisational, not an accounting constraint.

## 8. Managing terminals

- **Screen:** "Point of sale", terminal management.
- **Permission:** `pos.view` to view within the user's branches, and
  `pos.terminals.manage` to create, edit, and deactivate.
- **What happens:** Each terminal has a name, a warehouse, an active cash
  box, and a status, and the system generates its code automatically. The
  terminal's branch is its warehouse's branch, and the cash box must be
  shared or belong to the same branch. A cash box has only one terminal,
  so a cash box is not linked to two terminals.
- **What does not happen:** Deactivating a terminal or moving its cash box
  is refused while the cash box has an open shift; the shift is closed
  first. There are no payment methods or printer per terminal, and no
  device registration; the terminal is an organisational record linking
  the warehouse to the cash box and branch, not a paired device.

## 9. Shift summary by terminal and cash box

- **Screen:** "Point of sale", the "Shift summary by branch and terminal"
  panel for a chosen period.
- **Permission:** `pos.view`, and viewing is limited to the user's
  branches.
- **What happens:** The summary groups the closed shifts in the period (up
  to 92 days) by terminal and cash box: their count, sales, returns, net,
  and differences, with the figures frozen at closing in the base currency.
  A shift's day is its closing day in the company's time zone.
- **What does not happen:** An open shift does not enter the summary
  because its figures are not frozen yet, and the interface calculates no
  figure itself.
