import { beforeAll, describe, expect, it } from "vitest";
import { loadLocale } from "./i18n";
import { notificationMessage, unreadBadge } from "./NotificationBell";

beforeAll(async () => { await loadLocale("ar"); });

describe("NotificationBell helpers", () => {
  it("caps the unread badge and hides it when nothing is unread", () => {
    expect(unreadBadge(0)).toBe("");
    expect(unreadBadge(3)).toBe("3");
    expect(unreadBadge(12)).toBe("9+");
  });

  it("describes each notification by its kind and subject without any amount", () => {
    const message = notificationMessage({ kind: "APPROVAL_REQUESTED", subjectType: "EMPLOYEE_EXPENSE_CLAIM" });
    expect(message).toContain("ينتظر موافقتك");
    expect(message).not.toContain("{subject}");
    expect(notificationMessage({ kind: "APPROVAL_REJECTED", subjectType: "UNKNOWN" })).not.toContain("UNKNOWN");
  });
});
