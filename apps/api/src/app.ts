import cors from 'cors';
import express, { type ErrorRequestHandler } from 'express';
import { BranchReferenceError } from './branches/branch-reference.js';
import helmet from 'helmet';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import type { AppConfig } from './config.js';
import { AuthError, authErrorStatus, type AuthService } from './auth/auth-service.js';
import { createMfaRouter } from './auth/mfa-router.js';
import type { MfaService } from './auth/mfa-service.js';
import { createAuthRouter } from './auth/auth-router.js';
import type { SocialAuthService } from './social-auth/social-auth-service.js';
import { createSocialAuthRouter } from './social-auth/social-auth-router.js';
import type { UserService } from './users/user-service.js';
import { createUserRouter } from './users/user-router.js';
import type { OrganizationMembershipService } from './users/organization-membership-service.js';
import type { GroupCompanyOnboardingService } from './organizations/group-company-onboarding-service.js';
import { createOrganizationOwnerRouter } from './organizations/organization-owner-router.js';
import { createIntercompanyRouter } from './organizations/intercompany-router.js';
import { createConsolidationRouter } from './organizations/consolidation-router.js';
import { createConsolidationOwnershipRouter } from './organizations/consolidation-ownership-router.js';
import type { ConsolidationOwnershipService } from './organizations/consolidation-ownership-service.js';
import type { ConsolidationService } from './organizations/consolidation-service.js';
import type { IntercompanyService } from './organizations/intercompany-service.js';
import type { WorkforceAccessService } from './workforce-access/workforce-access-service.js';
import type { FiscalService } from './fiscal/fiscal-service.js';
import type { FinancialCloseService } from './fiscal/financial-close-service.js';
import { createFiscalRouter } from './fiscal/fiscal-router.js';
import type { AccountService } from './accounts/account-service.js';
import { createAccountRouter } from './accounts/account-router.js';
import { createAccountingDefaultMappingRouter } from './core-accounting/default-mappings/accounting-default-mapping-router.js';
import type { AccountingDefaultMappingService } from './core-accounting/default-mappings/accounting-default-mapping-service.js';
import type { ManualJournalService } from './journals/manual-journal-service.js';
import { createManualJournalRouter } from './journals/manual-journal-router.js';
import type { RecurringJournalService } from './journals/recurring-journal-service.js';
import { createRecurringJournalRouter } from './journals/recurring-journal-router.js';
import type { CustomerService } from './sales/customer-service.js';
import { createCustomerRouter } from './sales/customer-router.js';
import type { ReceiptService } from './receipts/receipt-service.js';
import { createReceiptRouter } from './receipts/receipt-router.js';
import type { SupplierService } from './suppliers/supplier-service.js';
import { createSupplierRouter } from './suppliers/supplier-router.js';
import type { PaymentService } from './payments/payment-service.js';
import { createPaymentRouter } from './payments/payment-router.js';
import type { ReportService } from './reports/report-service.js';
import type { CashFlowService } from './reports/cash-flow-service.js';
import type { TaxSummaryService } from './reports/tax-summary-service.js';
import type { CostCenterActivityService } from './reports/cost-center-activity-service.js';
import { createReportRouter } from './reports/report-router.js';
import type { CompanyService } from './companies/company-service.js';
import { createCompanyRouter } from './companies/company-router.js';
import type { PrintService } from './printing/print-service.js';
import { createPrintRouter } from './printing/print-router.js';
import type { RetailReceiptService } from './printing/retail-receipt-service.js';
import { createRetailReceiptRouter } from './printing/retail-receipt-router.js';
import type { BarcodeLabelService } from './printing/barcode-label-service.js';
import { createBarcodeLabelRouter } from './printing/barcode-label-router.js';
import { createEInvoicingRouter } from './e-invoicing/e-invoicing-router.js';
import type { EInvoicingService } from './e-invoicing/e-invoicing-service.js';
import type { AuditService } from './audit/audit-service.js';
import { createAuditRouter } from './audit/audit-router.js';
import type { SalesInvoiceService } from './sales/sales-invoice-service.js';
import { createSalesInvoiceRouter } from './sales/sales-invoice-router.js';
import type { RecurringSalesInvoiceService } from './sales/recurring-sales-invoice-service.js';
import { createRecurringSalesInvoiceRouter } from './sales/recurring-sales-invoice-router.js';
import type { SellingProfileService } from './sales/selling-profile-service.js';
import { createSellingProfileRouter } from './sales/selling-profile-router.js';
import type { PurchaseInvoiceService } from './purchases/purchase-invoice-service.js';
import { createPurchaseInvoiceRouter } from './purchases/purchase-invoice-router.js';
import { createPurchaseOrderRouter } from './purchases/purchase-order-router.js';
import { createPurchaseRequestRouter } from './purchases/purchase-request-router.js';
import type { PurchaseRequestService } from './purchases/purchase-request-service.js';
import { createBranchRouter } from './branches/branch-router.js';
import type { BranchService } from './branches/branch-service.js';
import type { BranchAccessService } from './branches/branch-access-service.js';
import { createFixedAssetRouter } from './fixed-assets/fixed-asset-router.js';
import { createFixedAssetAcquisitionRouter } from './fixed-assets/fixed-asset-acquisition-router.js';
import type { FixedAssetAcquisitionService } from './fixed-assets/fixed-asset-acquisition-service.js';
import type { FixedAssetService } from './fixed-assets/fixed-asset-service.js';
import { createFixedAssetCountRouter } from './fixed-assets/fixed-asset-count-router.js';
import { createFixedAssetCountReportRouter, type FixedAssetCountReportService } from './fixed-assets/fixed-asset-count-report-router.js';
import type { FixedAssetCountService } from './fixed-assets/fixed-asset-count-service.js';
import { createFixedAssetImportRouter } from './fixed-assets/fixed-asset-import-router.js';
import type { FixedAssetImportService } from './fixed-assets/fixed-asset-import-service.js';
import { createFixedAssetLabelRouter } from './fixed-assets/fixed-asset-label-router.js';
import type { FixedAssetLabelService } from './fixed-assets/fixed-asset-label-service.js';
import { createFixedAssetDepreciationRouter } from './fixed-assets/fixed-asset-depreciation-router.js';
import type { FixedAssetDepreciationService } from './fixed-assets/fixed-asset-depreciation-service.js';
import { createFixedAssetDisposalRouter } from './fixed-assets/fixed-asset-disposal-router.js';
import type { FixedAssetDisposalService } from './fixed-assets/fixed-asset-disposal-service.js';
import { createFixedAssetRegisterReportRouter, type FixedAssetRegisterReportService } from './fixed-assets/fixed-asset-register-report-router.js';
import { createFixedAssetExpiriesRouter, type FixedAssetExpiriesService } from './fixed-assets/fixed-asset-expiries-router.js';
import { createFixedAssetDepreciationForecastRouter, type FixedAssetDepreciationForecastService } from './fixed-assets/fixed-asset-depreciation-forecast-router.js';
import { createFixedAssetMaintenanceRouter, type FixedAssetMaintenanceService } from './fixed-assets/fixed-asset-maintenance-router.js';
import { createFixedAssetMovementRouter, type FixedAssetMovementService } from './fixed-assets/fixed-asset-movement-router.js';
import type { PurchaseOrderService } from './purchases/purchase-order-service.js';
import { createSalesOrderRouter } from './sales/sales-order-router.js';
import type { SalesOrderService } from './sales/sales-order-service.js';
import type { SecurityEventService } from './security/security-event-service.js';
import { createSecurityEventRouter } from './security/security-event-router.js';
import type { ReadinessCheck } from './operations/readiness-service.js';
import {
  createRateLimiter,
  credentialOrNetworkRateLimitIdentity,
  networkRateLimitIdentity,
  sessionOrNetworkRateLimitIdentity,
  type RateLimitStore,
} from './operations/rate-limit.js';
import { logEvent, requestLogger } from './operations/logger.js';
import { operationalMetrics, type OperationalMetrics } from './operations/metrics.js';
import {
  ClientDisconnectedError,
  requestContextMiddleware,
  RequestDeadlineExceededError,
} from './operations/request-context.js';
import {
  TransactionDeadlineExceededError,
  TransactionRetryExhaustedError,
} from './platform/transaction-executor.js';
import type { RegistrationService } from './registration/registration-service.js';
import { createRegistrationRouter } from './registration/registration-router.js';
import type { PasswordResetService } from './auth/password-reset-service.js';
import { createPasswordResetRouter } from './auth/password-reset-router.js';
import type { TaxService } from './tax/tax-service.js';
import { createTaxRouter } from './tax/tax-router.js';
import type { TreasuryService } from './treasury/treasury-service.js';
import { createTreasuryRouter } from './treasury/treasury-router.js';
import type { CashTransferService } from './treasury/cash-transfer-service.js';
import { createCashTransferRouter } from './treasury/cash-transfer-router.js';
import type { BudgetService } from './budgets/budget-service.js';
import { createBudgetRouter } from './budgets/budget-router.js';
import type { ChequeService } from './treasury/cheque-service.js';
import { createChequeRouter } from './treasury/cheque-router.js';
import type { CollectionFollowUpService } from './sales/collection-follow-up-service.js';
import { createCollectionFollowUpRouter } from './sales/collection-follow-up-router.js';
import type { CollectionReminderService } from './sales/collection-reminder-service.js';
import { createCollectionReminderRouter } from './sales/collection-reminder-router.js';
import type { CostingCardService } from './costing/costing-card-service.js';
import { createCostingRouter } from './costing/costing-router.js';
import { createPublicCostingRouter, PUBLIC_COSTING_PREVIEW_PATH, PUBLIC_COSTING_RATE_LIMIT_MAX } from './costing/public-costing-router.js';
import {
  createOpenApiResponseValidator,
  OpenApiResponseContractError,
} from './platform/openapi-response-validator.js';
import type { DataImportService } from './imports/data-import-service.js';
import { createDataImportRouter } from './imports/data-import-router.js';
import type { InventoryService } from './inventory/inventory-service.js';
import { createInventoryRouter } from './inventory/inventory-router.js';
import type { InventoryCatalogService } from './inventory/inventory-catalog-service.js';
import { createInventoryCatalogRouter } from './inventory/inventory-catalog-router.js';
import type { InventoryCatalogImportService } from './inventory/inventory-catalog-import-service.js';
import { createInventoryCatalogImportRouter } from './inventory/inventory-catalog-import-router.js';
import type { ProductImageService } from './inventory/product-image-service.js';
import { createProductImageRouter } from './inventory/product-image-router.js';
import type { InventoryBarcodeService } from './inventory/inventory-barcode-service.js';
import { createInventoryBarcodeRouter } from './inventory/inventory-barcode-router.js';
import type { InventoryMovementService } from './inventory/inventory-movement-service.js';
import { createInventoryMovementRouter } from './inventory/inventory-movement-router.js';
import type { InventoryAgingReportService } from './inventory/inventory-aging-report/inventory-aging-report-service.js';
import { createInventoryAgingReportRouter } from './inventory/inventory-aging-report/inventory-aging-report-router.js';
import type { InventoryBinLocationService } from './inventory/bin-locations/bin-location-service.js';
import { createInventoryBinLocationRouter } from './inventory/bin-locations/bin-location-router.js';
import type { InventoryReorderLevelService } from './inventory/reorder-levels/reorder-level-service.js';
import { createInventoryReorderLevelRouter } from './inventory/reorder-levels/reorder-level-router.js';
import type { AutoReorderSettingsService } from './inventory/reorder-levels/auto-reorder-settings-service.js';
import { createAutoReorderSettingsRouter } from './inventory/reorder-levels/auto-reorder-settings-router.js';
import type { InventoryAbcReportService } from './inventory/abc-report/abc-report-service.js';
import { createInventoryAbcReportRouter } from './inventory/abc-report/abc-report-router.js';
import type { InventoryStockCardService } from './inventory/stock-card/stock-card-service.js';
import { createInventoryStockCardRouter } from './inventory/stock-card/stock-card-router.js';
import type { BankReconciliationService } from './treasury/reconciliation/reconciliation-service.js';
import type { BankReconciliationSettingsService } from './treasury/reconciliation/reconciliation-settings-service.js';
import { createBankReconciliationRouter } from './treasury/reconciliation/reconciliation-router.js';
import { BankReconciliationRolloutPolicy } from './treasury/reconciliation/reconciliation-rollout.js';
import type { PosService } from './pos/pos-service.js';
import { createPosRouter } from './pos/pos-router.js';
import type { PosShiftService } from './pos/shift-service.js';
import type { PosSettingsService } from './pos/pos-settings-service.js';
import type { PosTerminalService } from './pos/pos-terminal-service.js';
import type { PosShiftSummaryService } from './pos/pos-shift-summary-service.js';
import type { PosRecoveryService } from './pos/recovery-service.js';
import { posRequestContextErrors } from './platform/pos-request-context.js';
import { createCashierContextRouter } from './pos/cashier-context-router.js';
import type { CashierContextService } from './pos/cashier-context-service.js';
import type { ApprovalService } from './approvals/approval-service.js';
import { createApprovalRouter } from './approvals/approval-router.js';
import type { NotificationService } from './notifications/notification-service.js';
import { createNotificationRouter } from './notifications/notification-router.js';
import type { ProfessionalProjectService } from './projects/professional-project-service.js';
import { createProfessionalProjectRouter } from './projects/professional-project-router.js';
import type { ProfessionalConflictCheckService } from './projects/professional-conflict-check-service.js';
import { createProfessionalConflictCheckRouter } from './projects/professional-conflict-check-router.js';
import type { GeneralProjectService } from './general-projects/general-project-service.js';
import { createGeneralProjectRouter } from './general-projects/general-project-router.js';
import type { CrmService } from './crm/crm-service.js';
import { createCrmRouter } from './crm/crm-router.js';
import type { ProfessionalProjectPlanningService } from './projects/professional-project-planning-service.js';
import { createProfessionalProjectPlanningRouter } from './projects/professional-project-planning-router.js';
import type { ProfessionalBillingService } from './projects/professional-billing-service.js';
import { createProfessionalBillingRouter } from './projects/professional-billing-router.js';
import type { ProfessionalProjectAccessService } from './projects/professional-project-access-service.js';
import { createProfessionalProjectAccessRouter } from './projects/professional-project-access-router.js';
import type { HrService } from './hr/hr-service.js';
import type { HrCompanyHolidayService } from './hr/hr-company-holiday-service.js';
import type { HrWorkScheduleService } from './hr/hr-work-schedule-service.js';
import type { HrLeaveRequestService } from './hr/hr-leave-request-service.js';
import type { HrLeaveYearClosing } from './hr/hr-leave-year-closing.js';
import type { HrLeaveService } from './hr/hr-leave-service.js';
import { createHrRouter } from './hr/hr-router.js';
import type { ServiceCatalogService } from './service-catalog/service-catalog-service.js';
import type { PayrollService } from './payroll/payroll-service.js';
import { createPayrollRouter } from './payroll/payroll-router.js';
import type { PayrollBankService } from './payroll/payroll-bank-service.js';
import { createServiceCatalogRouter } from './service-catalog/service-catalog-router.js';
import type { EmployeeExpenseService } from './employee-expenses/employee-expense-service.js';
import type { EmployeeAdvanceService } from './employee-advances/employee-advance-service.js';
import type { AttendanceService } from './attendance/attendance-service.js';
import { createAttendanceRouter } from './attendance/attendance-router.js';
import { createEmployeeAdvanceRouter } from './employee-advances/employee-advance-router.js';
import { createEmployeeExpenseRouter } from './employee-expenses/employee-expense-router.js';
import type { PlatformOperationsService } from './platform-operations/platform-operations-service.js';
import type { PlatformBillingService } from './platform-operations/platform-billing-service.js';
import { createPlatformOperationsRouter } from './platform-operations/platform-operations-router.js';
import type {
  PlatformSubscriptionCatalogService,
  PlatformSubscriptionLifecycleService,
} from './platform-subscriptions/platform-subscription-service.js';
import { createPlatformSubscriptionRouter } from './platform-subscriptions/platform-subscription-router.js';
import type { SubscriptionUsageService } from './platform-subscriptions/subscription-usage-service.js';
import { createSubscriptionUsageRouter } from './platform-subscriptions/subscription-usage-router.js';
import type { PlatformPaymentService } from './platform-operations/payments/platform-payment-service.js';
import {
  createPlatformPaymentRouter,
  createPlatformPaymentWebhookHandler,
} from './platform-operations/payments/platform-payment-router.js';

type ClientRequestProblem = {
  status: number;
  title: string;
  messageAr: string;
  reason: string;
  fieldErrors?: Record<string, string[]>;
};

function clientRequestProblem(error: unknown): ClientRequestProblem | undefined {
  if (error instanceof ZodError) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of error.issues) {
      const field = issue.path.map(String).join('.') || '$';
      (fieldErrors[field] ??= []).push(issue.message);
    }
    return {
      status: 400,
      title: 'Validation failed',
      messageAr: 'تحقق من الحقول المطلوبة وصيغ القيم.',
      reason: 'SCHEMA_VALIDATION_FAILED',
      fieldErrors,
    };
  }

  const parserType = error instanceof Error && 'type' in error
    ? (error as Error & { type?: unknown }).type
    : undefined;
  if (parserType === 'entity.parse.failed') {
    return { status: 400, title: 'Invalid JSON', messageAr: 'يجب أن يكون جسم الطلب JSON صالحًا.', reason: 'INVALID_JSON' };
  }
  if (parserType === 'entity.too.large') {
    return { status: 413, title: 'Payload Too Large', messageAr: 'يتجاوز جسم الطلب الحد الأقصى المسموح وهو 1 ميغابايت.', reason: 'PAYLOAD_TOO_LARGE' };
  }
  if (parserType === 'charset.unsupported' || parserType === 'encoding.unsupported') {
    return { status: 415, title: 'Unsupported Media Type', messageAr: 'ترميز جسم الطلب غير مدعوم.', reason: 'UNSUPPORTED_BODY_ENCODING' };
  }
  return undefined;
}

export type AppServices = {
  readiness?: ReadinessCheck;
  metrics?: OperationalMetrics;
  sensitiveRateLimits?: RateLimitStore;
  auth?: AuthService;
  mfa?: MfaService;
  socialAuth?: SocialAuthService;
  registration?: RegistrationService;
  passwordReset?: PasswordResetService;
  users?: UserService;
  organizationMemberships?: OrganizationMembershipService;
  groupCompanyOnboarding?: GroupCompanyOnboardingService;
  intercompany?: IntercompanyService;
  consolidation?: ConsolidationService;
  consolidationOwnership?: ConsolidationOwnershipService;
  workforceAccess?: WorkforceAccessService;
  platformOperations?: PlatformOperationsService;
  platformBilling?: PlatformBillingService;
  platformSubscriptionCatalog?: PlatformSubscriptionCatalogService;
  platformSubscriptionLifecycle?: PlatformSubscriptionLifecycleService;
  subscriptionUsage?: SubscriptionUsageService;
  platformPayments?: PlatformPaymentService;
  companies?: CompanyService;
  printing?: PrintService;
  retailReceipts?: RetailReceiptService;
  barcodeLabels?: BarcodeLabelService;
  eInvoicing?: EInvoicingService;
  audit?: AuditService;
  security?: SecurityEventService;
  fiscal?: FiscalService;
  financialClose?: FinancialCloseService;
  approvals?: ApprovalService;
  notifications?: NotificationService;
  professionalProjects?: ProfessionalProjectService;
  professionalConflictChecks?: ProfessionalConflictCheckService;
  generalProjects?: GeneralProjectService;
  crm?: CrmService;
  professionalProjectPlanning?: ProfessionalProjectPlanningService;
  professionalBilling?: ProfessionalBillingService;
  professionalProjectAccess?: ProfessionalProjectAccessService;
  hr?: HrService;
  hrLeave?: HrLeaveService;
  hrLeaveRequests?: HrLeaveRequestService;
  hrLeaveYears?: HrLeaveYearClosing;
  hrHolidays?: HrCompanyHolidayService;
  hrWorkSchedules?: HrWorkScheduleService;
  serviceCatalog?: ServiceCatalogService;
  payroll?: PayrollService;
  payrollBank?: PayrollBankService;
  employeeExpenses?: EmployeeExpenseService;
  employeeAdvances?: EmployeeAdvanceService;
  attendance?: AttendanceService;
  accounts?: AccountService;
  journals?: ManualJournalService;
  recurringJournals?: RecurringJournalService;
  customers?: CustomerService;
  treasury?: TreasuryService;
  bankReconciliation?: BankReconciliationService;
  /** ADR-122: the company's own bank reconciliation stage; read by the rollout policy. */
  bankReconciliationSettings?: BankReconciliationSettingsService;
  inventory?: InventoryService;
  inventoryCatalog?: InventoryCatalogService;
  inventoryCatalogImport?: InventoryCatalogImportService;
  productImages?: ProductImageService;
  inventoryBarcodes?: InventoryBarcodeService;
  inventoryMovements?: InventoryMovementService;
  inventoryAgingReport?: InventoryAgingReportService;
  inventoryBinLocations?: InventoryBinLocationService;
  inventoryReorderLevels?: InventoryReorderLevelService;
  inventoryAutoReorderSettings?: AutoReorderSettingsService;
  inventoryAbcReport?: InventoryAbcReportService;
  inventoryStockCard?: InventoryStockCardService;
  receipts?: ReceiptService;
  suppliers?: SupplierService;
  payments?: PaymentService;
  cashTransfers?: CashTransferService;
  budgets?: BudgetService;
  cheques?: ChequeService;
  collections?: CollectionFollowUpService;
  collectionReminders?: CollectionReminderService;
  costing?: CostingCardService;
  accountingDefaultMappings?: AccountingDefaultMappingService;
  reports?: ReportService;
  cashFlow?: CashFlowService;
  taxSummary?: TaxSummaryService;
  costCenterActivity?: CostCenterActivityService;
  taxes?: TaxService;
  salesInvoices?: SalesInvoiceService;
  recurringSalesInvoices?: RecurringSalesInvoiceService;
  purchaseInvoices?: PurchaseInvoiceService;
  purchaseOrders?: PurchaseOrderService;
  salesOrders?: SalesOrderService;
  purchaseRequests?: PurchaseRequestService;
  branches?: BranchService;
  branchAccess?: BranchAccessService;
  fixedAssets?: FixedAssetService;
  fixedAssetAcquisitions?: FixedAssetAcquisitionService;
  fixedAssetCounts?: FixedAssetCountService;
  fixedAssetCountReport?: FixedAssetCountReportService;
  fixedAssetLabels?: FixedAssetLabelService;
  fixedAssetImport?: FixedAssetImportService;
  fixedAssetDepreciation?: FixedAssetDepreciationService;
  fixedAssetDisposals?: FixedAssetDisposalService;
  fixedAssetRegisterReport?: FixedAssetRegisterReportService;
  fixedAssetExpiries?: FixedAssetExpiriesService;
  fixedAssetDepreciationForecast?: FixedAssetDepreciationForecastService;
  fixedAssetMaintenance?: FixedAssetMaintenanceService;
  fixedAssetMovements?: FixedAssetMovementService;
  dataImports?: DataImportService;
  pos?: PosService;
  posRecovery?: PosRecoveryService;
  posShifts?: PosShiftService;
  posSettings?: PosSettingsService;
  posTerminals?: PosTerminalService;
  posShiftSummary?: PosShiftSummaryService;
  posContext?: CashierContextService;
  sellingProfiles?: SellingProfileService;
};

export function createApp(config: AppConfig, services: AppServices = {}) {
  if (config.NODE_ENV === 'production' && services.pos && !services.posRecovery) {
    throw new Error('POS requires its recovery service in production composition');
  }
  if (config.NODE_ENV === 'production' && services.pos && !services.posContext) {
    throw new Error('POS requires its cashier context service in production composition');
  }
  if (config.NODE_ENV === 'production' && !services.sensitiveRateLimits) {
    throw new Error('A shared security-sensitive rate-limit store is required in production');
  }
  const app = express();
  const metrics = services.metrics ?? operationalMetrics;

  app.disable('x-powered-by');
  if (config.TRUST_PROXY) app.set('trust proxy', 1);
  app.use(helmet());
  app.use((_request, response, next) => {
    response.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=(), payment=(), usb=()');
    next();
  });
  app.use(cors({ origin: config.WEB_ORIGIN, credentials: true }));
  app.use(requestLogger(config.LOG_REQUESTS ?? false));
  app.use(requestContextMiddleware({
    readDeadlineMs: config.API_READ_DEADLINE_MS ?? 10_000,
    writeDeadlineMs: config.API_WRITE_DEADLINE_MS ?? 15_000,
    registrationWriteDeadlineMs: config.API_REGISTRATION_WRITE_DEADLINE_MS ?? 65_000,
    catalogImportWriteDeadlineMs: Math.min(60_000, (config.HTTP_REQUEST_TIMEOUT_MS ?? 70_000) - 2_000),
    metrics,
  }));
  if (config.NODE_ENV !== 'production') app.use(createOpenApiResponseValidator());
  if (services.platformPayments) {
    app.post(
      '/api/v1/platform/payment-webhooks/:providerCode',
      createRateLimiter({
        scope: 'platform-payment-webhook-network',
        windowMs: config.RATE_LIMIT_WINDOW_MS ?? 60_000,
        max: (config.RATE_LIMIT_MAX ?? 300) * (config.RATE_LIMIT_NETWORK_MULTIPLIER ?? 10),
        metrics,
      }),
      (_request, response, next) => {
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('Pragma', 'no-cache');
        next();
      },
      express.raw({ type: 'application/json', limit: '256kb' }),
      createPlatformPaymentWebhookHandler(services.platformPayments),
    );
  }
  app.use(express.json({ limit: '1mb' }));

  if (config.METRICS_ENABLED) {
    app.get('/metrics', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const expected = config.METRICS_BEARER_TOKEN;
      const supplied = request.header('Authorization')?.match(/^Bearer (.+)$/u)?.[1];
      const authorized = expected
        ? supplied !== undefined && Buffer.byteLength(supplied) === Buffer.byteLength(expected)
          && timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))
        : config.NODE_ENV !== 'production';
      if (!authorized) {
        response.setHeader('WWW-Authenticate', 'Bearer');
        response.status(401).json({
          type: 'about:blank',
          title: 'Unauthorized',
          status: 401,
          code: 'UNAUTHENTICATED',
          messageAr: 'يلزم رمز تشغيل صالح للوصول إلى القياسات.',
          requestId: response.locals.requestId,
        });
        return;
      }
      response.type('text/plain; version=0.0.4; charset=utf-8').send(metrics.renderPrometheus());
    });
  }

  const live = (_request: express.Request, response: express.Response) => {
    response.json({ status: 'ok', service: 'mcap-finance-api' });
  };
  const ready = async (_request: express.Request, response: express.Response) => {
    if (!services.readiness) {
      response.json({ status: 'ok', service: 'mcap-finance-api' });
      return;
    }
    try {
      const checks = await services.readiness.check();
      response.json({ status: 'ok', service: 'mcap-finance-api', checks });
    } catch (error) {
      logEvent('error', 'readiness_failed', { reason: error instanceof Error ? error.message : 'UNKNOWN' });
      response.status(503).json({ status: 'error', service: 'mcap-finance-api', checks: { database: 'error' } });
    }
  };

  app.get('/live', live);
  app.get('/health', ready);
  app.get('/ready', ready);

  const windowMs = config.RATE_LIMIT_WINDOW_MS ?? 60_000;
  app.use('/api/v1', (_request, response, next) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Pragma', 'no-cache');
    response.setHeader('Expires', '0');
    next();
  });
  const networkMultiplier = config.RATE_LIMIT_NETWORK_MULTIPLIER ?? 10;
  const generalMax = config.RATE_LIMIT_MAX ?? 300;
  app.use('/api/v1', createRateLimiter({
    scope: 'api-network',
    windowMs,
    max: generalMax * networkMultiplier,
    metrics,
  }));
  app.use('/api/v1', createRateLimiter({
    scope: 'api-session',
    windowMs,
    max: generalMax,
    identity: sessionOrNetworkRateLimitIdentity,
    metrics,
  }));
  const sensitiveLimiter = (scope: string, max: number, identity = networkRateLimitIdentity) => createRateLimiter({
    scope,
    windowMs,
    max,
    identity,
    ...(services.sensitiveRateLimits ? { store: services.sensitiveRateLimits } : {}),
    metrics,
  });
  const sensitivePair = (scope: string, principalMax: number) => [
    sensitiveLimiter(
      `${scope}-network`,
      principalMax * networkMultiplier,
    ),
    sensitiveLimiter(`${scope}-principal`, principalMax, credentialOrNetworkRateLimitIdentity),
  ] as const;
  app.get(
    '/api/v1/auth/csrf',
    sensitiveLimiter(
      'csrf-network',
      (config.AUTH_RATE_LIMIT_MAX ?? 20) * networkMultiplier,
    ),
  );
  app.post('/api/v1/auth/login', ...sensitivePair('login', config.AUTH_RATE_LIMIT_MAX ?? 20));
  app.post('/api/v1/auth/login/mfa', ...sensitivePair('login-mfa', config.AUTH_RATE_LIMIT_MAX ?? 20));
  app.post('/api/v1/auth/mfa/{*path}', ...sensitivePair('mfa-settings', config.AUTH_RATE_LIMIT_MAX ?? 20));
  app.post('/api/v1/auth/social/:provider/start', ...sensitivePair('social-auth-start', config.AUTH_RATE_LIMIT_MAX ?? 20));
  app.get('/api/v1/auth/social/google/callback', sensitiveLimiter('social-auth-google-callback', (config.AUTH_RATE_LIMIT_MAX ?? 20) * networkMultiplier));
  app.post('/api/v1/auth/social/apple/callback', sensitiveLimiter('social-auth-apple-callback', (config.AUTH_RATE_LIMIT_MAX ?? 20) * networkMultiplier));
  app.get('/api/v1/auth/social/accounts', ...sensitivePair('social-account-read', config.AUTH_RATE_LIMIT_MAX ?? 20));
  app.delete('/api/v1/auth/social/accounts/:provider', ...sensitivePair('social-account-unlink', config.AUTH_RATE_LIMIT_MAX ?? 20));
  app.get('/api/v1/auth/social/onboarding/options', ...sensitivePair('social-onboarding-options', config.REGISTRATION_RATE_LIMIT_MAX ?? 5));
  app.post('/api/v1/auth/social/onboarding', ...sensitivePair('social-onboarding', config.REGISTRATION_RATE_LIMIT_MAX ?? 5));
  app.delete('/api/v1/auth/social/onboarding', ...sensitivePair('social-onboarding-cancel', config.REGISTRATION_RATE_LIMIT_MAX ?? 5));
  const registrationLimiters = sensitivePair('registration', config.REGISTRATION_RATE_LIMIT_MAX ?? 5);
  app.post('/api/v1/auth/register', ...registrationLimiters);
  app.post('/api/v1/auth/register/resend', ...registrationLimiters);
  app.post('/api/v1/auth/register/verify', ...registrationLimiters);
  const passwordResetLimiters = sensitivePair('password-reset', config.PASSWORD_RESET_RATE_LIMIT_MAX ?? 5);
  app.post('/api/v1/auth/password/forgot', ...passwordResetLimiters);
  app.post('/api/v1/auth/password/reset', ...passwordResetLimiters);
  // ADR-170: the public costing calculator needs no session and reads no company data.
  app.post(`/api/v1${PUBLIC_COSTING_PREVIEW_PATH}`, sensitiveLimiter('public-costing-preview', PUBLIC_COSTING_RATE_LIMIT_MAX));
  app.use('/api/v1', createPublicCostingRouter());
  if (services.auth) app.use('/api/v1/auth', createAuthRouter(services.auth, config.SESSION_COOKIE_SECURE));
  if (services.auth && services.mfa) app.use('/api/v1/auth/mfa', createMfaRouter(services.auth, services.mfa));
  if (services.socialAuth) app.use('/api/v1/auth/social', createSocialAuthRouter(services.socialAuth, config.SESSION_COOKIE_SECURE));
  if (services.auth && services.registration) app.use('/api/v1/auth/register', createRegistrationRouter(services.auth, services.registration));
  if (services.auth && services.passwordReset) app.use('/api/v1/auth/password', createPasswordResetRouter(services.auth, services.passwordReset));
  if (services.auth && services.platformOperations && services.platformBilling) app.use('/api/v1', createPlatformOperationsRouter(services.auth, services.platformOperations, services.platformBilling));
  if (services.auth && services.platformSubscriptionCatalog && services.platformSubscriptionLifecycle) {
    app.use('/api/v1', createPlatformSubscriptionRouter(
      services.auth,
      services.platformSubscriptionCatalog,
      services.platformSubscriptionLifecycle,
    ));
  }
  if (services.auth && services.platformPayments) {
    app.use('/api/v1', createPlatformPaymentRouter(services.auth, services.platformPayments));
  }
  if (services.auth && services.subscriptionUsage) {
    app.use('/api/v1', createSubscriptionUsageRouter(services.auth, services.subscriptionUsage));
  }
  if (services.auth && services.users && services.workforceAccess) app.use('/api/v1', createUserRouter(services.auth, services.users, services.workforceAccess));
  if (services.auth && services.organizationMemberships) app.use('/api/v1', createOrganizationOwnerRouter(services.auth, services.organizationMemberships, services.groupCompanyOnboarding));
  if (services.auth && services.intercompany) app.use('/api/v1', createIntercompanyRouter(services.auth, services.intercompany));
  if (services.auth && services.consolidation) app.use('/api/v1', createConsolidationRouter(services.auth, services.consolidation));
  if (services.auth && services.consolidationOwnership) app.use('/api/v1', createConsolidationOwnershipRouter(services.auth, services.consolidationOwnership));
  if (services.auth && services.companies) app.use('/api/v1', createCompanyRouter(services.auth, services.companies));
  if (services.auth && services.printing) app.use('/api/v1', createPrintRouter(services.auth, services.printing));
  if (services.auth && services.retailReceipts) app.use('/api/v1', createRetailReceiptRouter(services.auth, services.retailReceipts));
  if (services.auth && services.barcodeLabels) app.use('/api/v1', createBarcodeLabelRouter(services.auth, services.barcodeLabels));
  if (services.auth && services.eInvoicing) app.use('/api/v1', createEInvoicingRouter(services.auth, services.eInvoicing));
  if (services.auth && services.audit) app.use('/api/v1', createAuditRouter(services.auth, services.audit));
  if (services.auth && services.security) app.use('/api/v1', createSecurityEventRouter(services.auth, services.security));
  if (services.auth && services.fiscal) app.use('/api/v1', createFiscalRouter(services.auth, services.fiscal, services.financialClose));
  if (services.auth && services.approvals) app.use('/api/v1', createApprovalRouter(services.auth, services.approvals));
  if (services.auth && services.notifications) app.use('/api/v1', createNotificationRouter(services.auth, services.notifications));
  if (services.auth && services.professionalProjects) app.use('/api/v1', createProfessionalProjectRouter(services.auth, services.professionalProjects));
  if (services.auth && services.professionalConflictChecks) app.use('/api/v1', createProfessionalConflictCheckRouter(services.auth, services.professionalConflictChecks));
  if (services.auth && services.generalProjects) app.use('/api/v1', createGeneralProjectRouter(services.auth, services.generalProjects));
  if (services.auth && services.crm) app.use('/api/v1', createCrmRouter(services.auth, services.crm));
  if (services.auth && services.professionalProjectPlanning) app.use('/api/v1', createProfessionalProjectPlanningRouter(services.auth, services.professionalProjectPlanning));
  if (services.auth && services.professionalBilling) app.use('/api/v1', createProfessionalBillingRouter(services.auth, services.professionalBilling));
  if (services.auth && services.professionalProjectAccess) app.use('/api/v1', createProfessionalProjectAccessRouter(services.auth, services.professionalProjectAccess));
  app.get('/api/v1/hr/work-schedules', sensitiveLimiter('hr-work-schedules-read', generalMax * networkMultiplier));
  app.post('/api/v1/hr/work-schedules', ...sensitivePair('hr-work-schedules-create', generalMax));
  app.patch('/api/v1/hr/work-schedules/:workScheduleId', ...sensitivePair('hr-work-schedules-update', generalMax));
  if (services.auth && services.hr && services.hrLeave && services.hrLeaveRequests && services.hrLeaveYears && services.hrHolidays && services.hrWorkSchedules) app.use('/api/v1', createHrRouter(services.auth, services.hr, services.hrLeave, services.hrLeaveRequests, services.hrLeaveYears, services.hrHolidays, services.hrWorkSchedules));
  if (services.auth && services.serviceCatalog) app.use('/api/v1', createServiceCatalogRouter(services.auth, services.serviceCatalog));
  if (services.auth && services.payroll) app.use('/api/v1', createPayrollRouter(services.auth, services.payroll, services.payrollBank));
  if (services.auth && services.employeeExpenses) app.use('/api/v1', createEmployeeExpenseRouter(services.auth, services.employeeExpenses));
  if (services.auth && services.employeeAdvances) app.use('/api/v1', createEmployeeAdvanceRouter(services.auth, services.employeeAdvances));
  if (services.auth && services.attendance) app.use('/api/v1', createAttendanceRouter(services.auth, services.attendance));
  if (services.auth && services.accountingDefaultMappings) app.use('/api/v1', createAccountingDefaultMappingRouter(services.auth, services.accountingDefaultMappings));
  if (services.auth && services.accounts) app.use('/api/v1', createAccountRouter(services.auth, services.accounts));
  if (services.auth && services.journals) app.use('/api/v1', createManualJournalRouter(services.auth, services.journals));
  if (services.auth && services.recurringJournals) app.use('/api/v1', createRecurringJournalRouter(services.auth, services.recurringJournals));
  if (services.auth && services.customers) app.use('/api/v1', createCustomerRouter(services.auth, services.customers));
  if (services.auth && services.treasury) app.use('/api/v1', createTreasuryRouter(services.auth, services.treasury));
  if (services.auth && services.bankReconciliation) app.use('/api/v1', createBankReconciliationRouter(
    services.auth,
    services.bankReconciliation,
    new BankReconciliationRolloutPolicy(
      config.BANK_RECONCILIATION_ENABLED ?? false,
      config.BANK_RECONCILIATION_COMPANY_IDS ?? '',
      config.BANK_RECONCILIATION_ROLLOUT_STAGE ?? 'OFF',
      services.bankReconciliationSettings,
    ),
    services.bankReconciliationSettings,
  ));
  if (services.auth && services.inventory) app.use('/api/v1', createInventoryRouter(services.auth, services.inventory));
  if (services.auth && services.inventoryCatalogImport) app.use('/api/v1', createInventoryCatalogImportRouter(services.auth, services.inventoryCatalogImport));
  if (services.auth && services.inventoryCatalog) app.use('/api/v1', createInventoryCatalogRouter(services.auth, services.inventoryCatalog));
  if (services.auth && services.productImages) app.use('/api/v1', createProductImageRouter(
    services.auth,
    services.productImages,
    config.PRODUCT_IMAGE_MAX_UPLOAD_BYTES ?? 5 * 1_024 * 1_024,
  ));
  if (services.auth && services.inventoryBarcodes) app.use('/api/v1', createInventoryBarcodeRouter(services.auth, services.inventoryBarcodes));
  if (services.auth && services.inventoryMovements) app.use('/api/v1', createInventoryMovementRouter(services.auth, services.inventoryMovements));
  if (services.auth && services.inventoryAgingReport) app.use('/api/v1', createInventoryAgingReportRouter(services.auth, services.inventoryAgingReport));
  if (services.auth && services.inventoryBinLocations) app.use('/api/v1', createInventoryBinLocationRouter(services.auth, services.inventoryBinLocations));
  if (services.auth && services.inventoryReorderLevels) app.use('/api/v1', createInventoryReorderLevelRouter(services.auth, services.inventoryReorderLevels));
  if (services.auth && services.inventoryAutoReorderSettings) app.use('/api/v1', createAutoReorderSettingsRouter(services.auth, services.inventoryAutoReorderSettings));
  if (services.auth && services.inventoryAbcReport) app.use('/api/v1', createInventoryAbcReportRouter(services.auth, services.inventoryAbcReport));
  if (services.auth && services.inventoryStockCard) app.use('/api/v1', createInventoryStockCardRouter(services.auth, services.inventoryStockCard));
  if (services.auth && services.receipts) app.use('/api/v1', createReceiptRouter(services.auth, services.receipts));
  if (services.auth && services.suppliers) app.use('/api/v1', createSupplierRouter(services.auth, services.suppliers));
  if (services.auth && services.payments) app.use('/api/v1', createPaymentRouter(services.auth, services.payments));
  if (services.auth && services.cashTransfers) app.use('/api/v1', createCashTransferRouter(services.auth, services.cashTransfers));
  if (services.auth && services.budgets) app.use('/api/v1', createBudgetRouter(services.auth, services.budgets));
  if (services.auth && services.cheques) app.use('/api/v1', createChequeRouter(services.auth, services.cheques));
  if (services.auth && services.collections) app.use('/api/v1', createCollectionFollowUpRouter(services.auth, services.collections));
  if (services.auth && services.collectionReminders) app.use('/api/v1', createCollectionReminderRouter(services.auth, services.collectionReminders));
  if (services.auth && services.costing) app.use('/api/v1', createCostingRouter(services.auth, services.costing));
  if (services.auth && services.taxes) app.use('/api/v1', createTaxRouter(services.auth, services.taxes));
  if (services.auth && services.salesInvoices) app.use('/api/v1', createSalesInvoiceRouter(services.auth, services.salesInvoices, services.reports));
  if (services.auth && services.recurringSalesInvoices) app.use('/api/v1', createRecurringSalesInvoiceRouter(services.auth, services.recurringSalesInvoices));
  if (services.auth && services.purchaseInvoices) app.use('/api/v1', createPurchaseInvoiceRouter(services.auth, services.purchaseInvoices, services.reports));
  if (services.auth && services.purchaseOrders) app.use('/api/v1', createPurchaseOrderRouter(services.auth, services.purchaseOrders));
  if (services.auth && services.salesOrders) app.use('/api/v1', createSalesOrderRouter(services.auth, services.salesOrders));
  if (services.auth && services.purchaseRequests) app.use('/api/v1', createPurchaseRequestRouter(services.auth, services.purchaseRequests));
  if (services.auth && services.branches) app.use('/api/v1', createBranchRouter(services.auth, services.branches, services.branchAccess));
  if (services.auth && services.fixedAssetImport) app.use('/api/v1', createFixedAssetImportRouter(services.auth, services.fixedAssetImport));
  if (services.auth && services.fixedAssetAcquisitions) app.use('/api/v1', createFixedAssetAcquisitionRouter(services.auth, services.fixedAssetAcquisitions));
  if (services.auth && services.fixedAssets) app.use('/api/v1', createFixedAssetRouter(services.auth, services.fixedAssets));
  if (services.auth && services.fixedAssetCounts) app.use('/api/v1', createFixedAssetCountRouter(services.auth, services.fixedAssetCounts));
  if (services.auth && services.fixedAssetCountReport) app.use('/api/v1', createFixedAssetCountReportRouter(services.auth, services.fixedAssetCountReport));
  if (services.auth && services.fixedAssetLabels) app.use('/api/v1', createFixedAssetLabelRouter(services.auth, services.fixedAssetLabels));
  if (services.auth && services.fixedAssetDepreciation) app.use('/api/v1', createFixedAssetDepreciationRouter(services.auth, services.fixedAssetDepreciation));
  if (services.auth && services.fixedAssetDisposals) app.use('/api/v1', createFixedAssetDisposalRouter(services.auth, services.fixedAssetDisposals));
  if (services.auth && services.fixedAssetRegisterReport) app.use('/api/v1', createFixedAssetRegisterReportRouter(services.auth, services.fixedAssetRegisterReport));
  if (services.auth && services.fixedAssetExpiries) app.use('/api/v1', createFixedAssetExpiriesRouter(services.auth, services.fixedAssetExpiries));
  if (services.auth && services.fixedAssetDepreciationForecast) app.use('/api/v1', createFixedAssetDepreciationForecastRouter(services.auth, services.fixedAssetDepreciationForecast));
  if (services.auth && services.fixedAssetMaintenance) app.use('/api/v1', createFixedAssetMaintenanceRouter(services.auth, services.fixedAssetMaintenance));
  if (services.auth && services.fixedAssetMovements) app.use('/api/v1', createFixedAssetMovementRouter(services.auth, services.fixedAssetMovements));
  if (services.auth && services.reports) app.use('/api/v1', createReportRouter(services.auth, services.reports, services.cashFlow, services.taxSummary, services.costCenterActivity, services.inventoryMovements?.inventoryCount));
  if (services.auth && services.dataImports) app.use('/api/v1', createDataImportRouter(services.auth, services.dataImports));
  if (services.auth && services.pos) app.use('/api/v1', createPosRouter(services.auth, services.pos, services.posRecovery, services.posShifts, services.posSettings, services.posTerminals, services.posShiftSummary));
  if (services.auth && services.posContext) app.use('/api/v1', createCashierContextRouter(services.auth, services.posContext));
  if (services.auth && services.sellingProfiles) app.use('/api/v1', createSellingProfileRouter(services.auth, services.sellingProfiles));

  if (config.NODE_ENV === 'production' || config.SERVE_WEB_ASSETS) {
    const webRoot = fileURLToPath(new URL('../../web/dist/', import.meta.url));
    app.use(express.static(webRoot, {
      index: false,
      setHeaders: (response, filePath) => {
        if (/[\\/]assets[\\/]/u.test(filePath)) {
          response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }));
    app.use((request, response, next) => {
      if (request.method !== 'GET' || request.path.startsWith('/api/') || !request.accepts('html')) {
        next();
        return;
      }
      response.setHeader('Cache-Control', 'no-store');
      response.sendFile('index.html', { root: webRoot }, (error) => {
        if (error) next(error);
      });
    });
  }

  app.use((_request, response) => {
    response.status(404).json({
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      code: 'NOT_FOUND',
      messageAr: 'المسار المطلوب غير موجود.',
      requestId: response.locals.requestId,
    });
  });

  const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
    if (response.writableEnded || response.destroyed) return;
    if (error instanceof ClientDisconnectedError) return;
    const requestProblem = clientRequestProblem(error);
    if (requestProblem) {
      response.status(requestProblem.status).json({
        type: 'about:blank',
        title: requestProblem.title,
        status: requestProblem.status,
        code: 'VALIDATION_ERROR',
        messageAr: requestProblem.messageAr,
        requestId: response.locals.requestId,
        fieldErrors: requestProblem.fieldErrors,
        details: { reason: requestProblem.reason },
      });
      return;
    }
    if (error instanceof BranchReferenceError) {
      // ADR-035: a module that does not translate the branch port's refusal itself.
      const status = error.reason === 'BRANCH_ACCESS_DENIED' ? 403 : 422;
      response.status(status).json({
        type: 'about:blank',
        title: error.reason === 'BRANCH_ACCESS_DENIED' ? 'Branch access denied' : 'Invalid branch',
        status,
        code: error.reason,
        messageAr: error.reason === 'BRANCH_ACCESS_DENIED' ? 'لا تملك صلاحية العمل في هذا الفرع.' : 'الفرع غير موجود أو غير نشط.',
        requestId: response.locals.requestId,
      });
      return;
    }
    if (error instanceof AuthError) {
      const status = authErrorStatus(error.reason);
      response.status(status).json({ type: 'about:blank', title: 'Authentication failed', status, code: error.reason });
      return;
    }
    if (error instanceof TransactionRetryExhaustedError) {
      response.status(503).json({
        type: 'about:blank',
        title: 'Transaction retry exhausted',
        status: 503,
        code: error.code,
        messageAr: 'تعذر إكمال العملية بسبب تعارض متزامن مؤقت. أعد المحاولة.',
        requestId: response.locals.requestId,
      });
      return;
    }
    if (error instanceof RequestDeadlineExceededError || error instanceof TransactionDeadlineExceededError) {
      response.status(504).json({
        type: 'about:blank',
        title: 'Request deadline exceeded',
        status: 504,
        code: error.code,
        messageAr: 'تجاوزت العملية المهلة الآمنة. تحقق من حالتها وأعد المحاولة بمفتاح Idempotency نفسه عند توفره.',
        requestId: response.locals.requestId,
      });
      return;
    }
    logEvent('error', 'request_failed', {
      requestId: response.locals.requestId,
      error: error instanceof Error ? error.name : 'UnknownError',
      ...(typeof error === 'object' && error !== null && 'code' in error
        ? { errorCode: String(error.code) }
        : {}),
      ...(typeof error === 'object' && error !== null && 'meta' in error && typeof error.meta === 'object' && error.meta !== null && 'code' in error.meta
        ? { databaseCode: String(error.meta.code) }
        : {}),
      ...(error instanceof OpenApiResponseContractError
        ? {
            operationId: error.operationId,
            responseStatus: error.status,
            contractReason: error.reason,
            contractIssues: error.issues?.slice(0, 20).map((issue) => ({
              code: issue.code,
              path: issue.path.map(String).join('.'),
              message: issue.message,
            })),
          }
        : {}),
    });
    response.status(500).json({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      code: 'INTERNAL_ERROR',
      requestId: response.locals.requestId,
    });
  };
  app.use(posRequestContextErrors);
  app.use(errorHandler);

  return app;
}
