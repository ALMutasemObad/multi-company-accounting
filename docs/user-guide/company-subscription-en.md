# Subscription and Plan: Status, Usage, Change Requests, and Billing

This guide describes the screens as they are in the system now. Each step
states the screen, the required permission, what actually happens, and what
does not happen, so that no effect is assumed where none exists.

The screen is one: "Subscription & plan" in the "Administration and settings"
group, for a selected company. Its sections from the top: the current plan
cards, "Subscription usage", "Current plan modules", a notice of a pending or
scheduled change if any, the "Choose a plan" form, "Invoices and online
payment", and "Subscription history" below them. The names and fees shown
come from your company's plan and its published version; this guide mentions
no price because it differs by plan and version, and what appears on your
screen is the reference.

## 1. The current plan and subscription status

- **Screen:** "Subscription & plan", the three cards at the top of the page,
  and the "Refresh" button.
- **Permission:** `subscriptions.view` to open the screen and all its display
  sections.
- **What happens:** The cards show the "Current plan" with its name, code, and
  version, the "Subscription status" (trial, active, overdue, suspended, or
  cancelled) with "Trial until" its date or "No active trial", and the
  "Recurring fee" as recorded for your company's plan with its cycle
  (monthly, quarterly, or yearly) or "Not priced" if it is not priced. The
  "Refresh" button re-reads the latest status.
- **What does not happen:** "Not priced" does not mean free; it means the fee
  is not configured in the displayed version. Display alone does not change
  the plan or the status, and refreshing the page sends no request and no
  payment.

## 2. Subscription usage and quotas

- **Screen:** The "Subscription usage" section below the cards, and its
  "Refresh" button.
- **Permission:** `subscriptions.view`.
- **What happens:** The section shows the plan name and cycle, the measurement
  start time, and the statistical documents period, and three measures:
  "Users", "Employees", and "Posted documents". Each measure has the
  "Measured usage", the "Recorded quota", and its status (within quota,
  reached quota, over quota, quota not configured, or comparison unknown),
  and "Remaining" or "Over quota" when the comparison is confirmed.
- **What does not happen:** This is an approximately synchronised statistical
  reading, as the screen warns: it is not an invoice, not fees due, and not a
  blocking decision, and no subscription or document changes by it. The
  absence of a quota ("not configured") does not mean zero and not unlimited
  use, and "unknown" in usage does not mean zero. If the documents quota
  period is unconfirmed, neither remaining nor excess is calculated for it,
  and a yearly cycle does not mean a monthly quota.

## 3. Current plan modules

- **Screen:** The "Current plan modules" section after usage.
- **Permission:** `subscriptions.view` to view it.
- **What happens:** It shows the current plan version's modules and the
  entitlements recorded for the company, with filtering between "All",
  "Included", "Optional", and "Current add-ons"; a module may appear in more
  than one classification because included and optional describe its place in
  the version while add-on describes the source of the current entitlement.
  The section warns if there is a request under review or a scheduled change,
  and of this version's self-service change policy.
- **What does not happen:** Display grants no module and cancels none; the
  commercial entitlement is separate from user permissions, and the final
  decision is the server's. Modules of a request under review are not
  effective entitlements because of the request, and a scheduled change does
  not replace the current status before it takes effect. Changing modules is
  done through a plan change request in the next step, not from this section.

## 4. Choosing a plan, reviewing the change, and sending the request

- **Screen:** The "Choose a plan" form on the same screen.
- **Permission:** `subscriptions.manage`; without it the form does not appear
  at all, and the display sections remain for whoever holds
  `subscriptions.view`.
- **What happens:** Only published versions allowing a clear activation policy
  appear in the "Plan" list, each plan with its name and displayed recurring
  fee or "Not priced", with paging between plan pages if there are many.
  Choosing a plan shows its description and activation policy (request and
  approval, immediate activation for free only, or not available
  self-service), and the "Optional modules" available in it appear for
  choosing; choosing a module brings in the optional modules it depends on,
  and unchoosing it unchooses what depends on it, and each module has its
  displayed extra fee or "Not configured; it does not mean it is free". The
  "Review change" button shows a summary of the plan, its version, the
  add-ons, and the displayed values, and nothing is sent before ticking the
  review acknowledgement and pressing "Confirm and send request"; the "Edit
  selection" button returns you to choosing without sending. If there are no
  available plans, a message to that effect appears and no sending form.
- **What does not happen:** Sending the request is not applying the plan and
  not collecting a payment: the result is either a recorded request awaiting
  approval, or a server acceptance calling for reviewing the current and
  scheduled status, and acceptance does not mean the plan starts immediately.
  A paid change stays pending until the payment provider proves its result;
  the browser returning alone does not activate it. An existing pending or
  scheduled change is not cancelled by this form and its application is not
  assumed.

## 5. The pending or scheduled change and an unconfirmed attempt result

- **Screen:** The "Change request awaiting approval" or "Scheduled change"
  section on the screen, and the attempt result messages inside the choose a
  plan form.
- **Permission:** Display with `subscriptions.view`, and attempt actions with
  `subscriptions.manage`.
- **What happens:** The section shows the change plan's name and its displayed
  fee, and the scheduled one's effective time, "Will become effective on" its
  date. While sending the request, a wait appears with a "Stop waiting"
  button, and after it buttons according to the result: "Read the latest
  status only" without resending, or at an unknown result "Explicitly resend
  the same attempt" with its same request, not a new request, or "Start a new
  review after reading the status" after the result is settled.
- **What does not happen:** "Stop waiting" does not cancel a request that
  reached the server or a payment at the provider. An unknown result means
  the request may have succeeded or not; do not resend a new request and do
  not close or reload the browser during recovery, because the attempt is
  kept in the page memory, and refresh the status first. If the company
  context cannot be verified, sending and resending are blocked until you
  read the status again for the correct company.

## 6. Subscription invoices and payment attempts

- **Screen:** The "Invoices and online payment" section, and the
  "Subscription invoices" and "Payment attempts" panels.
- **Permission:** `subscriptions.view` to view, and `subscriptions.manage`
  for the pay, cancel, and retry buttons.
- **What happens:** The invoices show their number, issue and due dates,
  amounts, remaining and refunded if any, their status (issued, partially
  paid, paid, overdue, or cancelled), and the latest payment attempt status,
  with filtering by status and paging. The "Pay now" button appears for a
  non-cancelled invoice with a positive remaining amount whenever online
  payment is enabled, and takes you to the provider's payment page. The
  attempts show the invoice number, amount, provider, and their status
  (payment session, processing, paid, failed, cancelled, or refunded) and
  last update, with filtering by status, and "Continue payment", "Cancel
  attempt", or "Retry" buttons according to each attempt's status. The "Read
  the current billing status" button refreshes the lists read-only.
- **What does not happen:** The system does not collect card data or store it;
  payment is done at the provider. If online payment is not enabled in the
  environment, the invoices stay for display only with no pay button. Reading
  the status or refreshing the lists is not repaying and not cancelling, and
  stopping waiting for a billing command response does not cancel the command
  or the payment at the provider. Successfully opening the payment page or
  returning from it does not prove payment; the status recorded from the
  provider in the attempts is the reference, and a new payment is not started
  if the payment page cannot be opened after the command succeeds; instead
  read the status and use the displayed continue link.

## 7. Subscription history

- **Screen:** The "Subscription history" section at the bottom of the screen.
- **Permission:** `subscriptions.view`.
- **What happens:** It shows a fixed record of requests and decisions: the
  plan, its code and version, the "Status" (awaiting approval, approved,
  rejected, or cancelled), the "Request time", and the "Effective time" if
  decided.
- **What does not happen:** The history is read-only; there is no cancelling
  or editing an earlier request from this section, and the absence of an
  effective time means it is not decided yet, not that it is immediate.
