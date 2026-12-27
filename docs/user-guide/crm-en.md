# Business Development (CRM): From Lead to Project or Case

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

Path summary: lead → qualification creates an opportunity → converting the
lead into a sales customer → winning the opportunity → opening a project or
case from it. An opportunity can also be opened directly for an existing
customer without a lead. Follow-ups (activities) are recorded on the lead
or the opportunity at any stage of this path.

There is one screen: "Business Development" in the navigation, titled
"Opportunity Pipeline", containing the pipeline indicators, a "Leads"
section, an "Opportunities" section, and an "Open Follow-ups" section.
Viewing requires the `crm.view` permission. The search at the top of the
screen filters leads and opportunities only; the pipeline indicators and
the follow-ups include all records. The indicators show, for each stage,
the number of opportunities and their probability-weighted value, grouped
within each currency separately.

## 1. Creating a lead and recording contact

- **Screen:** "Business Development", "New Lead" button at the top of the
  page.
- **Permission:** `crm.view` to view, and `crm.manage` to create and record
  contact.
- **What happens:** A record is created with status "New" (NEW) and a
  system-generated code, containing the type (organization or individual),
  the name, the source (manual entry, referral, website, or other), and the
  owner, who is an employee assigned the follow-up and whose selection is
  mandatory. Contact person, phone, email, and a summary of the need are
  optional. The "Contacted" button on the new lead's card moves it to
  status "Contacted" (CONTACTED).
- **Editing (ADR-088):** The "Edit" button on the card of a "New",
  "Contacted", or "Qualified" lead opens the same form with the current
  values, and changes the type, name, contact person, phone, email, source,
  owner, and summary. Editing does not change the status, and a disqualified
  or converted lead is not edited.
- **What does not happen:** No sales customer, accounting entry, or balance
  is created. The system does not call the lead or send them email; the
  actual contact happens outside the system and its status is then recorded
  here with the "Contacted" button.

## 2. Qualifying a lead and creating an opportunity

- **Screen:** Lead card, "Qualify" button.
- **Permission:** `crm.manage`.
- **What happens:** Qualification is available from the "New" and
  "Contacted" statuses only. You enter the opportunity title (the lead's
  name is suggested) and the win probability as a percentage, and
  optionally the expected close date and expected value; the value and its
  currency go together or not at all, and the currency must be enabled for
  the company. The lead becomes "Qualified" (QUALIFIED) and an opportunity
  is created with a system-generated code in the "Discovery" (DISCOVERY)
  stage, with the lead's own owner.
- **What does not happen:** The qualified opportunity does not yet carry a
  sales customer; linking it to a customer happens through conversion in
  the next step. No invoice, entry, or project is created at qualification.

## 3. Converting a lead into a sales customer

- **Screen:** Qualified lead card, "Convert to Customer" button.
- **Permission:** `crm.convert`.
- **What happens:** Conversion is available from the "Qualified" status
  only, in two ways: "Link to an existing customer", where you choose an
  active sales customer, or "Create a new customer", where you enter the
  receivables account identifier and the customer's Arabic name (and the
  English name optionally), and the phone and email are carried over from
  the lead record. The lead becomes "Converted" (CONVERTED) with the
  conversion time, and its opportunities that have no customer are linked
  to this sales customer, so they become able to record a win and open a
  project from them.
- **What does not happen:** Creating the new customer is a customer record
  only; no accounting entry, balance, or invoice is created at conversion.
  Conversion does not close the opportunity or change its stage.

## 4. Disqualifying a lead

- **Screen:** Lead card, "Disqualify" button.
- **Permission:** `crm.manage`.
- **What happens:** Disqualification is available from the "New" and
  "Contacted" statuses only, and requires writing the disqualification
  reason, so the lead becomes "Disqualified" (DISQUALIFIED) and the reason
  remains saved in its record.
- **What does not happen:** The record is not deleted, and after that the
  qualify, convert, and add-follow-up buttons are not available on its
  card. A qualified or converted lead cannot be disqualified, and there is
  no reopening of a disqualified lead; if their interest returns, a new
  record is created for them.

## 5. A direct opportunity for an existing customer, and editing the opportunity and its stage

- **Screen:** "Opportunities" section, "Opportunity for a Current Customer"
  button, and the opportunity card for editing and stage.
- **Permission:** `crm.manage`.
- **What happens:** An opportunity is created directly for an existing
  active sales customer without a lead, with a title, owner, and win
  probability, and optionally an expected close date, expected value, and
  currency under the same rule: the value and the currency together or not
  at all. The opportunity starts in "Discovery" (DISCOVERY). While the
  opportunity is open, its stage can be moved from its card between
  "Discovery", "Proposal" (PROPOSAL), and "Negotiation" (NEGOTIATION), and
  the "Edit" button changes the title, owner, expected close date, value,
  and currency.
- **What does not happen:** Editing from the screen does not change the
  opportunity's customer or its win probability. An opportunity closed as
  won or lost is not edited and its stage is not moved; it is reopened
  first (the next step). Moving the stage and editing do not create an
  invoice, entry, or project, and the expected value is an estimate for
  follow-up, not an amount due.

## 6. Winning, losing, and reopening an opportunity

- **Screen:** Opportunity card, "Record Win", "Record Loss", and "Reopen"
  buttons.
- **Permission:** `crm.manage` for win and loss, and `crm.reopen` for
  reopening.
- **What happens:** "Record Win" is available for an open opportunity
  linked to a sales customer; a qualified opportunity whose lead has not
  yet been converted does not show the button and shows a note to convert
  it first. Winning moves the opportunity to "Won" (WON), makes the
  probability 100%, and records the win time and the open stage it came
  from. "Record Loss" is available for any open opportunity and requires
  the loss reason, so it moves it to "Lost" (LOST), makes the probability
  zero, and shows the reason on its card. "Reopen" is available for a won
  or lost opportunity provided no project has been opened from it, and
  requires a reason and a new win probability, so the opportunity returns
  to its previous open stage, the win or loss time and its reason are
  cleared, and the reopening reason remains recorded in the audit log.
- **What does not happen:** Winning alone does not create a project, case,
  invoice, or entry; opening the project is a separate step from the won
  opportunity (the next step). Losing does not delete the opportunity or
  its customer. An opportunity from which a project has been opened is not
  reopened.

## 7. Opening a project or case from the won opportunity and the conflict-of-interest gate (F2)

- **Screen:** Won opportunity card, "Open a Project or Case" button. The
  conflict checks themselves are managed from the "Conflict of Interest
  Check" panel on the "Professional Projects and Cases" screen.
- **Permission:** `crm.convert` and `professional_projects.manage` together
  to open the project from the opportunity. The list of conflict checks in
  the opening form appears only for whoever holds
  `professional_conflict_checks.view`. Creating and searching a check use
  the `professional_conflict_checks.manage` permission, and the allow or
  refuse decision uses the `professional_conflict_checks.decide` permission.
- **What happens:** The button appears for a won opportunity linked to a
  customer from which no project has yet been opened. The form takes the
  opportunity's own customer without change, and you enter the project name
  (the opportunity title is suggested) and its type: "Legal case or file",
  "Consulting engagement", or "Professional project", the billing model
  (time and materials, fixed fees, or non-billable), the start date, and an
  optional target end date that does not precede the start. The project is
  created with a system-generated code, whoever opened it is recorded as a
  member of it in the manager role, and it is linked to the opportunity so
  its card shows the code of the project opened from it, and a second
  project cannot be opened from the same opportunity.
- **Conflict gate (ADR-081):** For a legal case only, a "Permitted conflict
  check" choice appears in the form. The list shows the permitted
  (CLEARED) unused checks for which no more than 90 days have passed since
  the permission decision, and for the opportunity's own customer. If you
  choose a check, the system re-verifies at opening: permitted, recent
  within 90 days, unused, and for the same customer, then links it to the
  case so it does not open another case. The check itself is created in its
  panel with its parties (client, opponent, related party, and alternate
  names), and the system searches for candidate matches in the parties of
  previous checks and in customer names, then an authorized person decides
  to allow or refuse with a written reason; the matches are candidates for
  review, not an automatic judgment that a conflict exists.
- **What does not happen:** Choosing "Without a conflict check" also opens
  the legal case in the current system; the check is not mandatory for
  opening the case, and whoever does not hold the permission to view checks
  does not see the choice at all and opens without a check. A conflict
  check is not accepted for anything other than a legal case, and the
  system does not decide the conflict by itself. Opening the project does
  not create an invoice or entry, and does not change the won opportunity's
  stage.
- **Ethical wall at opening (ADR-089):** For whoever holds
  `professional_access.manage`, an "Open it restricted behind the ethical
  wall" option appears in the form, checked by default for a legal case.
  When checked, the case is created restricted from the first moment: only
  its members (including whoever opened it in the manager role) and the
  holders of explicit grants see it in lists or details. Grants are added
  or withdrawn later from the access panel on the "Professional Projects
  and Cases" screen. Without checking, it is created visible to the company
  as it was, and it can be restricted later from the same panel.
- **After opening:** Managing the project or case itself — the team and its
  roles, access status and grants, the conflict check, time records and
  weekly timesheets — is described in the
  [Professional Projects and Cases Guide](professional-projects-en.md).

## 8. Follow-ups (activities), completing and cancelling them

- **Screen:** "Add Follow-up" button on the lead or opportunity card, and
  the "Open Follow-ups" section at the bottom of the screen.
- **Permission:** `crm.activities.manage` to add, edit, complete, and
  cancel, and `crm.view` to view the list.
- **What happens:** A follow-up is a call, meeting, task, or note, with a
  mandatory subject and assignee, and an optional due time and details. It
  is added on a lead that is neither disqualified nor converted, or on an
  opportunity at any stage. The "Open Follow-ups" section shows open
  follow-ups only, ordered by their due time, and from it the "Complete"
  button moves a follow-up to "Completed" (COMPLETED) and the "Cancel"
  button moves it to "Cancelled" (CANCELLED) with a mandatory cancellation
  reason that remains saved in its record, so it disappears from the open
  list in both cases. The "Edit" button on an open follow-up (ADR-088)
  changes its type, subject, details, assignee, and due time.
- **What does not happen:** A cancelled or completed follow-up is not
  deleted from its record, and it is not edited after being completed or
  cancelled. The system does not send a notification or email to the
  assignee and does not create an appointment in their calendar, and
  completing a follow-up does not change the lead's status or the
  opportunity's stage.
