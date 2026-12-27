# Fixed Asset Count and Labels

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

## 1. Printing asset labels before the count

- **Screen:** "Inventory Management", Fixed Assets tab, "Print Labels"
  button for the list matching the current search and a "Label" button in
  each row.
- **Permission:** `fixed_assets.view` to view the list, and
  `fixed_assets.print` to print the labels.
- **What happens:** A PDF file is downloaded with a label for each asset
  matching the list's own filters (search, branch, category, and status)
  within the user's branches, or for specific cards when they are selected.
  The label carries the asset name and its location or branch name, and a
  barcode of the asset code readable below it, at the company's label size
  saved in the barcode settings. Each printing is recorded in the audit log
  with the number of labels and the size. The maximum number of labels at
  one time is limited, and what exceeds it is refused so the search is
  narrowed.
- **What does not happen:** A cancelled card has no label printed for it.
  There is no direct printing to the printer from the browser; the file is
  opened and printed like item labels. The label does not carry the custody
  or the acquisition date.

## 2. Opening the asset count

- **Screen:** Fixed Assets tab, Asset Count section.
- **Permission:** `fixed_assets.view` to view,
  `fixed_asset_counts.manage` to open, close, and cancel the count, and
  `fixed_asset_counts.enter` to scan and record during it.
- **What happens:** A count is opened for a single branch with a
  system-generated code, with an optional category and an optional location
  to limit the count, and notes. Opening takes a snapshot: each
  non-cancelled card in the branch within the specified category and
  location becomes a "Pending" line with what was expected in branch,
  location, and custody. Only one open count per branch. A user restricted
  to branches sees and opens only the counts of their branches.
- **What does not happen:** Opening does not freeze work and does not
  prevent editing cards during the count; comparison is with the snapshot
  saved in the line, not the live card. A card added after opening does not
  enter the snapshot, and if scanned it is recorded out of scope.

## 3. Scanning during the count

- **Screen:** Open count details, scan field and lines list.
- **Permission:** `fixed_asset_counts.enter`.
- **What happens:** The asset code is scanned from the label or its serial
  number is entered. An in-scope card found where the register says becomes
  "Found", and if the observed location or custody differs from the
  register it becomes "Found out of place", with what was observed saved.
  A card from outside the scope (another branch, category, or location) is
  added as an out-of-scope line with the result "Found out of place".
  Scanning a second time replaces the previous result. Undoing a wrong scan
  returns an in-scope line to "Pending" and deletes any other line.
- **What does not happen:** Scanning does not modify the asset card, its
  location, or its custody; it is recording an observation in the count
  only. An unknown code is refused, and a cancelled card is refused.

## 4. Recording what was found without a card

- **Screen:** Open count details, record unregistered action.
- **Permission:** `fixed_asset_counts.enter`.
- **What happens:** The thing found without a card is recorded with a
  mandatory description and an optional serial number, with the result
  "Unregistered".
- **What does not happen:** Recording does not create an asset card or an
  entry; creating the card is a later decision from the assets screen. If
  the serial number belongs to a known card, recording is refused, because
  the correct thing is to scan that card.

## 5. Closing the count and applying transfers

- **Screen:** Open count details, close action.
- **Permission:** `fixed_asset_counts.manage`.
- **What happens:** Closing makes each line still "Pending" missing. When
  applying transfers is chosen, each "Found out of place" card is
  transferred to the count branch and to the observed location and custody,
  with an edit to the card that increases its version and is recorded in
  the audit log with the count code. A card in a branch the user does not
  hold permission for, or a cancelled card, is left in place and mentioned
  in the left-behind list.
- **What does not happen:** The count does not write an entry and does not
  dispose of an asset. A missing asset remains on the register in its
  status until an independent disposal decision is taken with approval and
  an entry. Without choosing to apply transfers, the cards remain as they
  are and the count remains an observation record only.

## 6. Cancelling the count

- **Screen:** Open count details, cancel action.
- **Permission:** `fixed_asset_counts.manage`, with a mandatory reason.
- **What happens:** The count becomes cancelled and the branch is freed to
  open a new count.
- **What does not happen:** Cancellation does not modify any card and does
  not post anything, and the recorded scan results remain in the cancelled
  count for review and are not applied.
