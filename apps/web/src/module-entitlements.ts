import type { PlatformModuleCode } from './types';

const PLATFORM_FOUNDATION = 'PLATFORM_FOUNDATION' as const;
type PermissionEntitlement = PlatformModuleCode | typeof PLATFORM_FOUNDATION;

const permissionEntitlementPrefixes = [
  ['audit_logs.', PLATFORM_FOUNDATION],
  ['security_events.', PLATFORM_FOUNDATION],
  ['companies.', PLATFORM_FOUNDATION],
  ['branches.', PLATFORM_FOUNDATION],
  ['settings.', PLATFORM_FOUNDATION],
  ['subscriptions.', PLATFORM_FOUNDATION],
  ['currencies.', PLATFORM_FOUNDATION],
  ['auth.', PLATFORM_FOUNDATION],
  ['users.', PLATFORM_FOUNDATION],
  ['roles.', PLATFORM_FOUNDATION],
  ['fiscal_periods.', 'CORE_ACCOUNTING'],
  ['budgets.', 'CORE_ACCOUNTING'],
  ['accounts.', 'CORE_ACCOUNTING'],
  ['cost_centers.', 'CORE_ACCOUNTING'],
  ['manual_journals.', 'CORE_ACCOUNTING'],
  ['recurring_journals.', 'CORE_ACCOUNTING'],
  ['recurring_sales_invoices.', 'SALES'],
  ['customers.', 'SALES'],
  ['crm.', 'SALES'],
  ['sales_invoices.', 'SALES'],
  ['sales_orders.', 'SALES'],
  ['sales_catalog.', 'SALES'],
  ['services.', 'SERVICE_CATALOG'],
  ['suppliers.', 'PURCHASES'],
  ['purchase_invoices.', 'PURCHASES'],
  ['purchase_orders.', 'PURCHASES'],
  ['purchase_requests.', 'PURCHASES'],
  ['cash_bank_accounts.', 'TREASURY'],
  ['bank_reconciliation.', 'TREASURY'],
  ['receipts.', 'TREASURY'],
  ['payments.', 'TREASURY'],
  ['cash_transfers.', 'TREASURY'],
  ['cheques.', 'TREASURY'],
  ['collections.', 'SALES'],
  ['e_invoicing.', 'SALES'],
  ['warehouses.', 'INVENTORY'],
  ['inventory_catalog.', 'INVENTORY'],
  ['inventory_barcodes.', 'INVENTORY'],
  ['inventory_movements.', 'INVENTORY'],
  ['inventory_counts.', 'INVENTORY'],
  ['fixed_assets.', 'INVENTORY'],
  ['fixed_asset_counts.', 'INVENTORY'],
  ['pos.', 'POS'],
  ['dashboard.', 'REPORTING'],
  ['reports.', 'REPORTING'],
  ['costing.', 'REPORTING'],
  ['data_imports.', 'DATA_IMPORT'],
  ['approvals.', 'APPROVALS'],
  ['professional_', 'PROFESSIONAL_PROJECTS'],
  ['general_projects.', 'GENERAL_PROJECTS'],
  ['hr.', 'HUMAN_RESOURCES'],
  ['payroll.', 'PAYROLL'],
  ['employee_expenses.', 'HUMAN_RESOURCES'],
  ['employee_advances.', 'HUMAN_RESOURCES'],
  ['attendance.', 'HUMAN_RESOURCES'],
  ['tax_rates.', 'TAX'],
  ['input_tax_rates.', 'TAX'],
] as const satisfies readonly (readonly [string, PermissionEntitlement])[];

export function permissionModule(permission: string): PermissionEntitlement | null {
  return permissionEntitlementPrefixes.find(([prefix]) => permission.startsWith(prefix))?.[1] ?? null;
}

export function effectivePermissionSet(
  permissions: readonly string[],
  modules: ReadonlySet<PlatformModuleCode>,
) {
  return new Set(permissions.filter((permission) => {
    const required = permissionModule(permission);
    return required === PLATFORM_FOUNDATION
      || (required !== null && modules.has(required));
  }));
}
