import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createTranslator, loadLocale, localeDetails, type Locale } from "./i18n/core";
import { groupNavigationItems, navigationGroups, navigationItems, systemGroups } from "./app-navigation";
import { readCollapsedGroups, SidebarNavigation } from "./SidebarNavigation";

const state = vi.hoisted(() => ({ locale: "ar" as Locale, stored: null as string | null }));
vi.mock("./i18n", async (original) => ({
  ...await original<typeof import("./i18n")>(),
  useI18n: () => ({ locale: state.locale, dir: localeDetails[state.locale].dir, intlLocale: localeDetails[state.locale].intl, t: createTranslator(state.locale) }),
}));
vi.mock("./safe-local-storage", () => ({
  readLocalStorageItem: () => state.stored,
  writeLocalStorageItem: () => undefined,
}));
beforeAll(async () => { for (const locale of ["ar", "en", "hi", "ur"] as const) await loadLocale(locale); });

const companyItems = navigationItems.filter((item) => !item.platformOnly && !item.organizationOnly);

describe("sidebar groups (ADR-130)", () => {
  it("puts every company page in exactly one known group", () => {
    const known = new Set(navigationGroups.map((group) => group.id));
    for (const item of companyItems) expect(known.has(item.group!), item.view).toBe(true);
    const grouped = groupNavigationItems(companyItems).flatMap((section) => section.items.map((item) => item.view));
    expect(grouped.sort()).toEqual(companyItems.map((item) => item.view).sort());
  });

  it("drops groups that have no visible page", () => {
    const visible = companyItems.filter((item) => ["home", "sales", "payroll"].includes(item.view));
    expect(groupNavigationItems(visible).map((section) => section.id)).toEqual(["overview", "sales", "people"]);
  });

  it("uses the sidebar groups on the home page too", () => {
    expect(systemGroups.map((group) => group.key)).toEqual(navigationGroups.map((group) => group.id));
    expect(systemGroups.flatMap((group) => group.modules).some((item) => item.view === "home")).toBe(false);
    expect(systemGroups.find((group) => group.key === "administration")!.modules.some((item) => item.view === "organizationOwner")).toBe(true);
  });

  it.each(["ar", "en", "hi", "ur"] as const)("names every group and its home description in %s", (locale) => {
    const t = createTranslator(locale);
    for (const group of systemGroups) {
      expect(t(group.title)).not.toBe(group.title);
      expect(t(group.description)).not.toBe(group.description);
    }
  });

  it("keeps the group of the open page unfolded even when the user folded it", () => {
    state.locale = "ar";
    state.stored = JSON.stringify(["sales", "people", "unknown"]);
    const html = renderToStaticMarkup(<SidebarNavigation items={companyItems} activeView="sales" userId="1" onNavigate={() => undefined} />);
    expect(html).toContain("المبيعات والعملاء");
    expect(html).toMatch(/id="sidebar-group-sales" class="sidebar-group-items">/);
    expect(html).toMatch(/id="sidebar-group-people" class="sidebar-group-items" hidden="">/);
    expect(html).toContain('data-view="payroll"');
    expect(html).toContain('aria-current="page"');
  });

  it("ignores unreadable or unknown stored groups", () => {
    state.stored = "not json";
    expect([...readCollapsedGroups("key")]).toEqual([]);
    state.stored = JSON.stringify(["finance", 4, "nope"]);
    expect([...readCollapsedGroups("key")]).toEqual(["finance"]);
  });
});
