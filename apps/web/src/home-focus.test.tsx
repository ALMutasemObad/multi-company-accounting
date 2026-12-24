import React from "react";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AuthorizationProvider } from "./authorization-context";
import { I18nProvider, loadLocale } from "./i18n";
import { SystemHomePage } from "./SystemHomePage";
import { SubscriptionUpgradeHome } from "./SubscriptionUpgradeHome";
import { createSubscriptionUpgradeDismissals } from "./subscription-upgrade-dismissal";
import type { CurrentAuthorization, PlatformModuleCode } from "./types";

const modules: PlatformModuleCode[] = ["SALES", "INVENTORY", "TREASURY", "POS", "REPORTING", "CORE_ACCOUNTING", "PURCHASES", "HUMAN_RESOURCES", "PAYROLL", "APPROVALS", "SERVICE_CATALOG", "PROFESSIONAL_PROJECTS", "GENERAL_PROJECTS", "DATA_IMPORT"];
const permissions = [
  "dashboard.view", "approvals.view", "reports.cash_flow.view", "customers.view", "crm.view",
  "sales_invoices.view", "receipts.view", "pos.view", "suppliers.view", "purchase_invoices.view",
  "payments.view", "cash_bank_accounts.view", "manual_journals.view", "fiscal_periods.view",
  "warehouses.view", "costing.view", "hr.employees.view", "attendance.view", "hr.leave.view",
  "employee_expenses.view", "employee_advances.view", "payroll.view", "services.manage",
  "professional_projects.view", "general_projects.view", "companies.view", "settings.manage",
  "currencies.view", "users.view", "subscriptions.view", "data_imports.view", "audit_logs.view",
  "security_events.view",
];

function authorization(granted: string[]): CurrentAuthorization {
  return {
    user: { id: "1", displayName: "Test" },
    selectedCompany: { id: "1", name: "Test Co", timezone: "Asia/Riyadh" },
    permissions: granted,
    modules,
  };
}

describe("home focus (task 53)", () => {
  it("shows one card per navigation group and the guide finish control", async () => {
    await loadLocale("ar");
    const markup = renderToStaticMarkup(
      <I18nProvider><AuthorizationProvider authorization={authorization(permissions)}>
        <SystemHomePage onNavigate={() => undefined} />
      </AuthorizationProvider></I18nProvider>,
    );
    const groupCards = markup.match(/data-home-group=/gu) ?? [];
    expect(groupCards.length).toBeGreaterThan(0);
    expect(groupCards.length).toBe(8);
    expect(markup).toContain("أنهيت الإعداد — إخفاء الدليل");
    expect(markup).toContain("ماذا تريد أن تنجز الآن؟");
  });

  it("hides the subscription card without both subscription permissions", async () => {
    await loadLocale("ar");
    for (const granted of [[], ["subscriptions.view"], ["subscriptions.manage"]]) {
      const markup = renderToStaticMarkup(
        <I18nProvider><AuthorizationProvider authorization={authorization(granted)}>
          <SubscriptionUpgradeHome dismissals={createSubscriptionUpgradeDismissals()} onOpenSubscription={() => undefined} />
        </AuthorizationProvider></I18nProvider>,
      );
      expect(markup).toBe("");
    }
  });
});
