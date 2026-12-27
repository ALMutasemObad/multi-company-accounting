# Customers and Suppliers: The Party Register, Their Accounts, and Addresses

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

Two separate screens under the "Party directory" heading: "Customers" in the
"Sales and customers" group, and "Suppliers" in the "Purchasing and
suppliers" group. The structure is the same on both screens: a list, a
create and edit form, and a details dialog containing the addresses. The
essential difference: the customer links to a receivables account, and the
supplier to a payables account.

## 1. Viewing the list, searching, and filtering by status

- **Screen:** "Customers" or "Suppliers", the table at the top of the page.
- **Permission:** `customers.view` for the customers screen, and
  `suppliers.view` for the suppliers screen. The screen appearing in
  navigation also requires the sales module for customers and the
  purchasing module for suppliers.
- **What happens:** The table shows the code, the name (and the English
  name if any), contact details (phone and email), the tax number masked,
  and the status (active or deactivated), at ten records per page with
  paging between pages. Searching by code, name, or email works with the
  "Search" button, and the status list filters between "Active" (the
  default), "Deactivated", and "All".
- **What does not happen:** The list shows no balance and no amounts due; it
  is a party register only. The tax number never appears in full in the
  table or the details, always masked.

## 2. Creating a customer or supplier

- **Screen:** The "New customer" or "New supplier" button at the top of the
  screen opens the "Add a new customer" or "Add a new supplier" form.
- **Permission:** `customers.manage` for the customer, and
  `suppliers.manage` for the supplier. Without it the create button does
  not appear.
- **What happens:** The only required field is the "Arabic name". The
  "Receivables account" for the customer or the "Payables account" for the
  supplier starts on the company default account set in Chart of accounts →
  Default accounts; leave it there or choose another active postable
  account. This is the account on which the party's balance will be
  recorded when its documents are posted later. If the company has no
  default set and no account is chosen, saving is refused with a message
  pointing to Default accounts. When editing, an account is required. Optional: the English name, phone number,
  email, tax number, and the "Initial billing address" for the customer or
  the "Initial payment address" for the supplier (address, city, and
  country code), saved as a primary address if entered. The system
  generates the party code automatically on saving, and it cannot be
  changed later.
- **What does not happen:** Creation is a party record only; no journal
  entry, no balance, and no opening balance. No new account is created in
  the chart of accounts from this form; the account is chosen from the
  existing ones, and if no suitable account exists it is created first from
  the chart of accounts screen. The system does not verify the phone or
  email beyond the email format, and it sends nothing to the party.

## 3. Viewing details and editing data

- **Screen:** Clicking the party name or the "View" button in the list opens
  the details dialog, which contains an "Edit" button.
- **Permission:** Viewing with the view permission, and the "Edit" button
  with the manage permission (`customers.manage` or `suppliers.manage`).
- **What happens:** The details show the linked receivable or payable
  account, the status, phone, email, the masked tax number, and the address
  list and its count. The edit form is the same create form with the
  current values, with the party code shown read-only. Changing the linked
  account, name, or contact details is saved on the same record. The tax
  number field in editing starts empty and shows the current masked value
  as a hint: leaving it empty keeps the current number, and writing a new
  number replaces it.
- **What does not happen:** Editing does not change the party code or its
  status, and does not touch any earlier document or entry; posted
  documents stay on the account they were posted to at the time. The tax
  number cannot be cleared from the form by leaving it empty; empty means
  keep. Editing is also available for a deactivated party, but it does not
  reactivate it.

## 4. Addresses: adding, editing, and deleting

- **Screen:** The "Addresses" section inside the party details dialog, the
  "Add address" button, and the edit and delete icons on each address card.
- **Permission:** `customers.manage` for customer addresses, and
  `suppliers.manage` for supplier addresses.
- **What happens:** Each address has a kind: for the customer a "Billing
  address", a "Legal address", or "Other", and for the supplier a "Payment
  address", a "Legal address", or "Other". "Address line 1" is required,
  and optional: address line 2, city, region, postal code, country code,
  and the "Set as primary address" option, with which a "Primary" mark
  appears on the card. Deleting an address asks for confirmation, then
  deletes it permanently.
- **What does not happen:** Deleting an address cannot be undone from the
  screen, and there is no trash or restore. Editing or deleting an address
  does not change addresses printed or saved in earlier documents. The
  primary address is an identification mark in the register; the system
  does not enforce a single address and does not prevent multiple addresses
  of the same kind.

## 5. Deactivating a customer or supplier

- **Screen:** The active party's details dialog, the "Deactivate" button.
- **Permission:** `customers.manage` for the customer, and
  `suppliers.manage` for the supplier.
- **What happens:** The system asks for the deactivation reason in a
  confirmation dialog, then the party becomes "Deactivated" and disappears
  from the default "Active" list, staying visible when filtering by
  "Deactivated" or "All" with its details and addresses.
- **What does not happen:** Deactivation is not deletion; the record, its
  earlier documents, and its entries stay as they are, and no existing
  balance is closed or cancelled. The party will no longer be available for
  new records. There is no reactivate button on the current screen; whoever
  dealing resumes with after deactivation is not restored from this screen,
  so do not deactivate a party except by a practically final decision.

## 6. The register's relation to documents

- **Screen:** The document screens themselves, not the two party screens.
- **Permission:** Each document's own permissions, which are outside this
  guide.
- **What happens:** The active customer is chosen in sales documents and the
  active supplier in purchase documents, and when the document is posted
  the balance is recorded on the account linked to the party in its record.
  The purchasing cycle is described in the
  [purchasing cycle guide](purchasing-cycle-en.md).
- **What does not happen:** From the customer or supplier screen no invoices,
  vouchers, or entries are created, and no account statements are shown; the
  screen is for defining the party, its account, and its addresses only.
