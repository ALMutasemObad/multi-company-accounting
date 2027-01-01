# Point of Sale: The Cashier, Shift, Returns, and Terminals Guide

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

The cashier's day in brief: open the screen → start with the suggested
values or choose manually → search or scan the barcode → review the basket
→ take the cash and give the change → complete the sale → hand over the
receipt and press "New sale".

## 1. First opening: "Start selling"

- **Screen:** "Point of sale", the "Start selling" card on first opening,
  before the session is activated.
- **Permission:** `pos.view` to view, and `pos.checkout` to sell.
- **What happens:** The system suggests the first available sale terminal,
  warehouse, and cash payment, with the base currency, and shows each
  suggestion as a step: "Sale terminal", "Default warehouse", "Cash
  payment". Review the suggestions, then press "Start with the suggested
  values" to activate the session with them. You can change any choice
  from the lists before activating, and an earlier manual choice stays as
  it is; the suggestion does not replace it.
- **What does not happen:** The suggestion does not open a shift, start a
  sale, or post anything; it only pre-fills the choices. If a choice is
  missing — no active terminal, for example — the card says it needs a
  manual choice from the lists below, and does not invent a value.

## 2. Choosing the terminal and session context manually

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

## 3. One sale screen and the advanced options

- **Screen:** "Point of sale" after the session is activated.
- **Permission:** `pos.checkout`.
- **What happens:** The whole sale is on one screen: the item catalog and
  search beside the sale basket and the "Complete sale and receipt"
  button, with no moving between pages during the sale. What you do not
  need every time — the history, the shift, and returns — is in the
  "History, shift and returns" drawer; open it when needed, close it, and
  return to the basket as it was. The sale terminal and treasury settings
  and the shift policy, and each basket line's revenue account, tax, and
  discount details, are folded behind "Advanced options"; open them only
  when needed, and your choice, open or folded, is saved in this browser
  for your account.
- **What does not happen:** Folding the advanced options or closing the
  drawer changes no configured setting and does not touch the basket. The
  basket colour is only a status signal: grey when empty, green when it
  has lines, amber when there is a discount, and red in the returns form;
  the colours change neither prices nor the calculation. The buttons are
  large for touch (at least 44 pixels).

## 4. Selling: search, barcode, and basket

- **Screen:** "Point of sale", the sales catalog and the sale basket.
- **Permission:** `pos.checkout`, and catalog viewing for search.
- **What happens:** Search by item name or code, then add it to the basket,
  or scan the barcode with a reader that acts as a keyboard (USB or
  Bluetooth) and the item is added straight to the basket with no click,
  even if the cursor is not in the search field. Adjust each line's
  quantity with the increase and decrease buttons, and delete the line if
  it is wrong. The total shown in the basket is the "Subtotal before
  tax".
- **What does not happen:** The subtotal before tax is not the final
  amount to collect; the server calculates the tax and the total at
  checkout. A phone camera is not a barcode reader at this stage. Adding
  an item to the basket deducts no stock and posts no entry; that happens
  only when the sale is completed.

## 5. Cash payment, quick amounts, and change

- **Screen:** "Point of sale", the "Cash payment" section beside the
  basket, then the "Complete sale and receipt" button.
- **Permission:** `pos.checkout`.
- **What happens:** Press a quick amount — the "Exact amount" or the
  nearest amount covering the total from the denominations shown — or
  type the "Amount received from customer" yourself. "Change for
  customer" appears in large type for you to give back, or "Still owed by
  customer" if what was received is less than the total. Then complete
  the sale with the button or the payment shortcut `Ctrl+Enter`
  (`Cmd+Enter` on a Mac).
- **What does not happen:** Important note: the quick amounts and the
  change are calculated from the displayed subtotal before tax, and the
  server calculates the final total at checkout, so the final change may
  differ if there is tax; check the receipt total before giving the
  change. The amount received is a display aid only: it is not sent to
  the server and does not prevent completing the sale.

## 6. The receipt and a new sale

- **Screen:** "Point of sale", the simplified receipt after the sale is
  completed.
- **Permission:** `pos.checkout`.
- **What happens:** After completion, a simplified receipt appears with
  the sale summary and its final total from the server. Review it and
  hand it to the customer, then press "New sale" once: the basket is
  emptied and the screen is ready for the next customer without setting
  up the session again.
- **What does not happen:** "New sale" does not cancel or change the
  completed sale; correcting a completed sale is done with a return (step
  8). If "Sale outcome is uncertain" appears, do not create a replacement
  sale: the basket is saved and locked, and use the same retry to check,
  because the sale may already have completed.

## 7. Keyboard shortcuts

- **Screen:** "Point of sale"; the "Keyboard shortcuts" button shows the
  same list inside the screen.
- **Permission:** `pos.checkout`.

| Key | Action |
| --- | --- |
| `F2` | Focus the item search |
| `F9` | Complete sale and receipt |
| `Ctrl+Enter` / `Cmd+Enter` | Complete sale and receipt as well |
| `Esc` | Close the open window |
| `+` | Increase the selected basket line's quantity by one |
| `-` | Decrease the selected line's quantity by one |
| `Delete` | Delete the selected line from the basket |
| `؟` or `?` | Open the shortcuts list |
| Barcode scan | Adds the item straight to the basket, no click needed |

- **What happens:** The selected basket line is the target of the quantity
  and delete shortcuts; select the line first, then use `+`, `-`, or
  `Delete`.
- **What does not happen:** The shortcuts do not work while typing in a
  field (search, amount, or note), so they conflict neither with your
  input nor with the browser shortcuts. While a window is open, only
  `Esc` works, to close it.

## 8. Returns

- **Screen:** "Point of sale", the "History, shift and returns" drawer,
  then the returns panel on an earlier point of sale sale. The returns
  form is red so it is not confused with selling.
- **Permission:** `pos.returns`.
- **What happens:** Choose the original sale from the history, then the
  return quantities for each line, provided the total returned from a
  line — across all returns — does not exceed what was sold from it. The
  whole operation is done at once: a credit note with the original sale
  lines and prices and the discount spread proportionally over the
  quantity, a cash refund voucher to the customer from the cash box or
  bank, inventory returned, and the customer's balance brought back to
  zero. The net effect: revenue and tax debited, the cash box credited,
  inventory back at its cost, and the customer's statement stays
  balanced.
- **What does not happen:** There is no return without an original point
  of sale sale, and the return is in the base currency only. There is no
  reversal of the refund voucher; a mistaken return is corrected with a
  new sale. The tax rate used is the line's current rate, as in an
  ordinary credit note.

## 9. Error messages and the fix button

- **Screen:** "Point of sale", the error message when a setting is missing
  or completion is refused.
- **Permission:** According to the missing setting; some fixes are for an
  authorised administrator.
- **What happens:** The message says what is missing in plain language,
  with a fix button that opens its place directly: "Open warehouse
  setup", "Open payment method setup", "Open cash and bank account
  setup", "Open fiscal periods", "Open currency setup", "Open POS
  terminal setup", "Open the cash drawer shift", or "Open default
  accounts". If there is no active POS terminal yet, the message says you
  can choose the warehouse and cash box manually or add a terminal first.
  Fix it, then try again; your basket remains.
- **What does not happen:** If the fix is in an authorised administrator's
  hands, the message says so explicitly: ask them to fix it, then try
  again, and do not work around the message by creating a replacement
  sale. The server refusing to complete the sale means the sale did not
  complete; review the message and correct what is missing.

## 10. Opening a cash drawer shift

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

## 11. Selling and returning during a shift

- **Screen:** "Point of sale", the sale basket and the returns panel.
- **Permission:** `pos.checkout` to sell, and `pos.returns` for a return.
- **What happens:** A sale or return on a cash box with an open shift in the
  same cashier's name is linked to the shift, so it enters its report
  figures. If the open shift is in another cashier's name, the sale and
  the refund from this cash box are refused until that cashier or a
  supervisor closes it. A cash box with no shift works with the usual
  behaviour unless the company enables requiring a shift (step 14).
- **What does not happen:** The link to the shift does not change the sale
  or return entry itself; it is a link for tracking and closing only.

## 12. Closing the shift and the Z report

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

## 13. Cash difference at closing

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

## 14. Supervisor closing and the require-a-shift policy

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

## 15. Managing terminals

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

## 16. Shift summary by terminal and cash box

- **Screen:** "Point of sale", the shift summary for a chosen period.
- **Permission:** `pos.view`, and viewing is limited to the user's
  branches.
- **What happens:** The summary groups the closed shifts in the period (up
  to 92 days) by terminal and cash box: their count, sales, returns, net,
  and differences, with the figures frozen at closing in the base currency.
  A shift's day is its closing day in the company's time zone.
- **What does not happen:** An open shift does not enter the summary
  because its figures are not frozen yet, and the interface calculates no
  figure itself.
