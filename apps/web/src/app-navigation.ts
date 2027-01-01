import type { TranslationKey } from "./i18n";
import type { IconName } from "./ui";
import { accountPermissionPolicies } from "./account-permission-policies";
import { allows, type PermissionPolicy } from "./authorization";
import { adminPermissionPolicies } from "./admin-permission-policies";
import type { PlatformModuleCode } from './types';

export type View =
  | "home"
  | "dashboard"
  | "organizationOwner"
  | "platform"
  | "platformSubscriptions"
  | "subscription"
  | "pos"
  | "customers"
  | "crm"
  | "services"
  | "projects"
  | "payroll"
  | "humanResources"
  | "employeeExpenses"
  | "employeeAdvances"
  | "attendance"
  | "leaveRequests"
  | "sales"
  | "receipts"
  | "suppliers"
  | "purchases"
  | "payments"
  | "journals"
  | "fiscal"
  | "approvals"
  | "accounts"
  | "treasury"
  | "inventory"
  | "reports"
  | "costing"
  | "imports"
  | "admin"
  | "audit"
  | "security"
  | "accountSecurity"
  | "settings";

/** ADR-130: the company's modules are shown in the sidebar under task-based groups
 * instead of one flat list. Order inside a group follows navigationItems. */
export type NavigationGroup =
  | "overview"
  | "sales"
  | "purchases"
  | "finance"
  | "inventory"
  | "people"
  | "projects"
  | "administration";

export const navigationGroups: readonly { id: NavigationGroup; label: TranslationKey }[] = [
  { id: "overview", label: "nav.group.overview" },
  { id: "sales", label: "nav.group.sales" },
  { id: "purchases", label: "nav.group.purchases" },
  { id: "finance", label: "nav.group.finance" },
  { id: "inventory", label: "nav.group.inventory" },
  { id: "people", label: "nav.group.people" },
  { id: "projects", label: "nav.group.projects" },
  { id: "administration", label: "nav.group.administration" },
];

export type NavigationItem = {
  view: View;
  icon: IconName;
  label: TranslationKey;
  /** Sidebar group for company views. Platform and organization views have none. */
  group?: NavigationGroup;
  module?: PlatformModuleCode;
  platformOnly?: boolean;
  organizationOnly?: boolean;
};

export type NavigationAccess = {
  moduleSet: ReadonlySet<PlatformModuleCode>;
  permissionSet: ReadonlySet<string>;
  hasSelectedCompany: boolean;
  platformOperations: boolean;
  organizationWorkspace?: boolean;
};

/** ADR-182: one workspace shows both project types. "client" is the professional
 * project and "internal" the general one; each keeps its own module and permission. */
export type ProjectKind = "internal" | "client";

const projectKindAccess = [
  { kind: "internal", module: "GENERAL_PROJECTS", permission: "general_projects.view" },
  { kind: "client", module: "PROFESSIONAL_PROJECTS", permission: "professional_projects.view" },
] as const satisfies readonly { kind: ProjectKind; module: PlatformModuleCode; permission: string }[];

/** A type needs its own module and its own permission; one never opens the other. */
export const visibleProjectKinds = (
  access: Pick<NavigationAccess, "moduleSet" | "permissionSet">,
): ProjectKind[] => projectKindAccess
  .filter(({ module, permission }) => access.moduleSet.has(module) && access.permissionSet.has(permission))
  .map(({ kind }) => kind);

type TenantProtectedView = Exclude<View, "home" | "organizationOwner" | "platform" | "platformSubscriptions" | "accountSecurity">;

/** Route access accepts either server capability. History and checkout remain
 * independently guarded because the API deliberately authorizes them separately. */
export const posPermissionPolicies = {
  access: { anyOf: ["pos.view", "pos.checkout"] },
  history: { permission: "pos.view" },
  checkout: { permission: "pos.checkout" },
  returns: { permission: "pos.returns" },
  shifts: { permission: "pos.shifts" },
  supervise: { permission: "pos.shifts.manage" },
  terminals: { permission: "pos.terminals.manage" },
} as const satisfies Record<"access" | "history" | "checkout" | "returns" | "shifts" | "supervise" | "terminals", PermissionPolicy>;

export const viewPermissionPolicies: Record<TenantProtectedView, PermissionPolicy> = {
  dashboard: { permission: "dashboard.view" },
  pos: posPermissionPolicies.access,
  customers: { permission: "customers.view" },
  crm: { permission: "crm.view" },
  services: { permission: "services.manage" },
  projects: { anyOf: ["professional_projects.view", "general_projects.view"] },
  payroll: { permission: "payroll.view" },
  humanResources: { anyOf: ["hr.employees.view", "hr.structure.view", "hr.leave.view"] },
  employeeExpenses: { anyOf: ["employee_expenses.view", "employee_expenses.review"] },
  attendance: { permission: "attendance.view" },
  employeeAdvances: { permission: "employee_advances.view" },
  leaveRequests: { anyOf: ["hr.leave.request", "hr.leave.view"] },
  sales: { permission: "sales_invoices.view" },
  receipts: { permission: "receipts.view" },
  suppliers: { permission: "suppliers.view" },
  purchases: { permission: "purchase_invoices.view" },
  payments: { permission: "payments.view" },
  journals: { permission: "manual_journals.view" },
  fiscal: { permission: "fiscal_periods.view" },
  approvals: { permission: "approvals.view" },
  accounts: accountPermissionPolicies.workspace,
  treasury: { permission: "cash_bank_accounts.view" },
  inventory: { permission: "warehouses.view" },
  reports: { anyOf: ["reports.cash_flow.view", "inventory_counts.manage"] },
  costing: { anyOf: ["costing.calculate", "costing.view"] },
  imports: { permission: "data_imports.view" },
  admin: adminPermissionPolicies.navigation,
  audit: { permission: "audit_logs.view" },
  security: { permission: "security_events.view" },
  settings: { allOf: ["companies.view", "settings.manage", "currencies.view"] },
  subscription: { permission: "subscriptions.view" },
};

export const navigationItems: NavigationItem[] = [
  { view: "home", icon: "home", label: "nav.home", group: "overview" },
  { view: "dashboard", icon: "dashboard", label: "nav.dashboard", module: 'REPORTING', group: "overview" },
  { view: "organizationOwner", icon: "building", label: "nav.organizationOwner", organizationOnly: true },
  { view: "platform", icon: "platform", label: "nav.platform", platformOnly: true },
  { view: "platformSubscriptions", icon: "calendar", label: "nav.platformSubscriptions", platformOnly: true },
  { view: "approvals", icon: "check", label: "nav.approvals", module: 'APPROVALS', group: "overview" },
  { view: "reports", icon: "reports", label: "nav.reports", module: 'REPORTING', group: "overview" },
  { view: "customers", icon: "customers", label: "nav.customers", module: 'SALES', group: "sales" },
  { view: "crm", icon: "dashboard", label: "nav.crm", module: 'SALES', group: "sales" },
  { view: "sales", icon: "document", label: "nav.sales", module: 'SALES', group: "sales" },
  { view: "receipts", icon: "receipts", label: "nav.receipts", module: 'TREASURY', group: "sales" },
  { view: "pos", icon: "wallet", label: "nav.pos", module: 'POS', group: "sales" },
  { view: "suppliers", icon: "suppliers", label: "nav.suppliers", module: 'PURCHASES', group: "purchases" },
  { view: "purchases", icon: "document", label: "nav.purchases", module: 'PURCHASES', group: "purchases" },
  { view: "payments", icon: "payments", label: "nav.payments", module: 'TREASURY', group: "purchases" },
  { view: "treasury", icon: "treasury", label: "nav.treasury", module: 'TREASURY', group: "finance" },
  { view: "accounts", icon: "accounts", label: "nav.accounts", module: 'CORE_ACCOUNTING', group: "finance" },
  { view: "journals", icon: "journal", label: "nav.journals", module: 'CORE_ACCOUNTING', group: "finance" },
  { view: "fiscal", icon: "calendar", label: "nav.fiscal", module: 'CORE_ACCOUNTING', group: "finance" },
  { view: "inventory", icon: "inventory", label: "nav.inventory", module: 'INVENTORY', group: "inventory" },
  { view: "costing", icon: "reports", label: "nav.costing", module: 'REPORTING', group: "inventory" },
  { view: "humanResources", icon: "building", label: "nav.humanResources", module: 'HUMAN_RESOURCES', group: "people" },
  { view: "attendance", icon: "check", label: "nav.attendance", module: 'HUMAN_RESOURCES', group: "people" },
  { view: "leaveRequests", icon: "calendar", label: "nav.leaveRequests", module: 'HUMAN_RESOURCES', group: "people" },
  { view: "employeeExpenses", icon: "wallet", label: "nav.employeeExpenses", module: 'HUMAN_RESOURCES', group: "people" },
  { view: "employeeAdvances", icon: "wallet", label: "nav.employeeAdvances", module: 'HUMAN_RESOURCES', group: "people" },
  { view: "payroll", icon: "wallet", label: "nav.payroll", module: 'PAYROLL', group: "people" },
  { view: "services", icon: "document", label: "nav.services", module: 'SERVICE_CATALOG', group: "projects" },
  { view: "projects", icon: "dashboard", label: "nav.projects", group: "projects" },
  { view: "settings", icon: "settings", label: "nav.settings", group: "administration" },
  { view: "admin", icon: "users", label: "nav.admin", group: "administration" },
  { view: "subscription", icon: "calendar", label: "nav.subscription", group: "administration" },
  { view: "imports", icon: "arrowUp", label: "nav.imports", module: 'DATA_IMPORT', group: "administration" },
  { view: "audit", icon: "audit", label: "nav.audit", group: "administration" },
  { view: "security", icon: "audit", label: "nav.security", group: "administration" },
  { view: "accountSecurity", icon: "settings", label: "nav.accountSecurity", group: "administration" },
];

export const viewTitleKey = Object.fromEntries(
  navigationItems.map((item) => [item.view, item.label]),
) as Record<View, TranslationKey>;

export const views = new Set<View>(navigationItems.map((item) => item.view));

export function isNavigationItemVisible(
  item: NavigationItem,
  access: NavigationAccess,
) {
  if (item.view === "platform" || item.view === "platformSubscriptions") {
    return item.platformOnly === true && access.platformOperations;
  }
  if (item.view === "organizationOwner") return item.organizationOnly === true && access.organizationWorkspace;
  if (!access.hasSelectedCompany) return false;
  if (item.view === "home") return true;
  if (item.view === "accountSecurity") return true;
  if (item.view === "reports") {
    return (access.moduleSet.has("REPORTING") && access.permissionSet.has("reports.cash_flow.view"))
      || (access.moduleSet.has("INVENTORY") && access.permissionSet.has("inventory_counts.manage"));
  }
  if (item.view === "projects") return visibleProjectKinds(access).length > 0;
  if (item.module && !access.moduleSet.has(item.module)) return false;
  if (item.view === "settings") {
    return allows(access.permissionSet, viewPermissionPolicies.settings)
      || ["companies.profile.view", "companies.compliance.view"]
        .some((permission) => access.permissionSet.has(permission));
  }
  return allows(access.permissionSet, viewPermissionPolicies[item.view]);
}

export const visibleNavigationItems = (access: NavigationAccess) =>
  navigationItems.filter((item) => isNavigationItemVisible(item, access));

export type NavigationSection = { id: NavigationGroup; label: TranslationKey; items: NavigationItem[] };

/** Groups visible company items in sidebar order and drops empty groups. */
export function groupNavigationItems(items: readonly NavigationItem[]): NavigationSection[] {
  return navigationGroups
    .map((group) => ({ ...group, items: items.filter((item) => item.group === group.id) }))
    .filter((section) => section.items.length > 0);
}

export const navigationGroupOf = (view: View): NavigationGroup | undefined =>
  navigationItems.find((item) => item.view === view)?.group;

export function resolveAuthorizedView(requested: View, access: NavigationAccess): View {
  const requestedItem = navigationItems.find((item) => item.view === requested);
  if (requestedItem && isNavigationItemVisible(requestedItem, access)) return requested;
  return access.hasSelectedCompany ? "home" : access.platformOperations ? "platform" : access.organizationWorkspace ? "organizationOwner" : "home";
}

export type ModuleCard = NavigationItem & { description: TranslationKey };
export type QuickStart = NavigationItem & {
  title: TranslationKey;
  description: TranslationKey;
  path: TranslationKey;
};

export const companyQuickStarts: QuickStart[] = [
  {
    view: "pos",
    icon: "wallet",
    label: "nav.pos",
    title: "home.quick.pos.title",
    description: "home.quick.pos.description",
    path: "home.quick.pos.path",
  },
  {
    view: "sales",
    icon: "document",
    label: "nav.sales",
    title: "home.quick.sales.title",
    description: "home.quick.sales.description",
    path: "home.quick.sales.path",
  },
  {
    view: "purchases",
    icon: "suppliers",
    label: "nav.purchases",
    title: "home.quick.purchases.title",
    description: "home.quick.purchases.description",
    path: "home.quick.purchases.path",
  },
  {
    view: "dashboard",
    icon: "dashboard",
    label: "nav.dashboard",
    title: "home.quick.dashboard.title",
    description: "home.quick.dashboard.description",
    path: "home.quick.dashboard.path",
  },
];

export type SystemGroup = {
  key: NavigationGroup;
  title: TranslationKey;
  description: TranslationKey;
  modules: ModuleCard[];
};

/** ADR-130: the home page uses the same groups as the sidebar, so a module is
 * found under one name everywhere. The group workspace card sits with administration. */
export const systemGroups: SystemGroup[] = navigationGroups.map((group) => ({
  key: group.id,
  title: group.label,
  description: `${group.label}Description` as TranslationKey,
  modules: navigationItems
    .filter((item) => item.view !== "home"
      && (item.group === group.id || (group.id === "administration" && item.view === "organizationOwner")))
    .map((item) => ({ ...item, description: `home.module.${item.view}` as TranslationKey })),
}));

export const visibleSystemGroups = (access: NavigationAccess): SystemGroup[] =>
  systemGroups
    .map((group) => ({
      ...group,
      modules: group.modules.filter((item) => isNavigationItemVisible(item, access)),
    }))
    .filter((group) => group.modules.length > 0);
