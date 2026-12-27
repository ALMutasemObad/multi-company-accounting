# Inventory Count: Session, Counting, Approval, and Adjustment

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

Cycle summary: a count session for a warehouse → entering the count → a
second count for large variances when enabled → submission → approval → an
adjustment that posts the variances. Inventory movement does not stop
during the count; the adjustment calculates each line's variance at the
moment it was counted.

## 1. Creating the count session

- **Screen:** "Inventory Management", Inventory Count tab.
- **Permission:** `inventory_movements.view` for the tab to appear,
  `inventory_counts.manage` to create and manage the session, and
  `inventory_counts.enter` to enter the count.
- **What happens:** A session is created in "Counting in progress" status
  for a single warehouse, with a line for each item containing a snapshot
  of the book balance and unit cost at creation time, and a location and
  shelf for each line. The location and shelf come from the default storage
  location set for the item in this warehouse if one exists, otherwise from
  the warehouse address. The session lines and its sheets are ordered by
  location, then shelf, then item code, so the count team walks the
  warehouse shelf by shelf.
- **What does not happen:** Creating the session does not freeze inventory
  and does not prevent selling, receiving, or transferring during the
  count, and does not change any balance. The line snapshot is fixed; an
  item added or moved after creation does not modify the snapshot.

## 2. Entering the count

- **Screen:** Count session details, lines list.
- **Permission:** `inventory_counts.enter`.
- **What happens:** For each line, the counted quantity, who counted it, and
  when are recorded, and its variance from the book balance in the snapshot
  is shown. Entry and correction are allowed only while the session is
  "Counting in progress".
- **What does not happen:** Entering the count does not modify the
  inventory balance and does not post an entry; the variance shown is
  information for review until the adjustment. A movement recorded after an
  item was counted is not counted as a variance in the adjustment, and a
  movement recorded after the count but dated before the count day is
  treated as if it happened before the count and is mentioned in the
  adjustment audit log for review. When entering a manual inventory
  movement for an item inside an open count, a warning message to that
  effect appears, and it is a warning, not a prevention.

## 3. Second count for large variances

- **Screen:** Session details, "Recount" column and "Second count" button on
  the line.
- **Permission:** `inventory_counts.enter`. The variance quantity threshold
  that requires the second count is set by the holder of
  `accounting_defaults.manage` from the count settings, and leaving it
  empty disables this control.
- **What happens:** A line whose quantity variance exceeds the threshold
  needs a second count by someone other than who recorded the current
  count. The second count and who performed it are saved even if it differs
  from the first, so the committee sees both figures. The line is confirmed
  as long as the second count equals the current counted quantity; editing
  the first count afterwards makes the confirmation no longer valid until
  it is repeated.
- **What does not happen:** The second count does not change the approved
  counted quantity or the balance; it is an independent confirmation.
  Submitting the session is refused while it contains a line above the
  threshold without a confirming second count, and the session summary shows
  the number of waiting lines.

## 4. Submitting the session

- **Screen:** Session details, Submit button.
- **Permission:** `inventory_counts.manage`.
- **What happens:** The session moves to "Submitted" and count entries and
  their corrections stop.
- **What does not happen:** Submission does not post variances and does not
  change balances; it is closing the counting door before approval.

## 5. Approving the variances

- **Screen:** Submitted session details, approval action; and when the value
  threshold is exceeded, the "Approvals" page.
- **Permission:** `inventory_counts.manage` for approval by name and for
  requesting approval. The variance value threshold that requires approvals
  engine approval is set by the holder of `accounting_defaults.manage`, and
  leaving it empty disables it. The approval decision in the engine uses
  the `approvals.decide` permission, and the request submitter does not
  approve their own request.
- **What happens:** If the variance value does not exceed the threshold, or
  the threshold is disabled, approval is done by writing the approver's
  name and the session moves to "Approved". The variance value is the sum
  of absolute values: an equal increase and decrease do not cancel each
  other out. Above the threshold, approval by name is refused and approval
  is requested through the approvals engine, which fixes a fingerprint for
  each line; rejecting the request with a written reason returns the
  session to "Counting in progress" to correct the count.
- **What does not happen:** Approval by any route does not post anything;
  the financial effect is at adjustment only.

## 6. Reopening the session before adjustment

- **Screen:** Submitted or approved session details, reopen action.
- **Permission:** `inventory_counts.manage`, with a mandatory reason.
- **What happens:** The session returns to "Counting in progress" to correct
  a counting error discovered after submission or approval. The count lines
  and their entries remain as they are, and the submission and approval
  data and the approval fingerprint are cleared, so a new submission and
  approval are required after the correction. The reason and the previous
  approver's name are recorded in the audit.
- **What does not happen:** An adjusted session is not reopened; its
  movements are posted, and correcting it is done by reversing the
  movements or with a new count. A submitted session waiting for the
  approvals engine decision is not reopened until the approver decides on
  the request or rejects it.

## 7. Adjusting the variances

- **Screen:** Approved session details, adjustment action.
- **Permission:** `inventory_counts.manage`.
- **What happens:** The variances are posted as two inventory movements
  (increase and decrease) with their entries on the inventory gains and
  losses accounts, so each item's balance changes by its variance
  calculated at the moment it was counted: the counted quantity minus the
  expected quantity at counting, after excluding movements recorded after
  the count. An increase that has no book cost requires entering a cost at
  adjustment. The session becomes "Adjusted" and each line saves the cutoff
  moment, the expected quantity, and the adjusted variance. If the variance
  value at adjustment exceeds the approval threshold, only a session
  approved through the engine with the same fingerprint is adjusted.
- **What does not happen:** The adjustment does not rewrite the history of
  previous movements and does not modify the original snapshot; it is a
  variance movement with its own date. If more was sold after the count
  than remained and the shortage became larger than the live balance, the
  adjustment is refused for insufficient inventory as with any outgoing
  movement, and the situation is handled before retrying.
