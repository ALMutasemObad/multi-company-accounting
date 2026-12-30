import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createAccountRouter } from '../src/accounts/account-router.js';
import { createAuditRouter } from '../src/audit/audit-router.js';
import { createAuthRouter } from '../src/auth/auth-router.js';
import { createCompanyRouter } from '../src/companies/company-router.js';
import { createFiscalRouter } from '../src/fiscal/fiscal-router.js';
import { createManualJournalRouter } from '../src/journals/manual-journal-router.js';
import { createRecurringJournalRouter } from '../src/journals/recurring-journal-router.js';
import { createPaymentRouter } from '../src/payments/payment-router.js';
import { createCashTransferRouter } from '../src/treasury/cash-transfer-router.js';
import { createBudgetRouter } from '../src/budgets/budget-router.js';
import { createChequeRouter } from '../src/treasury/cheque-router.js';
import { createCollectionFollowUpRouter } from '../src/sales/collection-follow-up-router.js';
import { createCollectionReminderRouter } from '../src/sales/collection-reminder-router.js';
import { createCostingRouter } from '../src/costing/costing-router.js';
import { createPublicCostingRouter } from '../src/costing/public-costing-router.js';
import { createPrintRouter } from '../src/printing/print-router.js';
import { createRetailReceiptRouter } from '../src/printing/retail-receipt-router.js';
import { createBarcodeLabelRouter } from '../src/printing/barcode-label-router.js';
import { createPurchaseInvoiceRouter } from '../src/purchases/purchase-invoice-router.js';
import { createPurchaseOrderRouter } from '../src/purchases/purchase-order-router.js';
import { createSalesOrderRouter } from '../src/sales/sales-order-router.js';
import { createPurchaseRequestRouter } from '../src/purchases/purchase-request-router.js';
import { createBranchRouter } from '../src/branches/branch-router.js';
import { createFixedAssetRouter } from '../src/fixed-assets/fixed-asset-router.js';
import { createFixedAssetCountRouter } from '../src/fixed-assets/fixed-asset-count-router.js';
import { createFixedAssetCountReportRouter } from '../src/fixed-assets/fixed-asset-count-report-router.js';
import { createFixedAssetImportRouter } from '../src/fixed-assets/fixed-asset-import-router.js';
import { createFixedAssetLabelRouter } from '../src/fixed-assets/fixed-asset-label-router.js';
import { createFixedAssetDepreciationRouter } from '../src/fixed-assets/fixed-asset-depreciation-router.js';
import { createFixedAssetDisposalRouter } from '../src/fixed-assets/fixed-asset-disposal-router.js';
import { createFixedAssetRegisterReportRouter } from '../src/fixed-assets/fixed-asset-register-report-router.js';
import { createFixedAssetExpiriesRouter } from '../src/fixed-assets/fixed-asset-expiries-router.js';
import { createFixedAssetDepreciationForecastRouter } from '../src/fixed-assets/fixed-asset-depreciation-forecast-router.js';
import { createFixedAssetAcquisitionRouter } from '../src/fixed-assets/fixed-asset-acquisition-router.js';
import { createFixedAssetMaintenanceRouter } from '../src/fixed-assets/fixed-asset-maintenance-router.js';
import { createFixedAssetMovementRouter } from '../src/fixed-assets/fixed-asset-movement-router.js';
import { createReceiptRouter } from '../src/receipts/receipt-router.js';
import { createCustomerRouter } from '../src/sales/customer-router.js';
import { createCrmRouter } from '../src/crm/crm-router.js';
import { createReportRouter } from '../src/reports/report-router.js';
import { createSalesInvoiceRouter } from '../src/sales/sales-invoice-router.js';
import { createRecurringSalesInvoiceRouter } from '../src/sales/recurring-sales-invoice-router.js';
import { createSellingProfileRouter } from '../src/sales/selling-profile-router.js';
import { createSecurityEventRouter } from '../src/security/security-event-router.js';
import { createSupplierRouter } from '../src/suppliers/supplier-router.js';
import { createUserRouter } from '../src/users/user-router.js';
import { createMfaRouter } from '../src/auth/mfa-router.js';
import { createRegistrationRouter } from '../src/registration/registration-router.js';
import { createPasswordResetRouter } from '../src/auth/password-reset-router.js';
import { createTaxRouter } from '../src/tax/tax-router.js';
import { createTreasuryRouter } from '../src/treasury/treasury-router.js';
import { createDataImportRouter } from '../src/imports/data-import-router.js';
import { createInventoryRouter } from '../src/inventory/inventory-router.js';
import { createInventoryCatalogRouter } from '../src/inventory/inventory-catalog-router.js';
import { createInventoryCatalogImportRouter } from '../src/inventory/inventory-catalog-import-router.js';
import { createInventoryBarcodeRouter } from '../src/inventory/inventory-barcode-router.js';
import { createInventoryMovementRouter } from '../src/inventory/inventory-movement-router.js';
import { createInventoryAgingReportRouter } from '../src/inventory/inventory-aging-report/inventory-aging-report-router.js';
import { createInventoryBinLocationRouter } from '../src/inventory/bin-locations/bin-location-router.js';
import { createInventoryReorderLevelRouter } from '../src/inventory/reorder-levels/reorder-level-router.js';
import { createAutoReorderSettingsRouter } from '../src/inventory/reorder-levels/auto-reorder-settings-router.js';
import { createInventoryAbcReportRouter } from '../src/inventory/abc-report/abc-report-router.js';
import { createInventoryStockCardRouter } from '../src/inventory/stock-card/stock-card-router.js';
import { createProductImageRouter } from '../src/inventory/product-image-router.js';
import { createBankReconciliationRouter } from '../src/treasury/reconciliation/reconciliation-router.js';
import { createPosRouter } from '../src/pos/pos-router.js';
import { createCashierContextRouter } from '../src/pos/cashier-context-router.js';
import { createApprovalRouter } from '../src/approvals/approval-router.js';
import { createNotificationRouter } from '../src/notifications/notification-router.js';
import { createProfessionalProjectRouter } from '../src/projects/professional-project-router.js';
import { createProfessionalConflictCheckRouter } from '../src/projects/professional-conflict-check-router.js';
import { createGeneralProjectRouter } from '../src/general-projects/general-project-router.js';
import { createProfessionalProjectPlanningRouter } from '../src/projects/professional-project-planning-router.js';
import { createProfessionalBillingRouter } from '../src/projects/professional-billing-router.js';
import { createProfessionalProjectAccessRouter } from '../src/projects/professional-project-access-router.js';
import { createHrRouter } from '../src/hr/hr-router.js';
import { createPayrollRouter } from '../src/payroll/payroll-router.js';
import { createAccountingDefaultMappingRouter } from '../src/core-accounting/default-mappings/accounting-default-mapping-router.js';
import { createServiceCatalogRouter } from '../src/service-catalog/service-catalog-router.js';
import { createPlatformOperationsRouter } from '../src/platform-operations/platform-operations-router.js';
import { createPlatformPaymentRouter } from '../src/platform-operations/payments/platform-payment-router.js';
import { createPlatformSubscriptionRouter } from '../src/platform-subscriptions/platform-subscription-router.js';
import { createSubscriptionUsageRouter } from '../src/platform-subscriptions/subscription-usage-router.js';
import { createOrganizationOwnerRouter } from '../src/organizations/organization-owner-router.js';
import { createIntercompanyRouter } from '../src/organizations/intercompany-router.js';
import { createEInvoicingRouter } from '../src/e-invoicing/e-invoicing-router.js';
import { createConsolidationRouter } from '../src/organizations/consolidation-router.js';
import { createConsolidationOwnershipRouter } from '../src/organizations/consolidation-ownership-router.js';
import { createAttendanceRouter } from '../src/attendance/attendance-router.js';
import { createEmployeeAdvanceRouter } from '../src/employee-advances/employee-advance-router.js';
import { createEmployeeExpenseRouter } from '../src/employee-expenses/employee-expense-router.js';
import { createSocialAuthRouter } from '../src/social-auth/social-auth-router.js';

type RouteLayer = {
  route?: {
    path: string;
    methods: Record<string, boolean>;
  };
};

const stub = {} as never;
const routers = [
  { prefix: '/auth', router: createAuthRouter(stub, false) },
  { prefix: '/auth/social', router: createSocialAuthRouter(stub, false) },
  { prefix: '/auth/password', router: createPasswordResetRouter(stub, stub) },
  { prefix: '/auth/register', router: createRegistrationRouter(stub, stub) },
  { prefix: '/auth/mfa', router: createMfaRouter(stub, stub) },
  { prefix: '', router: createPlatformOperationsRouter(stub, stub, stub) },
  { prefix: '', router: createPlatformPaymentRouter(stub, stub) },
  { prefix: '', router: createPlatformSubscriptionRouter(stub, stub, stub) },
  { prefix: '', router: createSubscriptionUsageRouter(stub, stub) },
  { prefix: '', router: createUserRouter(stub, stub, stub) },
  { prefix: '', router: createOrganizationOwnerRouter(stub, stub) },
  { prefix: '', router: createIntercompanyRouter(stub, stub) },
  { prefix: '', router: createEInvoicingRouter(stub, stub) },
  { prefix: '', router: createConsolidationRouter(stub, stub) },
  { prefix: '', router: createConsolidationOwnershipRouter(stub, stub) },
  { prefix: '', router: createCompanyRouter(stub, stub) },
  { prefix: '', router: createPrintRouter(stub, stub) },
  { prefix: '', router: createRetailReceiptRouter(stub, stub) },
  { prefix: '', router: createBarcodeLabelRouter(stub, stub) },
  { prefix: '', router: createAuditRouter(stub, stub) },
  { prefix: '', router: createSecurityEventRouter(stub, stub) },
  { prefix: '', router: createFiscalRouter(stub, stub, stub) },
  { prefix: '', router: createApprovalRouter(stub, stub) },
  { prefix: '', router: createNotificationRouter(stub, stub) },
  { prefix: '', router: createProfessionalProjectRouter(stub, stub) },
  { prefix: '', router: createProfessionalConflictCheckRouter(stub, stub) },
  { prefix: '', router: createGeneralProjectRouter(stub, stub) },
  { prefix: '', router: createProfessionalProjectPlanningRouter(stub, stub) },
  { prefix: '', router: createProfessionalBillingRouter(stub, stub) },
  { prefix: '', router: createProfessionalProjectAccessRouter(stub, stub) },
  { prefix: '', router: createHrRouter(stub, stub, stub, stub, stub, stub, stub) },
  { prefix: '', router: createPayrollRouter(stub, stub) },
  { prefix: '', router: createServiceCatalogRouter(stub, stub) },
  { prefix: '', router: createEmployeeAdvanceRouter(stub, stub) },
  { prefix: '', router: createAttendanceRouter(stub, stub) },
  { prefix: '', router: createEmployeeExpenseRouter(stub, stub) },
  { prefix: '', router: createAccountingDefaultMappingRouter(stub, stub) },
  { prefix: '', router: createAccountRouter(stub, stub) },
  { prefix: '', router: createManualJournalRouter(stub, stub) },
  { prefix: '', router: createRecurringJournalRouter(stub, stub) },
  { prefix: '', router: createCustomerRouter(stub, stub) },
  { prefix: '', router: createCrmRouter(stub, stub) },
  { prefix: '', router: createTreasuryRouter(stub, stub) },
  { prefix: '', router: createBankReconciliationRouter(stub, stub) },
  { prefix: '', router: createInventoryRouter(stub, stub) },
  { prefix: '', router: createInventoryCatalogRouter(stub, stub) },
  { prefix: '', router: createInventoryCatalogImportRouter(stub, stub) },
  { prefix: '', router: createInventoryBarcodeRouter(stub, stub) },
  { prefix: '', router: createInventoryMovementRouter(stub, stub) },
  { prefix: '', router: createInventoryAgingReportRouter(stub, stub) },
  { prefix: '', router: createInventoryBinLocationRouter(stub, stub) },
  { prefix: '', router: createInventoryReorderLevelRouter(stub, stub) },
  { prefix: '', router: createAutoReorderSettingsRouter(stub, stub) },
  { prefix: '', router: createInventoryAbcReportRouter(stub, stub) },
  { prefix: '', router: createInventoryStockCardRouter(stub, stub) },
  { prefix: '', router: createProductImageRouter(stub, stub, 1024) },
  { prefix: '', router: createReceiptRouter(stub, stub) },
  { prefix: '', router: createSupplierRouter(stub, stub) },
  { prefix: '', router: createPaymentRouter(stub, stub) },
  { prefix: '', router: createCashTransferRouter(stub, stub) },
  { prefix: '', router: createBudgetRouter(stub, stub) },
  { prefix: '', router: createChequeRouter(stub, stub) },
  { prefix: '', router: createCollectionFollowUpRouter(stub, stub) },
  { prefix: '', router: createCollectionReminderRouter(stub, stub) },
  { prefix: '', router: createCostingRouter(stub, stub) },
  { prefix: '', router: createPublicCostingRouter() },
  { prefix: '', router: createTaxRouter(stub, stub) },
  { prefix: '', router: createSalesInvoiceRouter(stub, stub, stub) },
  { prefix: '', router: createRecurringSalesInvoiceRouter(stub, stub) },
  { prefix: '', router: createSellingProfileRouter(stub, stub) },
  { prefix: '', router: createPurchaseInvoiceRouter(stub, stub, stub) },
  { prefix: '', router: createPurchaseOrderRouter(stub, stub) },
  { prefix: '', router: createSalesOrderRouter(stub, stub) },
  { prefix: '', router: createPurchaseRequestRouter(stub, stub) },
  { prefix: '', router: createBranchRouter(stub, stub, stub) },
  { prefix: '', router: createFixedAssetRouter(stub, stub) },
  { prefix: '', router: createFixedAssetCountRouter(stub, stub) },
  { prefix: '', router: createFixedAssetCountReportRouter(stub, stub) },
  { prefix: '', router: createFixedAssetLabelRouter(stub, stub) },
  { prefix: '', router: createFixedAssetDepreciationRouter(stub, stub) },
  { prefix: '', router: createFixedAssetDisposalRouter(stub, stub) },
  { prefix: '', router: createFixedAssetRegisterReportRouter(stub, stub) },
  { prefix: '', router: createFixedAssetExpiriesRouter(stub, stub) },
  { prefix: '', router: createFixedAssetDepreciationForecastRouter(stub, stub) },
  { prefix: '', router: createFixedAssetAcquisitionRouter(stub, stub) },
  { prefix: '', router: createFixedAssetMaintenanceRouter(stub, stub) },
  { prefix: '', router: createFixedAssetMovementRouter(stub, stub) },
  { prefix: '', router: createFixedAssetImportRouter(stub, stub) },
  { prefix: '', router: createReportRouter(stub, stub, stub, stub, stub, stub) },
  { prefix: '', router: createDataImportRouter(stub, stub) },
  { prefix: '', router: createPosRouter(stub, stub, undefined, stub, stub, stub, stub) },
  { prefix: '', router: createCashierContextRouter(stub, stub) },
] as const;

function normalizePath(path: string) {
  const normalized = path.replace(/:[^/]+/g, '{}').replace(/\{[^/}]+\}/g, '{}');
  return normalized.length > 1 ? normalized.replace(/\/$/u, '') : normalized;
}

function implementationOperations() {
  const operations = new Set(['GET /health', 'GET /metrics', 'POST /platform/payment-webhooks/{}']);
  for (const { prefix, router } of routers) {
    for (const layer of (router as unknown as { stack: RouteLayer[] }).stack) {
      if (!layer.route) continue;
      for (const method of Object.keys(layer.route.methods)) {
        operations.add(`${method.toUpperCase()} ${normalizePath(prefix + layer.route.path)}`);
      }
    }
  }
  return [...operations].sort();
}

function contractOperations() {
  const source = readFileSync(new URL('../../../packages/contracts/openapi.yaml', import.meta.url), 'utf8');
  const operations = new Set<string>();
  let currentPath: string | undefined;
  let insidePaths = false;
  for (const line of source.split(/\r?\n/)) {
    if (line === 'paths:') {
      insidePaths = true;
      continue;
    }
    if (insidePaths && /^\S/u.test(line)) break;
    if (!insidePaths) continue;
    const path = line.match(/^  (\/.*):$/);
    if (path) {
      currentPath = normalizePath(path[1]!);
      continue;
    }
    const method = line.match(/^    (get|post|put|patch|delete):$/);
    if (currentPath && method) operations.add(`${method[1]!.toUpperCase()} ${currentPath}`);
  }
  return [...operations].sort();
}

describe('OpenAPI route parity', () => {
  it('keeps every canonical HTTP operation synchronized with the implementation', () => {
    expect(contractOperations()).toEqual(implementationOperations());
  });
});
