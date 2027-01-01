# Internal Projects: The List, the Project, Its Stages, Tasks, and Team

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

There is one entry: "Project management" in the "Projects and services" group,
with one list for internal and client projects. An "Internal project" organises
work inside the company; a "Client project" is a matter, consultation, or
service for a client, described in [its guide](professional-projects-en.md).
Opening an internal project shows its page, where everything is sequenced by
selection: the details, team, and comments, then "Project phases", then the
selected phase's tasks, then the selected task's dependencies and assignments.

## 1. The project list, searching, and filters

- **Screen:** "Project management".
- **Permission:** `general_projects.view` for internal projects and
  `professional_projects.view` for client projects, each with its module in the
  company's subscription. A type you do not have appears neither in the list
  nor in its filter.
- **What happens:** The table shows the project's name and code, the "Project
  type" ("Internal" or "For a client"), its status, its start and target end
  dates, and the "Manager", who is the project's active manager, newest first,
  at ten projects per page. Search by name or code, and filter by type and
  status ("Draft" exists for internal projects only). Choosing "Internal" shows
  the "Project scope" list: "All projects", "My team" (those whose team you are
  a member of), and "Following" (those you follow without necessarily being a
  member). Clicking a project name opens its page, and "Back to projects"
  returns. If one type cannot be loaded, the other stays listed with a notice
  and a retry button.
- **What does not happen:** The list shows no completion percentage, budget, or
  costs. Changing the filters does not change your membership or following; it
  is merely a display filter. Saved links to the two former pages open this
  list with the matching type filter.

## 2. Creating a project and editing its data

- **Screen:** The "New project" button at the top of "Project management", then
  "Internal project" when asked "What kind of project?", and the edit form
  inside the project's details. The question does not appear when this is the
  only type you can create.
- **Permission:** `general_projects.manage` to create and edit. Choosing the
  customer also requires `customers.view`; without it the customer list is
  disabled.
- **What happens:** Creation requires the "Project name" and the "Project
  manager", an employee searched for and chosen from the list, and the
  "Customer (optional)" searched for and chosen or left empty. The project is
  created with a system-generated code and "Draft" status, and its chosen
  manager is its first team member with the "Manager" role. Editing from the
  details changes the name, description, and customer (adding or removing) as
  long as the project is not completed and not cancelled.
- **What does not happen:** Creation does not activate the project; it stays a
  draft until you move it to "Active" (step 3), and it creates no stages or
  tasks automatically, no invoice, no entry, and no commitment towards the
  chosen customer. The project manager is an employee from the employee
  register, not necessarily a system user, and appointing them here grants
  them no sign-in permissions.

## 3. Project statuses and the decision reason

- **Screen:** Project details, the "Decision reason" field and the status
  buttons beside it.
- **Permission:** `general_projects.manage`.
- **What happens:** The available transitions according to the current status:
  from "Draft" to "Active" or "Cancelled", from "Active" to "On hold",
  "Completed", or "Cancelled", and from "On hold" to "Active" or "Cancelled".
  "Completed" and "Cancelled" are final, with no buttons after them. The
  decision reason is required, at least ten characters, at cancellation, at
  putting on hold, and at resuming from hold, and the same field is used for
  the reasons for unassigning a member, removing a dependency, or cancelling
  a stage or task in the following steps, so write it before pressing the
  intended button.
- **What does not happen:** Completing or cancelling the project does not
  delete its stages, tasks, and comments, but it locks editing, assignment,
  adding stages and tasks, and comments from the screen. Putting on hold does
  not change the existing stage and task statuses, but task progress requires
  an active project as in step 6. There is no reopening a completed or
  cancelled project from this screen.

## 4. The project team: assigning and unassigning a member

- **Screen:** Project details, the member list and the assignment form below
  it.
- **Permission:** `general_projects.manage`, and the project not completed and
  not cancelled.
- **What happens:** Each member is shown with their employee number, name, and
  role: "Manager" or "Contributor", and one whose assignment is deactivated
  appears with a dash mark. The assignment form searches for the "Team
  employee" and chooses them with the "Role", then the "Assign member" button.
  The "Unassign" button beside an active member requires a decision reason of
  at least ten characters in the field mentioned in step 3.
- **What does not happen:** Assigning a member creates no user account for them
  and grants them no system permissions; screen permissions come from their
  roles in user management. Unassigning does not delete the member from the
  list or touch tasks assigned to them earlier in their record, but they leave
  the active members, so they are not assigned to new tasks.

## 5. Stages: adding, editing, and statuses

- **Screen:** The "Project stages" section in the project details, and the
  "Edit stage" form when a stage is selected.
- **Permission:** `general_projects.manage` to add, edit, and change statuses.
- **What happens:** "Add stage" with its name only creates a sequentially
  numbered stage with "Planned" status, as long as the project is not
  completed and not cancelled. Selecting the stage opens its editing (name,
  description, "Planned start date", and "Stage end date") and its tasks.
  Stage statuses change only while the project is "Active": from "Planned" to
  "In progress" or "Cancelled", and from "In progress" to "Completed" or
  "Cancelled", and cancelling a stage requires a decision reason of at least
  ten characters. "Completed" and "Cancelled" are final.
- **What does not happen:** Adding a stage creates no tasks, and completing a
  stage does not complete its tasks automatically or open the next stage; each
  transition is an explicit decision with its button. Stages are ordered by
  the sequence they were created in, and there is no drag reordering on the
  current screen. A completed or cancelled stage is not edited and no tasks
  are added to it.

## 6. Tasks: adding, editing, and progress

- **Screen:** The "Stage tasks" section after selecting a stage, and the "Edit
  task" form when a task is selected.
- **Permission:** `general_projects.manage` to add, edit, and change all
  statuses. The holder of `general_projects.progress` can advance the status
  of a task assigned to them that is advanceable in their name, without
  cancelling it, and without adding or editing.
- **What happens:** "Add task" with its name only creates a task numbered
  within the stage, with "Not started" status and "Normal" priority. Editing
  changes the name, description, "Priority" (low, normal, high, or urgent),
  the planned start date, and the "Task due date". Task statuses change only
  while the project is "Active": from "Not started" to "In progress",
  "Blocked", or "Cancelled", from "In progress" to "Blocked", "Completed", or
  "Cancelled", and from "Blocked" to "Not started" or "Cancelled". Blocking,
  cancelling, and returning from blocked require a decision reason of at least
  ten characters. Starting a task "In progress" requires its stage to be "In
  progress" and that it is not blocked by a dependency (step 7), and beside a
  blocked one a "Waiting for an earlier task to complete" notice appears.
- **What does not happen:** Completing a task does not complete its stage or
  its project, and does not start the next task automatically. Priority and due
  date are for organisation and follow-up; the system sends no notice when the
  due date approaches and does not change the status when it passes. A
  completed or cancelled task is not edited, not assigned, and not linked to a
  new dependency.

## 7. Task dependencies and task assignments

- **Screen:** The "Task dependencies" and "Task assignments" sections after
  selecting a task.
- **Permission:** `general_projects.manage` to add, remove, assign, and
  unassign.
- **What happens:** A dependency links the selected task to an earlier task
  searched for and chosen from the project's non-completed, non-cancelled
  tasks, appearing in the form "earlier ← selected", and the selected stays
  blocked from starting until the earlier completes. "Remove dependency"
  requires a decision reason of at least ten characters, and the removed
  dependency stays visible with a "Removed" mark. Task assignment chooses an
  active member of the project team and their role in the task: "Responsible"
  or "Participant", with the "Assign to task" button, and unassigning requires
  the same decision reason and stays visible with a dash mark.
- **What does not happen:** A dependency moves no dates and reschedules
  nothing; its effect is only blocking the later task from starting. A task
  does not depend on itself, and no dependency is added to a completed or
  cancelled task. Assigning a task grants the member no system permissions,
  and unassigning it does not change the task status.

## 8. Following the project and comments

- **Screen:** The "Follow project" or "Unfollow" button at the top of the
  details, and the "Project comments" section in them.
- **Permission:** `general_projects.follow` to follow and unfollow, and
  `general_projects.comment` to add a comment. Display with
  `general_projects.view`.
- **What happens:** Following shows the project in your "Following" scope, and
  following a completed or cancelled project is not started, while unfollowing
  is available in any status. Comments show the author, comment time, and its
  text, and the linked task if the comment is on it. The "Add comment" form
  chooses the "Comment target": the project itself, or the currently selected
  task if it is not completed and not cancelled, then the comment text.
- **What does not happen:** Following does not make you a team member and
  grants you no permissions, and the system sends no notifications to followers
  or team members when the project changes or a comment is added on the current
  screen. A comment is not edited or deleted from the screen after adding it,
  and there are no comments on a completed or cancelled project.
