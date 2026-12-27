# Users, Roles, and Permissions: Who Signs In and What They Can Do

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

The screen is one: "Users and permissions" in the "Administration and
settings" group, titled "Users, roles and permissions", described as roles
being isolated per company and sessions being invalidated as soon as
permissions change. It has three tabs: "Users", "Roles and permissions", and
"My sessions", and each tab appears only for whoever holds its view
permission, so whoever holds one of them sees the screen with a single tab.

## 1. Viewing users, searching, and filtering by status

- **Screen:** The "Users" tab, the table below the search bar.
- **Permission:** `users.view` to view the tab and the list.
- **What happens:** The table shows the user (name and email), the "Linked
  employee" with their number and name or the phrase "Founding or legacy
  account, not linked", the status: "Active" (ACTIVE), "Locked" (LOCKED),
  or "Disabled" (DISABLED), and "Last sign-in" or "Has not signed in yet".
  Searching is by name or email, and a filter list between "All statuses"
  and the three statuses, at twenty users per page.
- **What does not happen:** The list shows no passwords and no roles of each
  user; roles are shown and edited from the "Roles" button on the user's row
  (step 4). Searching does not search by employee number.

## 2. Creating a new user linked to an employee

- **Screen:** The "Users" tab, the "New user" button.
- **Permission:** `users.create`.
- **What happens:** The new account is created for an employee who already
  exists: you choose the "Linked employee" from the list of eligible
  employees (those with no account yet) and enter the email and the
  "Temporary password" (at least 12 characters). The account takes its
  owner's name automatically from the employee record. If there is no
  eligible employee, a note appears that the employee is created first from
  human resources, and the save button stays disabled.
- **What does not happen:** No account is created with a free name without an
  employee from this form, and no new employee record is created from it.
  The system does not send the temporary password to the user; handing it to
  them is done outside the system. Creating the account grants it no role;
  without assigning roles (step 4) the user signs in with no work
  permissions.

## 3. Editing the name and linking a legacy account to an employee

- **Screen:** The "Users" tab, the "Edit" and "Link to employee" buttons on
  the row of a user not linked to an employee.
- **Permission:** `users.update` for editing, and `users.create` with
  `users.update` together for linking.
- **What happens:** "Edit" changes the Arabic and English names of the
  unlinked account. "Link to employee" chooses an eligible employee, so the
  account links to them and the name unifies with the employee record, and
  the employee number and name then appear in the "Linked employee" column.
- **What does not happen:** A user linked to an employee shows neither the
  edit nor the link button; their name is managed from the employee record,
  not from here. Editing does not change the email or the password. The link
  is not undone from this screen after it is done.

## 4. Assigning roles to the user

- **Screen:** The "Users" tab, the "Roles" button on the user's row, opening
  the "{name}'s roles" dialog.
- **Permission:** `roles.view` and `roles.manage` together; without them the
  button does not appear.
- **What happens:** The dialog shows only the active roles, with each role's
  permission count, and those currently assigned ticked. Ticking and
  unticking, then "Save assignment", replaces the user's assignments with
  the ticked set as a whole, and their previous sessions are cancelled, so
  they must sign in again, as the dialog itself warns.
- **What does not happen:** Deactivated roles do not appear in the assignment
  list and are not assigned from here. Saving does not add one role on top of
  the current set but replaces the set; unticking a role withdraws it from
  the user on saving. No other user's role changes, and the role's own
  permissions are not edited from this dialog.

## 5. Disabling a user

- **Screen:** The "Users" tab, the "Disable" button on the row of a user who
  is not disabled.
- **Permission:** `users.disable`.
- **What happens:** The confirmation dialog asks for the disabling reason,
  then the user becomes "Disabled" and their sessions are cancelled, so they
  cannot sign in after that.
- **What does not happen:** Disabling is not deletion; the account stays
  visible in the list and its earlier work stays as it is, and its records
  and role assignments are not deleted from the screen. There is no
  reactivate button on the current screen, so do not disable an account you
  may need back soon. A "Locked" user is a different status from disabled,
  and there is no button on this screen to unlock them.

## 6. Roles: creating, editing, and deactivating

- **Screen:** The "Roles and permissions" tab.
- **Permission:** `roles.view` to view the tab, and `roles.manage` to
  create, edit, and deactivate.
- **What happens:** The table shows the role (name and code, with a "System"
  mark for system roles), the number of assigned users, the number of
  permissions, and the status. The "New role" button opens a form with the
  Arabic and English names and the permission list grouped by module, each
  permission with its Arabic description and its code; ticking chooses the
  role's permissions, and the system generates the role code automatically
  on saving and it stays fixed. "Edit" changes the name and the permission
  set, and the code appears read-only. "Deactivate" asks for a reason, then
  deactivates the role and removes its assignments from users.
- **What does not happen:** System roles are protected: neither the edit nor
  the deactivate button appears for them, as the screen warns, to avoid
  losing administrative access. A deactivated role is not edited and not
  assigned, and there is no reactivate button for it on the screen. Editing
  a role's permissions applies to everyone assigned to it, and their
  sessions are invalidated by the permission change, so they must sign in
  again; do not edit a widely assigned role during work time without warning
  its holders.

## 7. My sessions and cancelling a session

- **Screen:** The "My sessions" tab.
- **Permission:** `auth.sessions.view` to view the tab, and
  `auth.sessions.revoke` to cancel a session.
- **What happens:** The table shows your own account's sessions: the session
  number with a "Current session" mark for your session open now, "Last
  activity", "Expires at", and the status "Active" or "Revoked". The
  "Revoke" button beside an active non-current session cancels it
  immediately.
- **What does not happen:** The tab does not show other users' sessions or
  cancel them; invalidating someone else's sessions is done by changing
  their roles or disabling their account. The current session has no revoke
  button from here, and a revoked session is not restored; its owner signs
  in again.
