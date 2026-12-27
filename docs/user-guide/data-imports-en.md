# Bulk Import Center: From Template to Approval

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

The screen is one: "Import center" in the "Administration and settings"
group, titled "Bulk import center". It contains a "New import batch" panel, a
"Preview result" panel, and a "Batch history" panel below them. The four
kinds: "Customers", "Suppliers", "Sales invoices", and "Purchase invoices",
and the two formats Excel (.xlsx) and CSV in UTF-8 encoding. The path is
always: official template → fill in → check and preview → approval, and
imported invoices are created as drafts only.

## 1. Choosing the data kind and downloading the template

- **Screen:** The "New import batch" panel, the "Data kind" and "File format"
  lists, and the "Download template" button at the top of the screen.
- **Permission:** `data_imports.view` to open the screen, with it the create
  permission of the chosen kind for previewing and downloading its template:
  `customers.manage` for customers, `suppliers.manage` for suppliers,
  `sales_invoices.create` for sales invoices, and
  `purchase_invoices.create` for purchase invoices. A kind whose permission
  you do not hold appears disabled in the list with a no-permission notice.
- **What happens:** "Download template" downloads a file in the chosen format
  containing the official column heading row and one example row. The columns
  differ by kind: for customers and suppliers only the Arabic name is
  required; a row with an empty receivables or payables account code gets the
  company default account, and the rest of the party and address data are
  optional, and for invoices each item line shares one
  invoice key gathering the lines of the same invoice, with the date, due
  date, customer or supplier code, currency, exchange rate, and the item
  data and its account.
- **What does not happen:** The template carries none of your company's
  current data; the example row is for illustration and must be replaced with
  your data before uploading, otherwise it is imported as an example.
  Changing or deleting the columns or adding an unknown column makes the
  preview refuse the file with a column error.

## 2. Filling in the file and its limits

- **Screen:** Outside the system, in the template file itself.
- **Permission:** No system permission; the file limits are enforced by the
  upload and the preview.
- **What happens:** The maximum file size is 512 kilobytes and 500 rows, as
  the screen warns, and old XLS formats are not accepted. The reference codes
  in the file (account code, customer or supplier code, currency code, tax
  code, warehouse code, item code) must match existing active records in your
  company; dates are in YYYY-MM-DD format, and the due date does not precede
  the invoice date. In invoices, the invoice header data (the two dates,
  description, party, currency, exchange rate, and notes) must match in every
  line of one invoice key.
- **What does not happen:** The import does not create missing reference
  accounts, customers, or items automatically; a non-existent code is a
  preview error to be corrected in the file or its reference created first
  from its screen. Negative values in quantities, prices, and discount are
  not accepted.

## 3. Uploading the file, checking, and previewing

- **Screen:** The "New import batch" panel, the "Choose file" area and the
  "Check and preview" button, and the result in the "Preview result" panel.
- **Permission:** `data_imports.view` with the kind's create permission as in
  step 1.
- **What happens:** Choosing a file whose extension does not match the chosen
  format or that exceeds 512 kilobytes is refused immediately with a message
  on the screen before anything is sent. "Check and preview" checks every row
  and shows three counts: "Rows", "Valid", and "With errors", and an error
  table with the row number, column name, and the problem in clear language
  (a required value, an invalid date, an invalid email, a value longer than
  the limit, a missing or unknown column, and others). The batch gets a
  "Previewed" status in the history.
- **What does not happen:** The preview creates no customer or invoice record
  and does not save your file; the system keeps only the row count and what
  identifies the file, as the screen warns. One error prevents approval
  entirely; there is no partial approval of the valid rows. The "Cancel"
  button clears the chosen file and preview from the screen with no effect in
  the history.

## 4. Correcting errors and previewing again

- **Screen:** Your file outside the system, then the "New import batch" panel
  again.
- **Permission:** The same permissions as step 3.
- **What happens:** Correct every error in the file by row number and column,
  then choose the corrected file and check again; each preview is a new batch
  in the history. The preview is valid for approval for a limited time (30
  minutes); after that its status in the history appears as "Preview expired"
  and it is not approved, so check again for a new preview.
- **What does not happen:** The system does not correct errors itself, suggest
  alternative values, or edit your file. Changing the data kind or file format
  on the screen clears the current file and preview, so a preview of one kind
  is not approved on a file of another kind.

## 5. Approving the batch

- **Screen:** The "Preview result" panel, the "Approve batch" button after
  "The batch is ready for approval" appears.
- **Permission:** `data_imports.execute` with the chosen kind's create
  permission. Whoever holds preview without approval sees the button disabled
  with a no-permission notice.
- **What happens:** Approval rechecks the whole same file, then creates the
  whole batch at once: customers or suppliers with their records and
  addresses, or sales or purchase invoices as drafts with their lines. A
  message appears with the number of records created, and the batch status in
  the history becomes "Approved". The approved file must be the same file you
  previewed; any change to it after previewing is refused by approval, so the
  preview is repeated.
- **What does not happen:** Approval is either complete or nothing; failure of
  any row at approval stops the whole batch and does not create part of it.
  Imported invoices are drafts only: no posting, no entry, no balance, and no
  inventory movement, and posting them is done later from the invoice screens
  with their permissions. Imported customers and suppliers are party records
  with no opening balances. There is no undo button for an approved batch and
  no bulk deletion of what it created; correcting after approval is done on
  each record from its screen.

## 6. Batch history

- **Screen:** The "Batch history" panel at the bottom of the screen.
- **Permission:** `data_imports.view`.
- **What happens:** The history shows the latest batches: "Created at", "Data
  kind", "File format", the "Rows" count, and the "Status" (previewed,
  approved, or preview expired).
- **What does not happen:** The history is brief operational data only; no
  copies of the files, their content, or their row errors, and an old batch
  cannot be re-approved or its file downloaded from it. A new batch always
  starts from the template and file again.
