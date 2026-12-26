import { describe, expect, it } from "vitest";
import {
  defaultBodyTemplate,
  defaultSubjectTemplate,
  fillTemplate,
  formatAmount,
  renderReminder,
  unknownPlaceholders,
  type ReminderValues,
} from "../src/sales/collection-reminder-template.js";
import { companyClock, scheduledSkipReason } from "../src/sales/collection-reminder-service.js";

// ADR-140: the reminder text and the scheduling rules that need no database.
const values: ReminderValues = {
  customerName: "شركة <الأمل>",
  companyName: "دار الاختبار",
  pastDue: "1,250.50",
  totalOutstanding: "2,000.00",
  currency: "SAR",
  asOf: "2058-07-31",
  oldestDaysOverdue: "45",
};

describe("collection reminder template (ADR-140)", () => {
  it("fills the known placeholders and keeps the default templates valid", () => {
    expect(fillTemplate("{{customerName}} / {{ pastDue }} {{currency}}", values)).toBe("شركة <الأمل> / 1,250.50 SAR");
    expect(unknownPlaceholders(defaultSubjectTemplate)).toEqual([]);
    expect(unknownPlaceholders(defaultBodyTemplate)).toEqual([]);
  });

  it("names unknown placeholders and stray braces", () => {
    expect(unknownPlaceholders("{{customerName}} {{iban}} {{ secret }}")).toEqual(["iban", "secret"]);
    expect(unknownPlaceholders("مرحبا {{customerName")).toEqual(["{{"]);
  });

  it("escapes customer data in the HTML body and lists every open invoice", () => {
    const rendered = renderReminder({
      subjectTemplate: "تذكير\n{{companyName}}",
      bodyTemplate: "السادة {{customerName}}",
      values,
      lines: [
        { documentNumber: "INV-1", documentDate: "2058-05-01", dueDate: "2058-05-31", daysOverdue: 61, total: "1000.0000", outstanding: "1000.0000" },
        { documentNumber: "INV-2", documentDate: "2058-07-20", dueDate: "2058-08-19", daysOverdue: 0, total: "750.5", outstanding: "750.5" },
      ],
    });
    expect(rendered.subject).toBe("تذكير دار الاختبار");
    expect(rendered.html).toContain("شركة &lt;الأمل&gt;");
    expect(rendered.html).not.toContain("<الأمل>");
    expect(rendered.html).toContain("INV-1");
    expect(rendered.html).toContain("INV-2");
    expect(rendered.text).toContain("INV-2 | 2058-07-20 | 2058-08-19 | — | 750.50 | 750.50");
  });

  it("formats money with grouping and two decimals", () => {
    expect(formatAmount("1234567.005")).toBe("1,234,567.01");
    expect(formatAmount("0")).toBe("0.00");
  });
});

describe("collection reminder schedule (ADR-140)", () => {
  it("reads the company's own date and hour", () => {
    const now = new Date("2058-07-31T22:30:00.000Z");
    expect(companyClock("Asia/Riyadh", now)).toEqual({ date: "2058-08-01", hour: 1 });
    expect(companyClock("UTC", now)).toEqual({ date: "2058-07-31", hour: 22 });
    expect(companyClock("Not/AZone", now)).toEqual({ date: "2058-07-31", hour: 22 });
  });

  const row = { pastDue: "500.0000", oldestDaysOverdue: 10, promise: null, reminderOptedOut: false, hasEmail: true };
  const rules = { firstReminderDays: 7, repeatEveryDays: 7, minPastDueAmount: null, pauseWhilePromised: true };
  it("reminds an overdue customer and explains each skip", () => {
    expect(scheduledSkipReason(row, rules, "2058-07-31", null)).toBeNull();
    expect(scheduledSkipReason({ ...row, reminderOptedOut: true }, rules, "2058-07-31", null)).toBe("CUSTOMER_OPTED_OUT");
    expect(scheduledSkipReason({ ...row, hasEmail: false }, rules, "2058-07-31", null)).toBe("CUSTOMER_HAS_NO_EMAIL");
    expect(scheduledSkipReason({ ...row, oldestDaysOverdue: 6 }, rules, "2058-07-31", null)).toBe("TOO_RECENT_OVERDUE");
    expect(scheduledSkipReason(row, { ...rules, minPastDueAmount: "500.0001" as never }, "2058-07-31", null)).toBe("BELOW_MINIMUM");
    expect(scheduledSkipReason({ ...row, promise: { date: "2058-08-05", amount: "1", status: "PENDING" } }, rules, "2058-07-31", null)).toBe("PROMISE_PENDING");
    expect(scheduledSkipReason({ ...row, promise: { date: "2058-07-05", amount: "1", status: "MISSED" } }, rules, "2058-07-31", null)).toBeNull();
    expect(scheduledSkipReason(row, rules, "2058-07-31", "2058-07-25")).toBe("REMINDED_RECENTLY");
    expect(scheduledSkipReason(row, rules, "2058-07-31", "2058-07-24")).toBeNull();
  });
});
