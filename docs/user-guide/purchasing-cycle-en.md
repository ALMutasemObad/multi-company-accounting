# Purchasing Cycle: Purchase Order, Receipt, and Supplier Invoice

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

Cycle summary: (optional purchase request) → purchase order → approval →
goods receipt → supplier invoice with three-way matching. Three-way
matching means that an inventory line is not invoiced for more than was
received, and what is received does not exceed what was ordered.

## 0. Purchase request (optional)

- **Screen:** "Purchase Invoices", "Purchase Requests" tab.
- **Permission:** `purchase_requests.view` to view, and
  `purchase_requests.manage` to create, edit, submit for approval, and
  cancel.
- **What happens:** A request is created with a system-generated `PRQ-`
  code, containing the items, quantities, an estimated price, and a
  suggested supplier. It is submitted for approval through the approvals
  engine, and someone other than its submitter approves it. Rejection
  returns it to draft with the reason. An approved request is converted
  into a single **draft** purchase order with its quantities, after
  specifying the supplier, currency, price, and debit account for each line
  (requires `purchase_orders.manage`).
- **What does not happen:** The request does not post an entry, move
  inventory, or create a supplier balance. It is not a condition: a
  purchase order can be created directly, as in the next step.

### Printing the purchase request

- **Screen:** "Purchase Invoices", "Purchase Requests" tab, request details,
  "Print" button.
- **Permission:** `purchase_requests.view` to open the section and the
  details. There is no separate print permission, and
  `purchase_requests.manage` is not required; the button appears for whoever
  opens the details.
- **What happens:** The button opens the browser print window with a sheet
  titled "Purchase Request", from which it can be saved as PDF from the
  browser itself. The sheet carries the request code, the request date,
  "Required before" (empty if not specified), the suggested supplier (or
  "No suggested supplier"), and the status, then the lines table: line
  number, description, quantity, estimated unit price, and estimated
  amount, then the estimated total, and an empty signature box under
  "Requester". The button is available while the request is a draft,
  awaiting approval, approved, or converted into a purchase order.
- **What does not happen:** A cancelled request shows no print button and
  has no sheet. The sheet does not print the request purpose, the
  warehouse, the requester's or approver's name, the rejection or
  cancellation reason, the resulting purchase order code, internal
  identifiers, accounts, cost centers, or approval details, nor a currency
  beside the estimated amounts. Printing does not change the request status,
  create a document, or record an event; it is a presentation of the
  current data on paper only.

## 1. Creating the purchase order

- **Screen:** "Purchase Invoices", purchase orders section at the top of the
  page.
- **Permission:** `purchase_orders.view` to view, and
  `purchase_orders.manage` to create, edit, approve, and cancel.
- **What happens:** An order is created in draft status (DRAFT) with a
  system-generated code, containing the supplier and the lines with
  quantities, prices, and discount, and the debit account, cost center, and
  suggested tax for each line, so that the invoice is built from them
  later. The draft can be edited.
- **What does not happen:** No accounting entry, inventory movement, or
  supplier balance. The order is a commitment and tracking document only,
  and the actual tax is calculated in the invoice, not in the order.

## 2. Approving the order

- **Screen:** Purchase order details, Approve button.
- **Permission:** `purchase_orders.manage`.
- **What happens:** The order becomes approved (APPROVED), and from here
  receipts can be recorded and invoices created against it. Cancellation is
  possible from draft, or from an approved order from which no live invoice
  has been created. After invoicing is complete, the order can be closed
  (CLOSED).
- **What does not happen:** Approval does not post an entry, reserve an
  amount, or send the order to the supplier; sending it to the supplier
  happens outside the system.

## 3. Receiving the goods

- **Screen:** Approved purchase order details, Receipts section.
- **Permission:** `purchase_orders.receive` to record and cancel a receipt,
  and `purchase_orders.view` to view it.
- **What happens:** A receipt is recorded with a system-generated code, with
  a date not preceding the order date, and with quantities whose
  non-cancelled total does not exceed the order line quantity. The order
  shows, for each line, the ordered, received, and invoiced quantities.
- **What does not happen:** The receipt is an operational record only; it
  does not write an entry, does not bring a quantity or value into
  inventory, and does not create a balance or a "goods received not
  invoiced" account. Inventory and its value enter when the supplier
  invoice is posted, so inventory is not counted twice.
- **Cancelling a receipt recorded by mistake:** Possible with a stated
  reason, but it is refused if cancelling it would make what was received
  less than what is live-invoiced, because the invoice was built on that
  receipt.

## 4. Supplier invoice from the order and three-way matching

- **Screen:** Purchase order details, create invoice action, then the
  "Purchase Invoices" screen to complete the draft and post it.
- **Permission:** `purchase_orders.view` together with
  `purchase_invoices.create` to create the draft from the order, and
  `purchase_invoices.post` to post it.
- **What happens:** A supplier invoice draft is created with the quantities
  you choose, with the line discount distributed proportionally, and the
  order records what was consumed from each line. When the invoice is
  posted, the accounting entry and the supplier balance are created, and
  inventory and its value enter for the inventory lines.
- **Three-way matching:** A line with an inventory item is not invoiced for
  more than the non-cancelled received quantity, and the invoiced quantity
  never exceeds the order line quantity. Service lines without an
  inventory item do not need a receipt and are invoiced directly within the
  order quantity.
- **What does not happen:** Creating the draft alone does not post
  anything; the accounting and inventory effect is at posting only. Editing
  the invoice draft after its creation does not change the consumed
  quantity the order recorded, and cancelling the draft returns its
  quantity to the order automatically. An invoice created directly from the
  purchase invoices screen without a purchase order does not pass through
  this matching.

## 5. Following up open orders

- **Screen:** Purchase orders section, "Open Purchase Orders" report below
  the list.
- **Permission:** `purchase_orders.view`.
- **What happens:** It shows each line in an approved, unclosed purchase
  order: ordered, received, and invoiced, the remaining to receive and the
  remaining to invoice, and the value of the remainder in the order
  currency, with a total for each currency separately. It can be filtered
  by an "as of" date, by supplier, and by branch, and exported to CSV,
  Excel, or PDF with the same filters.
- **What does not happen:** The report is read-only; it does not change the
  orders and does not combine different currencies into a single figure.
