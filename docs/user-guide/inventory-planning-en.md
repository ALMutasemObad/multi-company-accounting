# Inventory Planning: Reorder Levels and Bin Locations

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

## 1. Setting a reorder level for an item in a warehouse

- **Screen:** "Inventory management", Reorder levels tab.
- **Permission:** `warehouses.view` to open the Inventory management
  screen at all, then `inventory_catalog.view` to see the tab, the list, and
  the report, and `inventory_catalog.manage` to set or clear a level.
- **What happens:** For an item in a warehouse you set a minimum
  quantity and an optional reorder quantity, the quantity suggested for
  ordering once stock falls to the minimum. There is one level row per
  (warehouse, item); setting it again updates the same row. The item and
  the warehouse must both be active, and a user restricted to certain
  branches cannot set a level in a warehouse of a branch outside their
  scope. Every setting or clearing is recorded in the audit log.
  The item and warehouse pickers list only the first 100 active items and
  warehouses, so a larger catalog cannot reach the rest from this tab yet.
- **What does not happen:** Setting the level by itself does not create a
  purchase order or a request to anyone, does not reserve quantity, and
  does not change the inventory balance or any journal entry. It is a
  reference number that the report compares against the current balance.
  The only automatic drafting is the opt-in "Automatic reorder" described
  in section 2, and even that produces a draft request only.

## 2. The below-minimum report

- **Screen:** Reorder levels tab, the report section, filtered by one
  warehouse or all warehouses, with search by item or warehouse.
- **Permission:** `inventory_catalog.view`.
- **What happens:** The report lists the items whose current balance is at
  or below their minimum in their warehouse, with the on-hand quantity,
  the shortage below the minimum, and the suggested quantity: the reorder
  quantity if one is set, otherwise the shortage itself. An item that has
  a level but has never moved in the warehouse appears with zero on hand,
  which is the point: an item that is wanted but not stocked yet. The
  report can be downloaded as XLSX with the same filter ("Download
  Excel").
- **What does not happen:** The report itself is read-only and sends no
  automatic alert. Turning a shortage into a request happens only through
  the button below, or through the automatic reorder opt-in.

### Creating a purchase request from the report

- **Permission:** `purchase_requests.manage` together with
  `inventory_catalog.view`.
- **What happens:** When the report covers a single warehouse (one is
  selected, or it is the only warehouse with rows) and the search text is
  empty, the "Create purchase request" button creates one draft purchase
  request with that warehouse's short items and their suggested
  quantities. Quantities already requested in open purchase requests and
  orders for the same warehouse count as incoming, so an item is not
  requested twice, and items already covered, or whose suggested quantity
  is zero, are left out and counted in the result message. The quantity
  is rounded up to the item unit's decimal places. A request holds up to
  two hundred items, and the message states how many remain for another
  request.
- **What does not happen:** The draft is not sent for approval and does
  not become a purchase order on its own, and its estimated price is zero
  until the user enters it from the Purchase requests screen. What was
  received on an order that was closed manually, with its invoice not yet
  posted, does not count as incoming.

### Automatic reorder

- **Screen:** Reorder levels tab, the "Automatic reorder" card at the top
  of the tab, showing whether it is on or off and who last changed it.
- **Permission:** `inventory_catalog.view` to see the setting; changing it
  needs both `inventory_catalog.manage` and `purchase_requests.manage`.
- **What happens:** This is a company-wide opt-in. While it is on, the
  system watches every stock decrease: when an item reaches its minimum
  in a warehouse, the item is added by the system to one draft purchase
  request for that warehouse, with the reorder quantity or the shortfall
  up to the minimum. Items already requested or ordered are left out.
  Turning it on makes the system check the warehouses right away and
  prepare draft requests for what is already at its minimum. Automatic
  drafts are marked "Automatic" in the Purchase requests list and are
  recorded under the person who last changed the setting; review their
  quantities and prices, then send them for approval like any other
  request.
- **What does not happen:** Automatic reorder never creates purchase
  orders and commits no money; the draft waits for your review and
  approval. Turning it off stops future automatic drafting, and drafts
  that already exist stay as they are.

## 3. Clearing a reorder level

- **Screen:** Reorder levels tab, the "Clear level" action on the level's
  row in the report. The report lists only items at or below their
  minimum, so a level on an item above its minimum cannot be seen or
  cleared from this screen today.
- **Permission:** `inventory_catalog.manage`.
- **What happens:** The level is deleted, so the item leaves the
  below-minimum report for that warehouse and is no longer watched by
  automatic reorder there, and the clearing is recorded in the audit log.
- **What does not happen:** Clearing the level does not touch the item's
  balance or movements, nor its levels in other warehouses, and it does
  not cancel any draft request that already contains the item.

## 4. Setting the default bin location and shelf

- **Screen:** "Inventory management", Bin locations tab.
- **Permission:** `warehouses.view` to see the tab and the list, and
  `warehouses.manage` to set or clear a location.
- **What happens:** For each item in each warehouse you set a default
  location and shelf, at least one of them non-empty. One location and
  shelf can be applied to selected items in a single batch ("Apply to
  selected items"); each item is set separately and the result of each is
  reported, so one item failing does not cancel the others, and repeating
  the same item in a batch keeps the last value. The item and the
  warehouse must both be active, and a branch-restricted user cannot set
  a location outside their scope. Clearing a location removes the default
  for that item in that warehouse. Every setting or clearing is recorded
  in the audit log.
- **What does not happen:** Setting a location does not move any quantity,
  change any balance, or post an inventory movement; it is the item's
  default address in the warehouse, not a physical move of goods. It does
  decide which items a count limited to a location or shelf includes (see
  section 5), so changing or clearing it changes those counts. Actual
  transfers between warehouses are done with an inventory movement from
  the Stock movements tab.

## 5. Effect of the default location on the inventory count

- **Screen:** "Inventory management", Inventory Count tab, when creating a
  new session.
- **Permission:** `inventory_movements.view` to see the Inventory Count
  tab, and `inventory_counts.manage` to create the session.
- **What happens:** Each line in the new session takes its missing
  location and shelf from the item's default bin location in the
  session's warehouse, field by field, and the session lines and its
  sheets are ordered by location, then shelf, then item code.
- **What does not happen:** Changing the default location after a session
  is created does not modify its lines; the location snapshot on the line
  is fixed. If no default location is set, the line's location stays the
  warehouse address, as before.
