# Service Management: Categories, Offerings, Variants, and Their Availability

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

The screen is one: "Service management" in the "Projects and services" group,
titled "Service catalog". The screen itself warns of its limit: this is a list
defining services and their categories, and projects, invoices, and bookings
are created from their own screens. Its sections are three: "Service
categories", "Service offerings", and "Offering variants" for the selected
offering. The offering is the defined service, and the variant is a form of
providing it with a unit, availability, and default references.

## 1. Opening the catalog and searching offerings

- **Screen:** "Service management", its three sections.
- **Permission:** `services.manage` to open the screen itself; there is no
  separate read-only view permission in the current navigation, and appearing
  requires the service catalog module.
- **What happens:** The categories section shows each category with its name,
  status, and description if any, and the offerings section each offering with
  its name, code, status, category or "No category", and description, with
  paging in each section. Searching in the offerings section by name or code
  works with the "Search" button. Clicking an offering name selects it, so its
  variants appear in the "Offering variants" section with a heading carrying
  its name; before selection the section asks to select an offering to see its
  variants.
- **What does not happen:** Searching filters offerings only, not categories or
  variants. Selecting an offering for display does not change its status or
  create anything, and there are no selling prices for variants on the screen;
  the definition here is by unit, availability, and default references as in
  step 4.

## 2. Service categories: creating and editing

- **Screen:** The "Service categories" section, the "New category" button and
  the "Edit" button beside each non-retired category.
- **Permission:** `services.manage`.
- **What happens:** The category form has the "Arabic name" required, and the
  "English name" and "Service or category description (optional)" optional.
  The category is created with "Active" status directly. Editing changes the
  names and description as long as the category is not retired.
- **What does not happen:** Creating a category creates no offerings under it
  and does not link existing offerings to it; linking is done from the offering
  form. Deleting a category does not exist on the screen; taking it out of use
  is by deactivating or retiring it in step 5.

## 3. Service offerings: creating, editing, and linking to a category

- **Screen:** The "New service" button at the top of the screen, and the "Edit"
  button beside each non-retired offering in the "Service offerings" section.
- **Permission:** `services.manage`.
- **What happens:** The offering form has the "Arabic name" required, the
  English name and description optional, and the "Category" searched for and
  chosen from the active categories or left "No category". The offering is
  created with a system-generated code and "Draft" status, and its code appears
  beside its name in the list. Editing changes the names, description, and
  category (moving or removing to "No category") as long as the offering is not
  retired.
- **What does not happen:** A draft offering is not activated automatically;
  activating it is an explicit step in step 5 and requires a non-retired
  variant. Creating the offering creates no variant, project, invoice, or
  booking, and its code is not entered manually and no field to change it
  appears in the edit form.

## 4. Offering variants: unit, availability, and default references

- **Screen:** The "Offering variants" section after selecting an offering, the
  "New variant" button and the "Edit" button beside each non-retired variant.
- **Permission:** `services.manage`. The "New variant" button is disabled if
  the selected offering is retired.
- **What happens:** The variant form has the "Arabic name" required and the
  English name optional, and the "Service unit" at creation only: once, hour,
  day, session, or month. "Available from" and "Available until" are optional
  dates, and if both are entered the end date must be after the start date,
  otherwise saving is refused with a message. The "Default revenue account" is
  searched for and chosen from active revenue accounts or left "No default
  reference", and the "Default output tax" is searched for and chosen from
  ready output taxes shown with their rate or left without a reference. The
  variant is created with "Draft" status, and the section shows it with its
  name, unit, status, and its two availability dates if any. Editing changes the
  names, availability, and the two default references as long as the variant
  and the offering are not retired.
- **What does not happen:** The variant unit does not appear in the edit form,
  so it is not changed after creation from the screen; a variant with another
  unit is created as a new variant. The two default references are a preset
  definition only: no entry and no tax is calculated with them on this screen,
  and no invoice is created. Availability is a definition window; "Available
  until" passing does not change the variant status automatically in the list.

## 5. Statuses: activating, deactivating, and retiring

- **Screen:** The "Activate" or "Deactivate" and "Retire" buttons beside each
  non-retired category, offering, or variant, all opening a confirmation dialog
  with a "Reason for change" field.
- **Permission:** `services.manage`.
- **What happens:** Every transition requires a change reason of at least ten
  characters. The category moves between "Active" and "Inactive" or to
  "Retired". The offering and variant from "Draft" to "Active" or "Retired",
  from "Active" to "Inactive" or "Retired", and from "Inactive" to "Active" or
  "Retired". Activating an offering requires it to have at least one
  non-retired variant, and activating a variant requires its offering not to be
  retired and its availability window to be valid. "Retired" is a final status:
  after it the edit and status buttons disappear from the item, and a retired
  offering's variants are not edited and nothing is added to them.
- **What does not happen:** There is no deletion of any catalog item from the
  screen, and no return from "Retired" to any status. Deactivating or retiring
  a category does not deactivate its linked offerings or unlink them, but it
  takes it out of the category choice list for new offerings because it shows
  only the active ones. Activating an offering does not activate its variants,
  and activating a variant does not activate its offering; each item moves with
  its own button and reason.

## 6. The catalog's limit with the rest of the system

- **Screen:** The projects, invoices, and bookings screens, not this screen.
- **Permission:** Each screen's own permissions, which are outside this guide.
- **What happens:** The catalog defines services, their categories, variants,
  availability, and default references as an independent definition, for the
  other screens to use according to their rules.
- **What does not happen:** From this screen no project, invoice, booking, or
  entry is created, no service is sold, and no amount is collected; whoever
  needs execution goes to its own screen, as the screen itself warns at its top.
