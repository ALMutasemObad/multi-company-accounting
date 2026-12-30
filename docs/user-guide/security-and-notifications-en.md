# Two-Step Verification and the Notification Center

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

## 1. Turning on two-step verification

- **Screen:** "Account security", the "Two-step verification with an
  authenticator app" panel, the "Start setup" button.
- **Permission:** A completed sign-in session for the user themselves; no
  administrative permission, and nobody can turn it on for someone else's
  account.
- **What happens:** The system shows an add link and a key to type manually
  into an authenticator app on your phone. Verification becomes active
  only after a correct code from the app is entered and confirmed, so you
  are not locked out of your account by a key you did not save. On
  confirmation, ten recovery codes appear once only (step 3).
- **What does not happen:** Starting setup alone does not change how you
  sign in, and starting a new setup before confirmation replaces the
  previous unconfirmed key. If a message appears that verification is not
  configured on this server, turning it on is unavailable until the system
  operator configures it, and there is no bypass from the screen.

## 2. Signing in with two-step verification

- **Screen:** The sign-in screen, after the password or signing in through
  Google or Apple.
- **Permission:** Correct sign-in credentials, then a code from the
  authenticator app.
- **What happens:** After the first step is correct, the system asks for a
  six-digit code from the app before opening any screen; social sign-in
  does not bypass this step. The code is valid for a short window, the
  previous or next step's code is accepted for possible phone clock
  difference, and each code is used once, so it does not work a second
  time even if it is still displayed. When needed, a recovery code is
  entered instead of the app code.
- **What does not happen:** Five wrong attempts on the same challenge cancel
  the sign-in attempt and return you to its start, and each wrong attempt
  counts as a failed sign-in attempt on the account, so the existing
  account lock policy applies. There are no text messages and no security
  keys in the system now; the means are the authenticator app and recovery
  codes only.

## 3. Recovery codes

- **Screen:** "Account security", the two-step verification panel, at
  turn-on or the "New recovery codes" button.
- **Permission:** A completed session, and renewing the codes requires a
  correct code from the app.
- **What happens:** Ten codes appear once only at turn-on or renewal; save
  them in a safe place outside the phone. Each code signs you in once if
  you lose your phone, and the panel shows the number of codes remaining.
  Renewal cancels all the old codes and issues ten new ones.
- **What does not happen:** The codes are not shown a second time after
  closing them, and the system operator cannot read them to you. Using a
  recovery code does not turn off two-step verification; it stays on and
  you need to set up the app again or renew the codes after signing in.

## 4. Turning off two-step verification

- **Screen:** "Account security", the two-step verification panel, the
  "Turn off two-step verification" button.
- **Permission:** A completed session and a correct code from the app or a
  recovery code.
- **What happens:** Verification is turned off and the recovery codes are
  deleted, the password or social sign-in alone become enough to sign in
  again, and the turn-off is recorded in the security events.
- **What does not happen:** There is no turn-off without a correct code,
  and no reset by a system administrator for whoever lost both their phone
  and their codes in the system now; protecting the recovery codes is the
  way back. Verification is optional for each user for themselves; there is
  no enforcement on a role or a whole company now, and turning it on for
  your account covers your sign-in to all your companies.

## 5. The notifications bell

- **Screen:** The bell in the top bar, inside the selected company.
- **Permission:** A sign-in session and a selected company only; each user
  sees only their own notifications.
- **What happens:** The bell shows the number of unread notifications and
  refreshes itself every minute while the page is visible. Opening it
  shows the latest notifications, and "Mark all as read" zeroes the count.
  Clicking a notification marks it read and opens the approvals inbox for
  whoever holds `approvals.view`.
- **What does not happen:** Notifications are specific to the selected
  company; switching company shows the new company's notifications and
  count. There is no deleting notifications and no off preferences for
  their kinds now, and no email notifications; the center is inside the
  application only.

## 6. Approval request notifications

- **Screen:** The notifications bell, and their text is the request kind
  and its status only.
- **Permission:** They reach whoever holds `approvals.decide` with an
  active role in the company, and payroll requests also reach whoever
  holds `payroll.view` with it.
- **What happens:** When an approval request is created — payroll, fiscal
  close, a timesheet, or an expense claim — a "a new request is waiting
  for your approval" notification reaches every eligible approver except
  the request submitter themselves. At the decision, the submitter alone
  receives a notification of approval or of the request being returned for
  correction, if they are still an active member of the company.
- **What does not happen:** The notification text carries no amounts, no
  salaries, and no rejection reason; the details are inside the approvals
  inbox for whoever holds permission to open the request. The notification
  approves and rejects nothing by itself, it does not reach whoever does
  not hold the decision permission, and redelivering the same event does
  not repeat the notification.
