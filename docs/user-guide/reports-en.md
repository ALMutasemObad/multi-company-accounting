# Reports, Export, and Printing

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

## 1. Where report figures come from and their scope

- **Screen:** "Financial reports".
- **Permission:** A view permission specific to each report, as in the
  following steps; there is no single permission that opens every report.
- **What happens:** All figures are derived directly from the posted and
  reversed entries in the selected company, within the chosen period and
  filters. Whoever is limited to certain branches sees only their branches'
  movement, and requesting a branch outside their scope is refused.
  Changing the period or a filter recalculates the report from the books at
  display time.
- **What does not happen:** Drafts and cancelled documents enter no
  financial report. The report posts and changes nothing, and opening it
  closes no period and freezes no figures; today's figure may change
  tomorrow if a new entry dated inside the period is posted.

## 2. Trial balance, journal report, and account statement

- **Screen:** "Financial reports", the trial balance, journal report, and
  account statement tabs.
- **Permission:** `reports.trial_balance.view` for the trial balance,
  `reports.journal.view` for the journal report, and
  `reports.ledger.view` for the account statement.
- **What happens:** The trial balance shows total debit and credit movement
  and each account's balance within the period, with an option to show zero
  balances. The journal report shows posted and reversed entries ordered
  newest first, with filters for type, account, and document number or
  description, with balanced totals for each entry. The account statement
  for one account shows its opening balance, its movement, and its closing
  balance within the period.
- **What does not happen:** Clicking in these reports edits no entry;
  correcting any figure is from its original document or with a manual
  journal, then it is reflected in the report.

## 3. Financial position and income statement

- **Screen:** "Financial reports", the financial position and income
  statement tabs.
- **Permission:** `reports.financial_position.view` for the financial
  position, and `reports.income_statement.view` for the income statement.
- **What happens:** The financial position as at a chosen date: assets,
  liabilities, equity, and unclosed earnings, showing the accounting
  equation's balance or its difference if any. The income statement for a
  chosen period: revenue, expenses, and net profit or loss. Both accept a
  comparison with an earlier period or date showing the current balance,
  the comparison balance, the change, and its relative value.
- **What does not happen:** Unclosed earnings in the financial position are
  not a distribution and not a partner balance; carrying the year's result
  to retained earnings happens at year closing only. Comparison does not
  change either period's figures.

## 4. Cash flow, tax summary, and cost centers

- **Screen:** "Financial reports", the cash flow, tax summary, and cost
  center activity tabs.
- **Permission:** `reports.cash_flow.view` for cash flow and its
  classifications, `reports.cash_flow.manage` to edit an account's
  classification, `reports.tax_summary.view` for the tax summary, and
  `reports.cost_centers.view` for cost centers.
- **What happens:** Cash flow by the indirect method for a chosen period,
  and each account's classification in its activities is editable from its
  classifications screen and is reflected in the report. The tax summary
  gathers output tax, input tax, and their net from the posted documents
  in the period. The cost center report gathers debit and credit movement
  for each center within the period.
- **What does not happen:** Editing a cash flow classification changes no
  entry or balance; it is a display classification only. The tax summary
  is an internal report from the books, not a filed return, and it sends
  nothing to any authority.

## 5. Exporting reports

- **Screen:** The export buttons in each report inside "Financial reports".
- **Permission:** An export permission separate from viewing:
  `reports.financial_statements.export` for the trial balance, financial
  position, income statement, cash flow, and tax summary,
  `reports.journal.export` for the journal report,
  `reports.ledger.export` for the account statement, and
  `reports.cost_centers.export` for cost centers.
- **What happens:** The report is downloaded with the same displayed period
  and filters: CSV, Excel, or PDF for most reports, and CSV for the journal
  report. The file carries the report name and its period, and the PDF
  carries the company name, the report title, and its period. Every export
  is recorded in the audit log with the report name, its format, and its
  criteria.
- **What does not happen:** Whoever holds viewing alone cannot export. The
  downloaded file is a snapshot at export time; it does not update if
  entries are posted after it, and no change you make to it returns to the
  system.

## 6. Printing documents

- **Screen:** Printing the document from its screen: a sales invoice, a
  purchase invoice, a receipt voucher, a payment voucher, a manual journal.
- **Permission:** A print permission specific to each kind:
  `sales_invoices.print`, `purchase_invoices.print`, `receipts.print`,
  `payments.print`, and `manual_journals.print`.
- **What happens:** A PDF copy is downloaded from the document snapshot
  archived at its posting time, so it matches what was actually posted.
  Each printing increases the document's print counter and is recorded in
  the audit log with its number and time.
- **What does not happen:** Printing does not post the document again or
  edit it, and changing a customer or account name after posting does not
  change the printed copy. A document that was not posted has no archived
  copy by this path.

## 7. Browser printing and operational reports

- **Screen:** The quotations, purchase orders, purchase requests, delivery
  notes, payslips, and shift Z report screens, and the operational reports
  center such as inventory count reports.
- **Permission:** The original screen's own view permission; the inventory
  count report and its PDF with `inventory_counts.manage`.
- **What happens:** These screens print from the browser print window with
  the data displayed at that moment, and the inventory count report
  downloads a PDF prepared from the count session. The Z report figures are
  frozen from shift closing, as in the point of sale guide.
- **What does not happen:** Browser printing creates no archived copy, no
  print counter, and no audit log like printing posted documents; if the
  data changes after it, the next print differs.
