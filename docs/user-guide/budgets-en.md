# Budgets: Creation, Approval, and Actual Versus Budget

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

The budget here is an operating budget for the income statement: expected
amounts for revenue and expense accounts for each period of the fiscal
year, in the company's base currency only. It is not a balance sheet budget
and not a cash flow budget.

## 1. Creating the budget

- **Screen:** "Fiscal Periods", Budgets tab.
- **Permission:** `budgets.view` to view, and `budgets.manage` to create,
  edit, and delete a draft.
- **What happens:** A budget is created in draft status (DRAFT) for a
  fiscal year, with a name unique within that year, and for a specific
  branch or for the whole company if the branch is left empty. A user
  restricted to branches sees and edits only the budgets of their branches,
  and does not see the whole-company budget because its actuals include
  branches outside their scope.
- **What does not happen:** Creating the budget does not create a document
  or a journal entry, does not reserve an amount, and does not prevent any
  later spending.

## 2. Entering budget amounts

- **Screen:** Draft budget details, the accounts and periods grid.
- **Permission:** `budgets.manage`.
- **What happens:** Amounts are entered for each postable revenue or expense
  account and for each period. The amount is the expected movement in the
  account's natural direction: a credit for revenue and a debit for
  expense, and it is zero or positive. Saving replaces all lines at once,
  and zero lines are not saved. There is a tool on the same screen to
  distribute an annual amount across the periods before saving.
- **What does not happen:** Asset, liability, and equity accounts are not
  accepted, nor foreign currencies, nor a budget for cost centers or
  projects. Editing is allowed in draft only.

## 3. Approving the budget and reopening it

- **Screen:** Budget details, the Approve and Reopen buttons.
- **Permission:** `budgets.approve` for both approval and reopening, which
  is separate from the create and edit permission.
- **What happens:** Approval locks the budget (APPROVED) so its lines
  cannot be edited. More than one approved budget may exist for the same
  year, such as a budget for each branch or a conservative scenario and an
  optimistic one, and the report is requested for a specific budget.
  Reopening requires a written reason and returns the budget to an editable
  draft. Creation, editing, approval, reopening, and deletion are all
  recorded in the audit log.
- **What does not happen:** Approval does not post a journal entry and does
  not turn the budget into a financial commitment, and reopening does not
  touch any posted actual movement.

## 4. Actual versus budget report

- **Screen:** Budget details, Actual Versus Budget section, with a choice
  of the period up to whose end the report is calculated.
- **Permission:** `budgets.view`.
- **What happens:** Actuals are collected from posted journal entries from
  the start of the first period to the end of the chosen period, for each
  revenue or expense account that has a budget or a movement. For each
  account it shows: the budget, the actual, the variance (actual minus
  budget), the variance percentage, and whether the variance is in the
  company's favor (revenue above budget or expense below it), with a
  breakdown for each period, and totals for revenue, expenses, and net
  income. A branch budget is compared with that branch's movements only,
  and a whole-company budget with the company's movements.
- **What does not happen:** The report is read-only; it does not edit the
  budget or the journal entries, does not alert automatically when the
  budget is exceeded, and does not prevent posting an expense that exceeded
  it.

## 5. Exporting the report

- **Screen:** Actual Versus Budget section, the export buttons beside the
  report.
- **Permission:** `budgets.view`, the same view permission.
- **What happens:** The report is downloaded in CSV, XLSX, or PDF format
  with the same budget and chosen period as on screen and the same figures
  shown.
- **What does not happen:** Exporting does not change the budget and does
  not post anything, and it does not include periods after the chosen
  period.
