# Employee expenses

This guide describes the screen as it is in the system now.
For advances and petty cash see
[Employee advances and petty cash](employee-advances-en.md), and for leave
requests see [Leave requests](leave-requests-en.md).

Cycle summary: draft → send for review → approval → "Ready for payment" →
post the accrual → prepare the payment voucher. "Ready for payment" does
not mean the claim has been paid.

- **Screen:** "Employee expenses" in the side menu. The summary at the top
  covers the current page only, under the selected filters: how many
  drafts, how many in review, and how many ready for payment.
- **Permissions:** `employee_expenses.view` to view,
  `employee_expenses.submit` to create and send claims,
  `employee_expenses.review` to see all the company's claims, and
  `employee_expenses.fulfill` to post the accrual, prepare the payment
  voucher, and reverse the accrual. Choosing a cash box or bank when
  preparing the voucher also needs `cash_bank_accounts.view`.

## 1. Creating a claim

The "Claim draft" form appears for whoever holds both the submit and view
permissions. Write the claim purpose, then the expense items: for each
item the expense date, the merchant or provider, the expense description,
the cost center, and the amount, with an optional receipt reference. The
"Add item" button adds items up to twenty, and any item can be removed as
long as at least one remains.

- The company's base currency is applied automatically; there are no
  foreign-currency claims.
- The receipt reference is a number or short note only; the receipt image
  is not uploaded, and neither are sensitive files.
- A cost center is mandatory for every item, chosen from the active cost
  centers. If there are no active cost centers, saving is not possible
  until an accounting administrator configures them.
- The claim is for the account holder themselves: your account must be
  linked to an active employee record in the current company, or creation
  is refused.
- "Save draft" saves it with no accounting effect, and it appears in
  "My claims". The screen offers no button to edit or delete a draft.

## 2. Sending for review and approval

The "Send for review" button on a draft asks for confirmation first: once
sent, the claim's items are fixed as they are and you cannot edit them.
The status becomes "Awaiting approval" and the claim enters the approvals
inbox, where another user, not the person who submitted it, reviews it;
nobody approves their own claim. Deciding in the inbox needs
`approvals.decide`, and opening it needs `approvals.view`.

- Approval makes the claim "Ready for payment". Rejection returns it to
  "Draft", from where it can be sent again as it stands.
- Whoever holds the review permission can switch the view scope between
  "My claims" and "Company claims" — company claims is what they see
  first; without that permission you see only your own claims.
- The status filter offers: Draft, Awaiting approval, Ready for payment,
  Posted to accounts.

## 3. Posting the accrual

A claim that is "Ready for payment" has not been paid yet, and no payment
voucher or journal entry has been created for it. Whoever holds the
fulfill permission sees an "Accounting and payment" panel on a ready or
posted claim, showing the state of the accrual entry and the payment
voucher (or "Not created yet").

The "Post accrual" button, with the entry date: each item is debited to
the default employee expense account with its cost center, the total is
credited to employee reimbursements payable, and the status becomes
"Posted to accounts".

- The entry date cannot precede any item's expense date, and must fall in
  an open fiscal period.
- If the default account is not set, posting is refused until it is set in
  Chart of accounts → Default accounts. Posting is also refused if the
  company's base currency has changed since the claim was created.
- "Reverse accrual", with a reversal date, returns the claim to "Ready
  for payment", and reversal is blocked while the payment voucher is
  live; cancel or reverse the voucher first.

## 4. Preparing the payment voucher

On a posted claim, the "Prepare payment voucher" button: choose the
voucher date, the cash box or bank, the payment method, and the reference
number if there is one. A draft payment voucher is created in Payments,
to be reviewed and posted there; preparing the voucher alone does not pay
the money.

- Preparing the payment requires permission to view cash and bank
  accounts, to choose the cash box or bank; only active accounts and
  active payment methods are listed, and the reference number is
  mandatory when the chosen method requires one.
- The voucher date cannot precede the accrual entry date.
- If a live payment voucher already exists for the claim, preparing
  another is refused until the existing one is cancelled or reversed,
  and the panel shows that the voucher exists and is reviewed from
  Payments.
- Once the payment voucher is posted from its own screen, the money
  actually leaves, and the voucher's status and number appear in the
  claim's panel.

## A note on the screen text

The page description and the "Approved and ready for payment" text still
say that an approved claim remains ready for payment until the financial
integration policy is approved, while the screen itself now offers
posting the accrual and preparing the payment voucher, as in sections 3
and 4. Go by the buttons and statuses shown, not by that older text.
