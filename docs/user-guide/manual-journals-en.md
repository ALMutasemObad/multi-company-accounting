# Manual Journals: Creating, Posting, Cancelling, and Reversing

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

## 1. Creating a manual journal draft

- **Screen:** "Manual journals", a new journal.
- **Permission:** `manual_journals.create` to create, and
  `manual_journals.view` to view the list and details.
- **What happens:** A draft (DRAFT) is created with a system-generated
  document number, linked to an open fiscal period, with a document date,
  a description, and one or more journal entries, each entry with its
  lines. The document date and the entry dates must fall inside the chosen
  period. The draft appears in no report and does not affect balances.
- **What does not happen:** There is no creation in a closed period, and no
  date outside the period. The document number is not entered manually and
  is not changed after creation.

## 2. Entry lines and balance

- **Screen:** The manual journal editor, the lines of each entry.
- **Permission:** `manual_journals.create` or `manual_journals.update`
  while it is a draft.
- **What happens:** Each line has an active postable account, one positive
  amount either debit or credit, an optional description, an optional
  active cost center, and an optional customer or supplier, not both
  together. Each line has a currency enabled for the company and a positive
  exchange rate, and a base-currency line's rate is necessarily one; the
  base-currency amounts are calculated from the rate. On posting, total
  debits and total credits in the base currency must be equal in each
  entry, otherwise the whole posting is refused.
- **What does not happen:** There is no line with two amounts, no amount,
  or a negative amount, and no posting to a grouping or deactivated
  account. Saving the draft does not enforce balance; the decisive check is
  at posting, so an unbalanced draft stays a draft and does not enter the
  books.

## 3. Editing the draft

- **Screen:** "Manual journals", opening a draft and editing it.
- **Permission:** `manual_journals.update`.
- **What happens:** The period, date, description, and lines are edited as
  long as the draft is a draft, the period is open, and the dates are
  inside it. If another user edited the draft while you were working,
  saving is refused for a version conflict, so the latest version is read
  again before saving once more.
- **What does not happen:** A posted, cancelled, or reversed journal is not
  edited from this screen at all; correcting a posted one is by reversing
  it, then a new journal.

## 4. Posting the journal

- **Screen:** Manual journal details, the post button.
- **Permission:** `manual_journals.post`.
- **What happens:** The journal moves to posted (POSTED) and enters the
  journal report, the general ledger, account statements, and the
  financial reports from its entry dates. Who posted it and the posting
  time are recorded, and an archived print copy of the document as posted
  is saved.
- **What does not happen:** Posting does not accept a period that was
  closed after the draft was created, nor an unbalanced entry. Resending
  the same posting request does not post the journal twice.

## 5. Separating the creator from the poster

- **Screen:** Company settings, the manual journal posting control; its
  effect appears on the "Manual journals" screen at posting.
- **Permission:** Changing the setting with the company settings
  permission, and posting itself with `manual_journals.post`.
- **What happens:** If the company enables the control, whoever created the
  draft cannot post it themselves; another user holding the posting
  permission posts it. If the control is off, the creator can post if they
  hold the permission.
- **What does not happen:** The control does not stop the creator from
  editing or cancelling their draft, and it creates no approval request
  and no notification; it is a direct refusal at the posting attempt only.

## 6. Cancelling the draft

- **Screen:** Manual journal details, the cancel action with a reason.
- **Permission:** `manual_journals.cancel`.
- **What happens:** The draft moves to cancelled (CANCELLED) with the
  reason recorded in the audit log, and it stays visible in the list with
  its status.
- **What does not happen:** Cancellation is for drafts only; a posted
  journal is not cancelled and not deleted, and its path is reversal.
  Cancellation does not free the document number for reuse.

## 7. Reversing a posted journal

- **Screen:** Posted journal details, the reverse action with a reversal
  date and a reason.
- **Permission:** `manual_journals.reverse`.
- **What happens:** A new reversing document is created with its own number
  and entries with debit and credit swapped, with a description referring
  to the original journal number and the reversal reason, and the original
  becomes reversed (REVERSED), linked to the reversing document. The
  reversal date determines the period in which the opposing effect
  appears, and it must be open.
- **What does not happen:** Reversal does not delete the original or edit
  it; both journals stay visible in the journal report and account
  statements and their effects offset each other. A reversed journal is
  not reversed a second time, and a draft or cancelled one is not
  reversed.

## 8. Recurring journals

- **Screen:** "Manual journals", the "Recurring journals" panel.
- **Permission:** `recurring_journals.view` to view, and
  `recurring_journals.manage` to create, edit, and generate; generating a
  draft also needs `manual_journals.create`.
- **What happens:** The template is for journals that recur monthly,
  quarterly, or yearly, such as rent and depreciation, with balanced lines
  and a start date and an optional end date. When the due date arrives, a
  manual journal draft dated on the due date is generated from the
  template, then it is reviewed and posted from "Manual journals" as
  usual, and the next due date advances. Each due date is calculated from
  the start date, so a template starting at month-end stays at month-end.
  The template is paused and resumed, and ending it is final and is not
  resumed after.
- **What does not happen:** The template itself writes nothing in the
  books, and generation does not post; the generated draft is subject to
  the posting checks and creator/poster separation like any draft. There
  is no automatic background generation; generation is a manual action
  when due.

## 9. Searching, filtering, and printing

- **Screen:** "Manual journals", the list and its filters; printing the
  journal from its details.
- **Permission:** `manual_journals.view` to search, and
  `manual_journals.print` to download a PDF copy.
- **What happens:** The list is filtered by status (draft, posted,
  cancelled, reversed) and by date range, within the user's branches.
  Printing a posted journal downloads a PDF from the copy archived at
  posting time, and each download is recorded in the audit log with a
  print counter.
- **What does not happen:** Printing does not change the journal or post it
  again, and the printed copy is not affected by later changes to
  reference data such as the account name.
