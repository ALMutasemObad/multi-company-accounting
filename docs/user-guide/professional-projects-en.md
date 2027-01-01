# Client Projects and Cases: Creation, Team, Ethical Wall, and Time

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

There is one entry: "Project management" in the "Projects and services"
group. Its list brings internal and client projects together and is described
in the [Internal Projects Guide](general-projects-en.md). A "Client project" is
a matter, a consulting engagement, or a service project for a client, shown as
"For a client" in the "Project type" column. Opening one from the list shows
the "Client projects and matters" page: the "Conflict-of-interest checks"
panel, the project details and its team, the "Case Ethical Wall" panel, the
"Time Log", and "My Weekly Timesheets". The "Back to projects" button returns
to the list. Viewing requires the `professional_projects.view` permission and
the client projects module in the company's subscription. Opening a project or
case from a won CRM opportunity is described in the
[Business Development (CRM) Guide](crm-en.md); this guide covers the project
itself after it is opened, and creating it directly from "Project management".

## 1. Creating the project or case directly

- **Screen:** "Project management", "New project" button at the top of the
  page, then "Client project" when asked "What kind of project?", which opens
  the "Create client project" form. The question does not appear when this is
  the only type you can create.
- **Permission:** `professional_projects.view` to view, and
  `professional_projects.manage` to create.
- **What happens:** You choose an existing sales customer (mandatory), enter
  the Arabic name (mandatory) and the English name optionally, the work
  type: "Legal case or file", "Consulting engagement", or "Service
  project", the billing model (time and materials, fixed fees, or
  non-billable), the start date, an optional target completion date that
  does not precede the start, and an optional scope description. The
  project is created with status "Active" (ACTIVE) and a system-generated
  code, and whoever created it is recorded as a member of it in the
  "Project Manager" role.
- **What does not happen:** No new customer is created from this form; the
  customer must already exist. Creation does not create an invoice,
  accounting entry, contract, or hourly rate; those are separate later
  steps. The project is not opened restricted automatically merely for
  being a legal case; restriction at opening is an explicit choice (step 4).

## 2. Members and their roles

- **Screen:** Selected project details, "Project Team" section.
- **Permission:** `professional_projects.manage` to assign and end an
  assignment.
- **What happens:** "Assign Member" adds a user from the company's users in
  one of three roles: "Project Manager" (MANAGER), "Professional"
  (PROFESSIONAL), or "Reviewer" (REVIEWER). "End Assignment" requires
  writing a reason, so the assignment becomes ended and remains visible in
  the list as an "Ended assignment" with its date. At least one active
  manager must remain; ending the assignment of the last active manager is
  refused, as is ending the assignment of a member who has open tasks in
  the project plan.
- **What does not happen:** Membership does not create a company-level role
  or permission; project roles describe the member's position in this
  project only, and screen permissions remain with the general role
  permissions. Ending an assignment does not delete the time records the
  member recorded and does not erase their history. A member whose
  assignment has ended is no longer an active member, so the old assignment
  does not grant them sight of a restricted case (the next step).

## 3. Access status: company-wide or restricted, and grants and their withdrawal (ADR-011)

- **Screen:** Selected project details, "Case Ethical Wall" panel,
  containing "Case Policy", "Explicit Access Grant", and the grants list.
- **Permission:** `professional_access.manage` to view the panel, change
  the status, grant, and withdraw.
- **What happens:** Each project has one of two "access scopes": "All
  authorized company users" (COMPANY), so everyone who holds the required
  screen permission inside the company sees it; or "Restricted to the case
  team and grants" (RESTRICTED), so only an active member of the project or
  the holder of a valid explicit access grant sees it, and on top of that
  the screen permission itself; access is the intersection of the two
  conditions, not either one. Changing the status from "Save Policy"
  requires the "reason for change". "Grant Access" gives a specific user an
  explicit grant with a written reason ("grant reason"), and it appears in
  the list as "Valid" with its date and reason; whoever has a valid grant
  is not granted a second one. "Withdraw Access" requires a reason, so the
  grant becomes "Withdrawn" and remains in the list with the withdrawal
  date and its reason, and its holder loses sight from subsequent
  transactions unless they are an active member. A restricted case not
  visible to a user does not appear in their lists or aggregations, and
  requesting it directly returns "Not found" as if it did not exist, so the
  response does not reveal its existence, name, or customer.
- **What does not happen:** The `professional_access.manage` permission
  manages the policy and does not cross the wall; whoever manages the
  grants of a restricted case in which they are neither a member nor a
  grant holder does not see it by that alone, and there is no silent
  emergency access (Break-glass) in the current system. A grant does not
  create team membership, a role, or a screen permission; a grant holder
  without `professional_projects.view` does not see the case. Changing the
  status or withdrawing a grant does not delete the project, its time, or
  its contracts, and does not change any previous entry or invoice.

## 4. Opening the case restricted from the moment of its creation (ADR-089)

- **Screen:** The "Create client project" form on this screen, and
  likewise the "Open a Project or Case" form from the won opportunity on
  the "Business Development" screen; the option in both is "Open it
  restricted behind the ethical wall".
- **Permission:** `professional_projects.manage` to create, and
  `professional_access.manage` additionally to request restriction at
  opening; and from the opportunity, `crm.convert` is required with them as
  in the CRM guide. The option does not appear at all for whoever does not
  hold `professional_access.manage`.
- **What happens:** The option is checked by default when "Legal case or
  file" is chosen and unchecked for others, and its checking can be changed
  before creation. When checked, the project is created with the status
  "Restricted to the case team and grants" (RESTRICTED) at the very moment
  of its creation, with the membership of whoever opened it in the "Project
  Manager" role, so there is no moment when it is visible to the whole
  company. Grants are added or withdrawn later from the "Case Ethical Wall"
  panel (step 3).
- **What does not happen:** Without checking, the project is created with
  the status "All authorized company users" (COMPANY) as it was, and it can
  be restricted later from the same panel, but it is visible to authorized
  users in the period between creation and restriction. Restriction at
  opening does not add other members inside the creation command; the team
  is assigned after creation (step 2). It does not make the conflict of
  interest check mandatory; that is an independent decision (the next
  step).

## 5. Linking a conflict of interest check to the case (ADR-081)

- **Screen:** The "Conflict-of-interest checks" panel to create the check and
  decide it, opened from the button of the same name at the top of "Project
  management" before any project exists, or from a client project's page; and the
  "Permitted conflict check" choice in the case creation form to link it at
  opening.
- **Permission:** `professional_conflict_checks.view` to view the panel and
  the list of checks in the creation form,
  `professional_conflict_checks.manage` to create the check and re-run its
  search, and `professional_conflict_checks.decide` for the allow or refuse
  decision. The linking field in the creation form is named "Permitted
  conflict check (for legal cases)".
- **What happens:** "New Conflict Check" records the case subject and an
  optional customer (or "A new client who is not yet a customer") and its
  parties: at least one client, an opponent, and a related party, with
  alternate names for each party. "Save and Run Search" searches for
  candidate matches in the parties of previous checks and in customer
  names, and shows them for review; the search can be re-run while the
  check awaits the decision. The decision "Allow opening the case" or
  "Refuse the case" requires a reason of at least 10 characters and is
  final. When creating a legal case, the list shows the permitted (CLEARED)
  unused checks for which no more than 90 days have passed since the
  permission decision; if you choose a check, the system re-verifies at
  opening: permitted, recent within 90 days, unused, and for the same
  customer if the check has a customer, then links it to the case so it
  does not open another case, and "The case opened with it" appears in the
  check.
- **What does not happen:** Choosing "Without a conflict check" also opens
  the legal case in the current system; the check is not mandatory for
  opening the case, and whoever does not hold the permission to view checks
  does not see the choice at all and opens without a check. A conflict
  check is not accepted for anything other than a legal case. The matches
  are candidates for review, not an automatic judgment that a conflict
  exists; the system does not decide the conflict by itself, and the
  decision is for an authorized person with a written reason. Linking the
  check does not make the case restricted automatically; the access status
  is its own independent decision (steps 3 and 4).

## 6. Time log and weekly timesheets in brief

- **Screen:** Selected project details, "Time Log" section; and the "My
  Weekly Timesheets" section on the same screen.
- **Permission:** `professional_time.view` to view time records,
  `professional_time.log` to log time and edit and delete the personal
  record, `professional_timesheets.view` to view the weekly periods, and
  `professional_timesheets.submit` to create the personal period and submit
  it for approval.
- **What happens:** "Log Time" for an active member in an active project
  enters the work date, minutes, and work description, and optionally a
  task from the project plan (or "Time not linked to a task"), and a
  "Billable" flag; a non-billable project does not accept billable time.
  The section shows the total time and the billable part of it. "My Weekly
  Timesheets" collects your time across projects in a period from Sunday to
  Saturday: "Create Week" creates an "Open" (OPEN) period starting on a
  Sunday, and "Submit for Approval" is available for a period containing
  entries, so it sends it to the approvals inbox and it becomes "Awaiting
  Approval" (AWAITING_APPROVAL), then "Approved" (APPROVED) after the
  reviewer's decision. The week's entries freeze during review and after
  approval, so they appear "View only".
- **What does not happen:** Logging time alone does not create an invoice
  or entry; billing is a separate step that takes only the billable entries
  inside an approved weekly period. Submitting the week does not approve it
  by itself; approval is a reviewer's decision in the approvals inbox. A
  week without entries is not submitted. Deleting a time record before its
  week freezes requires a reason and is audited, and does not delete the
  weekly timesheet itself.
