import { describe, expect, it } from "vitest";
import { policyDraft, reminderPolicyRequest, unknownReminderPlaceholders, type ReminderPolicy, type ReminderPolicyDraft } from "./CollectionRemindersPanel";

const policy: ReminderPolicy = {
  enabled: false,
  firstReminderDays: 7,
  repeatEveryDays: 7,
  minPastDueAmount: "150.5000",
  pauseWhilePromised: true,
  sendHour: 9,
  subjectTemplate: "تذكير من {{companyName}}",
  bodyTemplate: "السادة {{customerName}}، المتأخر {{pastDue}} {{currency}}.",
  replyToEmail: null,
  lastRunOn: null,
  version: 0,
  updatedAt: null,
  updatedBy: null,
  timezone: "Asia/Riyadh",
  deliveryMode: "LOG",
  placeholders: ["customerName", "companyName", "pastDue", "totalOutstanding", "currency", "asOf", "oldestDaysOverdue"],
};
const draft = (patch: Partial<ReminderPolicyDraft> = {}): ReminderPolicyDraft => ({ ...policyDraft(policy), ...patch });

describe("collection reminder policy requests (ADR-140)", () => {
  it("turns the saved policy into a draft and back into the PUT body", () => {
    expect(policyDraft(policy).minPastDueAmount).toBe("150.5");
    expect(reminderPolicyRequest(draft({ enabled: true, replyToEmail: " ar@example.test " }), 3)).toEqual({
      body: {
        version: 3,
        enabled: true,
        firstReminderDays: 7,
        repeatEveryDays: 7,
        minPastDueAmount: "150.5",
        pauseWhilePromised: true,
        sendHour: 9,
        subjectTemplate: policy.subjectTemplate,
        bodyTemplate: policy.bodyTemplate,
        replyToEmail: "ar@example.test",
      },
    });
    expect(reminderPolicyRequest(draft({ minPastDueAmount: "" }), 0)).toEqual({ body: expect.objectContaining({ minPastDueAmount: null, replyToEmail: null }) });
  });

  it("names the first problem before anything is sent", () => {
    expect(reminderPolicyRequest(draft({ firstReminderDays: "0" }), 0)).toEqual({ error: "collectionReminders.errorDays" });
    expect(reminderPolicyRequest(draft({ repeatEveryDays: "91" }), 0)).toEqual({ error: "collectionReminders.errorRepeat" });
    expect(reminderPolicyRequest(draft({ sendHour: "24" }), 0)).toEqual({ error: "collectionReminders.errorHour" });
    expect(reminderPolicyRequest(draft({ minPastDueAmount: "0.0000" }), 0)).toEqual({ error: "collectionReminders.errorMinimum" });
    expect(reminderPolicyRequest(draft({ subjectTemplate: " a " }), 0)).toEqual({ error: "collectionReminders.errorSubject" });
    expect(reminderPolicyRequest(draft({ bodyTemplate: "قصير" }), 0)).toEqual({ error: "collectionReminders.errorBody" });
    expect(reminderPolicyRequest(draft({ bodyTemplate: "مرحبا {{iban}} يا عميل" }), 0)).toEqual({ error: "collectionReminders.errorPlaceholder" });
    expect(reminderPolicyRequest(draft({ replyToEmail: "not-an-email" }), 0)).toEqual({ error: "collectionReminders.errorReplyTo" });
  });

  it("finds unknown placeholders the server would refuse", () => {
    expect(unknownReminderPlaceholders("{{ customerName }} {{asOf}}")).toEqual([]);
    expect(unknownReminderPlaceholders("{{customerName}} {{secret}} {{")).toEqual(["secret", "{{"]);
  });
});
