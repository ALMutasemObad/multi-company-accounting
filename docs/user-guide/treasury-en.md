# Treasury: Internal Transfers, Postdated Cheques, and Bank Statement Reconciliation

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

## 1. Internal transfer between cash boxes and banks

- **Screen:** "Treasury Management", Internal Transfers tab.
- **Permission:** `cash_transfers.view` to view, `cash_transfers.manage` to
  create, edit, and cancel, and `cash_transfers.post` to post and reverse.
- **What happens:** A transfer is created in draft status between two
  different active cash boxes or banks of the same company, in a single
  currency, with an amount and an exchange rate to the base currency. The
  draft can be edited, and cancelling it does not change the ledger. On
  posting, a single journal entry with two lines is created: a debit to the
  recipient's account and a credit to the sender's account, each with its
  branch, and it appears in the journal report, the general ledger, and the
  account statement, and bank reconciliation picks it up automatically
  because it is a ledger line on the bank account. Reversing a posted
  transfer creates a reversing entry and does not delete the original.
- **What does not happen:** There are no transfer fees inside the document;
  fees are recorded as a separate expense or journal entry. There is no
  transfer between two different currencies in a single document, and no
  print template for the transfer voucher. A transfer created by clearing a
  cheque (the next step) is not reversed from this screen, so that the
  cheque does not remain "cleared" without a journal entry.

## 2. Preparing the cheques account

- **Screen:** "Treasury Management", Cash Boxes and Banks tab, editing a
  cash account.
- **Permission:** `cash_bank_accounts.view` to view, and
  `cash_bank_accounts.manage` to edit.
- **What happens:** Enabling the "Holds cheques" flag on a cash box or bank
  makes it the "Cheques under collection" or "Cheques under payment"
  account on which postdated cheque vouchers are recorded.
- **What does not happen:** No new account type and no journal entry are
  created when the flag is set. The flag cannot be removed from an account
  that has open cheques.

## 3. Recording an incoming or outgoing postdated cheque

- **Screen:** First a receipt voucher (for incoming) or a payment voucher
  (for outgoing) on the cheques account, from the "Receipt Vouchers" and
  "Payment Vouchers" screens, then "Treasury Management", Cheques tab.
- **Permission:** `cheques.view` to view, and `cheques.manage` to record,
  edit, deposit, and return. The receipt or payment voucher itself uses its
  own permissions (`receipts.*` or `payments.*`).
- **What happens:** The cheque is linked to a single voucher: an incoming
  cheque to a receipt voucher only and an outgoing cheque to a payment
  voucher only, and it takes the currency, rate, amount, and holding
  account from the voucher, together with the cheque number and its due
  date. The cheque status starts as "Pending" (PENDING). A posted voucher
  on the cheques account settles the customer's or supplier's balance as
  usual, without the amount appearing in the bank balance before the cheque
  is actually paid.
- **What does not happen:** Recording the cheque alone does not post an
  additional journal entry and does not move the bank balance, and a cheque
  is recorded only on an account flagged "Holds cheques".

## 4. Depositing and clearing an incoming cheque

- **Screen:** "Treasury Management", Cheques tab, cheque actions.
- **Permission:** `cheques.manage` to deposit, and `cheques.post` to clear
  because it posts a journal entry.
- **What happens:** Depositing (incoming only) moves the status to
  "Deposited" (DEPOSITED) and saves the bank into which it was deposited.
  Clearing moves the status to "Cleared" (CLEARED) and posts at the same
  moment an internal transfer at the cheque's own rate: for an incoming
  cheque from the cheques account to the bank, and for an outgoing cheque
  from the bank to the cheques account, so the cheques account is emptied
  in the base currency as well. Clearing requires the linked voucher to be
  posted.
- **What does not happen:** Depositing does not post a journal entry and
  the amount does not appear in the bank; the effect is at clearing only.
  No exchange-rate difference arises between the voucher date and the
  clearing date because clearing uses the cheque's own rate. There is no
  printing of outgoing cheques from the system.

## 5. Returning a cheque

- **Screen:** "Treasury Management", Cheques tab, return action.
- **Permission:** `cheques.manage`, and reversing or cancelling the voucher
  uses the voucher's own permissions.
- **What happens:** The cheque is marked "Returned" (RETURNED) with the
  reason, from any open status. Before that, the linked receipt or payment
  voucher must be reversed or cancelled, so the customer's or supplier's
  balance returns to what it was before the voucher.
- **What does not happen:** The return itself does not post a journal entry
  and does not restore the balance; reversing the voucher is what does
  that, which is why the return is refused while the voucher is still
  alive. Bank return fees and re-presenting the cheque are recorded with a
  payment voucher and a new cheque.

## 6. Bank statement reconciliation: import

- **Screen:** "Treasury Management", Bank Reconciliation tab.
- **Permission:** `bank_reconciliation.view` to view, and
  `bank_reconciliation.import` to preview and import.
- **What happens:** You preview the bank statement file (CSV or CAMT.053)
  before saving, and the preview saves nothing. Confirming the import saves
  the statement lines, its period, its currency, and its balance summary
  for a single bank account, and prevents importing the same file twice for
  the same account. The raw file is not saved, and only the last four
  masked digits of the account number are shown.
- **What does not happen:** Importing does not create journal entries and
  does not change the bank balance in the books.

## 7. Reconciliation session and suggestions

- **Screen:** Bank Reconciliation tab, reconciliation sessions.
- **Permission:** `bank_reconciliation.import` to create the session, and
  `bank_reconciliation.review` to generate and approve suggestions, link
  manually, unlink, and classify.
- **What happens:** One session is created for each imported statement,
  with a scope matching the full statement period. Generating suggestions
  compares the statement lines with posted bank account movements only: a
  match of reference, amount, and currency is a strong suggestion, a match
  of amount and currency within a date window is a suggestion that needs
  explicit approval, and ambiguity leaves the line without a suggestion.
  There is no tolerance for amount differences and no automatic approval.
  Approving links the bank line to the book movement, manual linking is
  available for what was not suggested, and unlinking requires a reason and
  keeps the historical record. An unmatched line is classified as: a
  pending movement, a bank fee, bank interest, a bank error, or needing an
  accounting document.
- **What does not happen:** Reconciliation does not write any journal
  entry. If a line reveals a fee, interest, or a missing movement that
  needs an accounting effect, the document is created from its usual
  screens (a receipt voucher, a payment voucher, or a journal entry) and
  posted there, then the suggestion is regenerated or linked manually.

## 8. Closing a reconciliation session

- **Screen:** Reconciliation session details, Close button.
- **Permission:** `bank_reconciliation.close`, which is separate; whoever
  holds import and review does not automatically hold closing.
- **What happens:** The session is closed if all lines are resolved and the
  difference between the bank balance and the book balance is zero, or if
  an approved explanation for a non-zero difference has been saved. The
  approve, link, unlink, classify, and close commands are recorded in the
  audit log.
- **What does not happen:** Closing does not post an adjusting entry and
  does not change balances; an unexplained difference remains visible and
  the session is not closed over it silently.
