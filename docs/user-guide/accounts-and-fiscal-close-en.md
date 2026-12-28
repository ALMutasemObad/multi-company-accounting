# Chart of Accounts and Closing the Fiscal Period and Year

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

## 1. Chart of accounts structure

- **Screen:** "Chart of accounts".
- **Permission:** `accounts.view` to view and search.
- **What happens:** Accounts are a tree: a grouping parent account and its
  children under it, up to twenty levels. Each account has a code unique
  in the company, an Arabic name, an optional English name, and a type
  determining its classification (assets, liabilities, equity, revenue,
  expenses). An account is either a grouping account that sums its
  children, or a postable account on which entries are written, and it is
  not both if it has children. Search is by code or name, and filtering by
  parent, activity, postability, and classification.
- **What does not happen:** There is no posting to a grouping or
  deactivated account on any screen; entries and documents accept only an
  active postable account.

## 2. Creating and editing an account

- **Screen:** "Chart of accounts", a new account or editing an account.
- **Permission:** `accounts.create` to create, and `accounts.update` to
  edit.
- **What happens:** The account is created with its code, type, and parent
  if any; the parent must be active and a grouping account. Editing covers
  the code, name, type, parent, and postability, and whatever creates a
  cycle in the tree (an account as parent of itself or of one of its
  ancestors), exceeds twenty levels, or makes an account with children
  postable is refused. If another user edited the account while you were
  working, saving is refused for a version conflict.
- **What does not happen:** The code does not repeat within the same
  company. Changing an account's name or code does not change the entries
  posted to it or the archived print copies; it is a change in the chart
  that appears in the current display.

## 3. The default chart template

- **Screen:** "Chart of accounts", applying the default template.
- **Permission:** `accounts.template.apply` to apply, and `accounts.view`
  to view its status.
- **What happens:** A ready-made chart of accounts template is applied to
  the company: it creates the missing accounts and links the existing
  ones, shows a summary of what was created, what was linked, and what
  already existed, and the application is recorded in the audit log.
- **What does not happen:** Applying does not delete an existing account,
  change balances, or post entries. An existing code conflicting in
  meaning stops the application instead of writing over it.

## 4. Deactivating and deleting an account

- **Screen:** "Chart of accounts", account actions with a reason.
- **Permission:** `accounts.deactivate` to deactivate, and
  `accounts.delete` to delete.
- **What happens:** Deactivating makes the account inactive, so it
  disappears from new posting choices and stays visible in the chart with
  its status. Deactivating an account with active children, or an account
  used in entries, default account links, or documents, is refused.
  Deletion is for an account that was never used and has no children, with
  a reason recorded in both cases.
- **What does not happen:** An account with movement is neither deactivated
  nor deleted; it stays active with its history and balances in reports,
  and the system does not move its movement to another account or zero its
  balance.

## 5. Cost centers

- **Screen:** "Chart of accounts", cost centers.
- **Permission:** `cost_centers.manage` to view, create, edit, and
  deactivate.
- **What happens:** Cost centers are a tree independent of accounts,
  linked optionally to entry and document lines to analyse movement in the
  cost center report. A deactivated center accepts no new link.
- **What does not happen:** A cost center is not an account and does not
  change the balance of any entry; it is an analysis dimension only, and
  movement without a center stays accounting-correct.

## 6. The fiscal year and its periods

- **Screen:** "Fiscal periods".
- **Permission:** `fiscal_periods.view` to view, and
  `fiscal_periods.manage` to create and edit.
- **What happens:** A fiscal year is created with its dates and its
  numbered periods inside it; periods do not overlap and do not go outside
  the year. Each period is open, closed, or reopened. Editing dates is
  possible as long as the year is open and not yet used in documents or
  numbering sequences; after first use the dates are locked.
- **What does not happen:** Creating a year or a period posts nothing and
  moves no balances; it is a time frame documents link to. There are no
  two overlapping periods in the same company.

## 7. Close-readiness check

- **Screen:** "Fiscal periods", period details and the closing checklist.
- **Permission:** `fiscal_periods.view` to view readiness, and
  `fiscal_periods.close` to start and refresh the closing cycle.
- **What happens:** The system checks and shows the result of each item:
  earlier periods are closed, there are no draft documents in the period,
  the ledger is balanced with no posted document missing lines or with
  debit differing from credit, receivables and payables are sound, there
  are no open bank reconciliation sessions in the period, inventory is
  ready (no negative or unvalued balances and no movements without cost),
  exchange rates for the currencies used are available, and in the
  year-end period: the retained earnings account is set in the default
  accounts. Each blocking item appears with its count until it is handled
  on its original screen, then the check is refreshed.
- **What does not happen:** The check is read-only; it posts, corrects, and
  closes nothing by itself, and an item passing today may become blocking
  again if a new draft is created before closing.

## 8. The closing cycle and its approval

- **Screen:** Period details, starting the closing cycle, then requesting
  approval from the approvals inbox.
- **Permission:** `fiscal_periods.close` to start, refresh, and return the
  cycle, and approving it with the usual approvals permissions.
- **What happens:** Starting the cycle saves a snapshot of the checklist.
  When every item is ready, approval is requested with a closing pack
  summarising the period and the year-to-date result; approval verifies
  that the check and the pack have not changed since the request, and if
  they changed it is refused and a refresh and a new request are required.
  Rejecting the approval or returning the cycle sends it back to
  preparation with a recorded reason, and the period stays open.
- **What does not happen:** Requesting approval does not close the period,
  and approval alone does not post a closing entry; the actual closing is
  a next step after approval. There is one running cycle for the period at
  a time.

## 9. Closing the period

- **Screen:** Period details after the cycle is approved, the close action.
- **Permission:** `fiscal_periods.close`.
- **What happens:** The period is closed and who closed it and when are
  recorded. After closing, documents and entries dated inside it are
  refused on every screen, and its reports stay viewable and exportable as
  they are. Closing is in order: a period is not closed while an earlier
  one is open, and it is not closed with drafts in it.
- **What does not happen:** Closing an ordinary period (not year-end) posts
  no entry and does not zero revenue and expense accounts; it is only a
  writing block. Account balances stay cumulative across periods.

## 10. Closing the year and carrying the result

- **Screen:** Year-end period details, closing after approval.
- **Permission:** `fiscal_periods.close`, and the retained earnings
  account set beforehand in the default accounts.
- **What happens:** Closing the last period of the year posts a year-close
  document dated at year-end: it zeroes the revenue and expense account
  balances for the whole year and carries the net result — profit or loss
  — to the retained earnings account, in the base currency. After that the
  year becomes closed when all its periods are closed. Asset, liability,
  and equity accounts carry their balances to the next year as they are,
  with no separate opening entry.
- **What does not happen:** There is no closing document if the result
  balances are already zero. Closing does not distribute profits and does
  not create a partner balance; distribution is a separate decision and
  document. If the retained earnings account is not set or not eligible,
  year-end closing stops at the readiness check.

## 11. Reopening a closed period

- **Screen:** Closed period details, the reopen action with a reason.
- **Permission:** `fiscal_periods.reopen`, which is separate from the
  closing permission.
- **What happens:** The period returns to "reopened" status with who
  reopened it, when, and the reason recorded, and the year returns to open
  if it was closed, so corrections dated inside it can be recorded and it
  can then be closed again with a new cycle, check, and approval. If it is
  a year-end period with a posted closing document, reopening reverses
  that document automatically at the period-end date, so revenue and
  expense balances return to what they were before closing, and the
  original document and its reversal stay visible in the journal report.
- **What does not happen:** Reopening is in reverse order: a period is not
  reopened while a later one is closed; the most recent is reopened first.
  Reopening does not delete the previous closing cycle or its snapshots;
  the next closing is a new cycle with the next number.
