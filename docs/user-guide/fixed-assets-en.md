# Fixed Assets: Card, Acquisition, Depreciation, and Disposal

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

## 1. Asset categories

- **Screen:** "Inventory Management", Fixed Assets tab, Categories section.
- **Permission:** `fixed_assets.view` to view, and `fixed_assets.manage` to
  create and edit.
- **What happens:** A category is defined with a system-generated code and
  a name, a mandatory asset account, and an accumulated depreciation
  account, a depreciation expense account, and a useful life in months that
  are optional until depreciation starts. The accounts must accept posting
  and have no sub-accounts under them.
- **What does not happen:** Creating the category does not post an entry
  and does not create a balance. A category carrying assets does not change
  its asset account, so the asset is not separated from the account it is
  reconciled with, and an account linked to a category is not deleted or
  disabled.

## 2. Manual asset card

- **Screen:** Fixed Assets tab, assets list and asset card.
- **Permission:** `fixed_assets.view` to view, and `fixed_assets.manage` to
  create, edit, and cancel.
- **What happens:** A card is created with a system-generated code,
  containing the category, branch, name, description, serial number,
  acquisition date and its cost, location, custodian, and status: in use,
  in store, or under maintenance. The serial number is unique within the
  company when entered, because the field count relies on it. A user
  restricted to branches sees and manages only the assets of their
  branches, and an inactive branch does not accept a new asset.
- **What does not happen:** Creating or editing the card does not write an
  entry and does not change the asset account balance; the cost on the card
  is operational information reconciled with the category account balance
  and does not replace it. Branch, location, and custody on the edit screen
  are read-only; changing them is done by a transfer recorded in the
  movements log (the next step), not by editing the card directly.
- **From a file:** The "Import from file" button brings in existing assets
  in bulk from Excel or CSV, with a preview then confirmation. The optional
  columns accept the depreciation start date, life, residual value, and
  opening accumulated depreciation. Importing does not post an entry; the
  preview totals are reconciled with the opening entry.

## 3. Transferring the asset and its movements log

- **Screen:** Asset card, "Transfer" button and its form, and the
  "Movements" section in the assets panel to view the selected asset's log.
- **Permission:** `fixed_assets.view` to view the log, and
  `fixed_assets.manage` to perform the transfer.
- **What happens:** The transfer changes the card's branch, location, and
  custody and writes a single movement row containing the effective date,
  the values before and after the transfer, the reason, and the actor, with
  an audit log, in a single transaction. A field you do not change remains
  at its current value, and clearing the location or custody is possible.
  The effective date does not precede the acquisition date and does not
  exceed today, and a past date is allowed to record a transfer that
  actually happened. You must hold access to both the asset's current
  branch and the target branch, and the target is active. The log shows the
  most recently effective movements first, and its rows are not edited or
  deleted.
- **What does not happen:** A transfer between two branches does not write
  an accounting entry; the general ledger is at company level, and
  inter-branch transfer entries are not in the system currently. A transfer
  with no change at all in branch, location, and custody is refused so the
  log does not fill with empty movements, and a cancelled or disposed card
  is not transferred. Applying the fixed asset count results at its closing
  writes a movement row for each card it transferred, and its reason
  carries the count code.

## 4. Cancelling a card entered by mistake

- **Screen:** Asset card, cancel action.
- **Permission:** `fixed_assets.manage`, with a mandatory reason.
- **What happens:** The card becomes cancelled and not editable, and does
  not enter the count, labels, or depreciation. The serial number is freed
  for reuse.
- **What does not happen:** Cancellation is not disposal; no entry is
  posted, and it is not suitable for an asset actually sold or damaged, as
  that is a disposal with an entry and approval (step 7). A card with
  posted depreciation that has not been reversed is not cancelled.

## 5. Acquiring the asset from a posted purchase invoice

- **Screen:** Fixed Assets tab, acquisition from purchase invoices section.
- **Permission:** `fixed_assets.view` to view the eligible lines, and
  `fixed_assets.manage` to create cards from them.
- **What happens:** The section shows posted purchase invoice lines without
  an inventory item whose debit account is an asset account of an active
  category, and the default is what has no live card. From the line, a
  single card is created, or a card for each unit if the quantity is a
  whole number within the allowed limit, with optional serial numbers in
  order. The cost is the line net after discount at the invoice exchange
  rate as posted to the asset account, and recoverable tax is outside the
  cost. The acquisition date is the invoice date and the branch is its
  document's branch. A new request on a line that has live cards creates
  only the missing units and with the same split.
- **What does not happen:** Creating the card from the line does not post a
  new entry; the invoice already posted a debit to the asset account, and
  the card records the asset and its source only. Reversing the purchase
  invoice is refused while one of its lines has a live card; the card is
  cancelled first if the entry was a mistake. Acquisition is not done from
  a goods receipt, because the receipt has no accounting effect.

## 6. Running monthly depreciation

- **Screen:** Fixed Assets tab, Depreciation section.
- **Permission:** `fixed_assets.view` to view, and
  `fixed_assets.depreciate` to create the run, post it, reverse it, and
  cancel its draft.
- **What happens:** Depreciation is straight-line monthly, a full month from
  the depreciation start month, on the depreciable value (cost minus
  residual value) distributed over the remaining months of the life, and
  the last month takes all the remainder. Creating the run calculates a
  line for each eligible asset and saves it as a snapshot, and shows the
  ineligible ones with the reason: no life, a category without expense and
  accumulated accounts, fully depreciated, or its depreciation has not yet
  started. Posting creates a single entry dated the last day of the month:
  a debit to depreciation expense and a credit to accumulated depreciation,
  grouped by the two accounts and the asset branch. One active month per
  company, no run is created for a month before the last posted month, only
  the last posted run is reversed, and reversing opens the month for
  running again. The run includes all company branches, so it requires a
  user with no branch restriction.
- **What does not happen:** Creating the run draft does not post anything;
  the effect is at posting only, and its date must fall in an open period.
  The opening depreciation recorded on the card for imported assets is not
  posted, as it is assumed to be in the opening accumulated balance.
  Changing the asset's life or residual value after depreciation is posted
  distributes the difference over the remaining months and does not modify
  what was posted.

### Depreciation forecast

The "Depreciation Forecast" tab shows what the system will post month by
month for up to 60 months, with the total for each month, category, and
branch and Excel export, with the `fixed_assets.view` permission. It is a
read-only report: it does not create a run or an entry.

## 7. Disposing of or selling the asset

- **Screen:** Asset card and the Disposal section in the Fixed Assets tab,
  and the approval decision on the "Approvals" page.
- **Permission:** `fixed_assets.dispose` to create the disposal, request
  approval, and post it after approval, and `approvals.decide` for the
  approval decision, and the creator does not approve their own disposal.
- **What happens:** A disposal document is created for a single asset in two
  types: a sale with proceeds and a proceeds account, or a write-off for
  damage or loss without proceeds, with a disposal gains and losses
  account. A snapshot of the cost, accumulated depreciation, book value, and
  profit or loss is saved, and re-compared when approval is requested,
  approved, and posted; if it changed (depreciation posted after it or an
  edit to the card), the action is refused, the draft is cancelled, and
  another is created. After approval, posting creates a single entry with
  the asset's branch: a debit to accumulated depreciation by the
  accumulated amount and a debit to the proceeds account in a sale, a credit
  to the category asset account by the cost, and the difference as a credit
  profit or debit loss on the gains and losses account. The asset status
  becomes "Disposed", so it does not enter depreciation, count, or labels,
  and its card is not edited. Reversing the disposal returns the asset to
  its previous status.
- **What does not happen:** No posting before approval, and rejecting the
  approval returns the draft as "Rejected" so it is cancelled or a new
  approval is requested for it after reviewing it. The disposal month does
  not precede the last posted depreciation month, and a disposal is not
  posted for an asset inside a live depreciation draft. One live disposal
  per asset.

## 8. Asset maintenance: sending and return

- **Screen:** Fixed Assets tab, "Maintenance" button in the asset row, and
  the maintenance log section under the table.
- **Permission:** `fixed_assets.view` to view the log, and
  `fixed_assets.manage` to open a maintenance record, return it, and cancel
  it.
- **What happens:** Opening a maintenance record saves the card's previous
  status and sets it to "Under maintenance", with the sending date,
  expected return, supplier name, description, and cost. Only one open
  record per asset. Returning with a return date closes the record and
  returns the card to its previous status automatically, and cancelling
  with a reason does the same for whoever had their record opened by
  mistake or was not actually sent. The sending date does not precede
  acquisition and does not exceed today, the expected return does not
  precede sending, and the actual return is between sending and today.
  While a record is open, editing the card does not change its status and
  the card is not cancelled. A cancelled or disposed card is not sent for
  maintenance.
- **What does not happen:** The cost on the record is reference information
  only; no expense entry, supplier balance, or payment is created from it,
  and posting the maintenance cost in accounting is done with its usual
  documents. There is no periodic maintenance scheduling and no late-return
  notifications, and the supplier name is free text not linked to the
  suppliers register. An open record does not prevent transferring the
  asset, but it prevents creating and posting its disposal until the asset
  is returned or the record is cancelled.
