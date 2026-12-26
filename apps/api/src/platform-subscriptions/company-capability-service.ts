import {
  type CompanyEntitlementQueryPort,
  type PlatformModuleCode,
} from './platform-entitlement-ports.js';

export const PLATFORM_FOUNDATION = 'PLATFORM_FOUNDATION' as const;
export type PermissionEntitlement = PlatformModuleCode | typeof PLATFORM_FOUNDATION;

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
  ['accounting_defaults.', 'CORE_ACCOUNTING'],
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
  // ADR-150: e-invoices are issued from sales documents.
  ['e_invoicing.', 'SALES'],
  ['warehouses.', 'INVENTORY'],
  ['inventory_catalog.', 'INVENTORY'],
  ['inventory_barcodes.', 'INVENTORY'],
  ['inventory_movements.', 'INVENTORY'],
  ['inventory_counts.', 'INVENTORY'],
  // ADR-037: the fixed-asset register ships with the inventory module for now.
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

export function permissionEntitlement(permission: string): PermissionEntitlement | null {
  return permissionEntitlementPrefixes.find(([prefix]) => permission.startsWith(prefix))?.[1] ?? null;
}

export type EffectiveCompanyCapabilities = {
  moduleCodes: PlatformModuleCode[];
  permissions: string[];
};

export interface CompanyCapabilityPort {
  resolve(companyId: bigint, rbacPermissions: readonly string[]): Promise<EffectiveCompanyCapabilities>;
  allows(companyId: bigint, permission: string): Promise<boolean>;
}

export class CompanyCapabilityService implements CompanyCapabilityPort {
  constructor(private readonly entitlements: CompanyEntitlementQueryPort) {}

  async resolve(companyId: bigint, rbacPermissions: readonly string[]) {
    const snapshot = await this.entitlements.findCompanyEntitlements(companyId);
    const moduleCodes = [...new Set(snapshot?.moduleCodes ?? [])].sort();
    const entitled = new Set(moduleCodes);
    const permissions = [...new Set(rbacPermissions)]
      .filter((permission) => {
        const required = permissionEntitlement(permission);
        return required === PLATFORM_FOUNDATION
          || (required !== null && entitled.has(required));
      })
      .sort();
    return { moduleCodes, permissions };
  }

  async allows(companyId: bigint, permission: string) {
    const required = permissionEntitlement(permission);
    if (required === PLATFORM_FOUNDATION) return true;
    if (required === null) return false;
    const snapshot = await this.entitlements.findCompanyEntitlements(companyId);
    return snapshot?.moduleCodes.includes(required) ?? false;
  }
}
