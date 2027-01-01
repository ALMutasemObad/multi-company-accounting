import 'dotenv/config';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { hash, verify } from 'argon2';
import { randomBytes } from 'node:crypto';
import { AuthService } from './auth/auth-service.js';
import { MfaService } from './auth/mfa-service.js';
import { TotpSecretVault } from './auth/totp.js';
import { PrismaAuthStore } from './auth/prisma-auth-store.js';
import { createDatabase } from './database.js';
import { UserService } from './users/user-service.js';
import { FiscalService } from './fiscal/fiscal-service.js';
import { AccountService } from './accounts/account-service.js';
import { ManualJournalService } from './journals/manual-journal-service.js';
import { RecurringJournalService } from './journals/recurring-journal-service.js';
import { RecurringSalesInvoiceService } from './sales/recurring-sales-invoice-service.js';
import { CustomerService } from './sales/customer-service.js';
import { SupplierService } from './suppliers/supplier-service.js';
import { ReportService } from './reports/report-service.js';
import { createCompanyService } from './composition/create-company-service.js';
import { PrintService } from './printing/print-service.js';
import { createRetailReceiptService } from './composition/create-retail-receipt-service.js';
import { createAuditService } from './composition/create-audit-service.js';
import { createFinancialDocumentServices } from './composition/create-financial-document-services.js';
import { createEInvoiceIssuer, createEInvoicingService } from './composition/create-e-invoicing-service.js';
import { SourceAccrualPostingService } from './core-accounting/source-accruals/source-accrual-posting.js';
import { SourcePaymentDraftAdapter } from './payments/source-payment-draft-adapter.js';
import { AccountingDefaultMappingService } from './core-accounting/default-mappings/accounting-default-mapping-service.js';
import { createSecurityEventService } from './composition/create-security-event-service.js';
import { DatabaseReadinessService } from './operations/readiness-service.js';
import { closeGracefully } from './operations/graceful-shutdown.js';
import { logEvent } from './operations/logger.js';
import { createCompanyProvisioningService } from './composition/create-company-provisioning-service.js';
import { createRegistrationOwnerPorts } from './composition/create-registration-owner-ports.js';
import { RegistrationService } from './registration/registration-service.js';
import { DevelopmentRegistrationMailer, ResendRegistrationMailer } from './registration/registration-mailer.js';
import { INVENTORY_REORDER_POINT_REACHED, PASSWORD_RESET_REQUESTED, PrismaOutboxAppender, REGISTRATION_VERIFICATION_REQUESTED, type OutboxHandler } from './outbox/outbox.js';
import { OutboxWorker } from './outbox/outbox-worker.js';
import { RegistrationVerificationHandler } from './registration/registration-verification-handler.js';
import { PasswordResetService } from './auth/password-reset-service.js';
import { PasswordResetHandler } from './auth/password-reset-handler.js';
import { ApprovalNotificationHandler } from './notifications/approval-notification-handler.js';
import { NotificationService } from './notifications/notification-service.js';
import { APPROVAL_REQUEST_CREATED, APPROVAL_REQUEST_DECIDED } from './notifications/notification-events.js';
import { configureHttpServerTimeouts } from './operations/http-server.js';
import { operationalMetrics } from './operations/metrics.js';
import { PrismaRateLimitStore } from './operations/rate-limit.js';
import { TaxService } from './tax/tax-service.js';
import { TreasuryService } from './treasury/treasury-service.js';
import { CashTransferService } from './treasury/cash-transfer-service.js';
import { BudgetService } from './budgets/budget-service.js';
import { ChequeService } from './treasury/cheque-service.js';
import { CollectionFollowUpService } from './sales/collection-follow-up-service.js';
import { CollectionReminderHandler } from './sales/collection-reminder-handler.js';
import { LogOnlyCollectionReminderMailer, ResendCollectionReminderMailer } from './sales/collection-reminder-mailer.js';
import { CollectionReminderScheduler } from './sales/collection-reminder-scheduler.js';
import { COLLECTION_REMINDER_QUEUED, CollectionReminderService } from './sales/collection-reminder-service.js';
import { CostingCardService } from './costing/costing-card-service.js';
import { DataImportService } from './imports/data-import-service.js';
import { InventoryService } from './inventory/inventory-service.js';
import { InventoryCatalogService } from './inventory/inventory-catalog-service.js';
import { InventoryCatalogImportService } from './inventory/inventory-catalog-import-service.js';
import { InventoryBarcodeService } from './inventory/inventory-barcode-service.js';
import { InventoryMovementService } from './inventory/inventory-movement-service.js';
import { InventoryAgingReportService } from './inventory/inventory-aging-report/inventory-aging-report-service.js';
import { PrismaInventoryAgingReportPort } from './inventory/inventory-aging-report/prisma-inventory-aging-report-port.js';
import { InventoryBinLocationService } from './inventory/bin-locations/bin-location-service.js';
import { InventoryReorderLevelService } from './inventory/reorder-levels/reorder-level-service.js';
import { InventoryPurchaseReplenishmentAdapter } from './inventory/reorder-levels/purchase-replenishment-adapter.js';
import { AutoReorderSettingsService } from './inventory/reorder-levels/auto-reorder-settings-service.js';
import { AutoReorderHandler } from './purchases/auto-reorder-handler.js';
import { InventoryAbcReportService } from './inventory/abc-report/abc-report-service.js';
import { InventoryStockCardService } from './inventory/stock-card/stock-card-service.js';
import { BankStatementParser } from './treasury/reconciliation/bank-statement-parser.js';
import { PrismaReconciliationLedgerQueryAdapter } from './treasury/reconciliation/adapters/prisma-reconciliation-ledger-query-adapter.js';
import { BankReconciliationService } from './treasury/reconciliation/reconciliation-service.js';
import { BankReconciliationSettingsService } from './treasury/reconciliation/reconciliation-settings-service.js';
import { FinancialCloseService } from './fiscal/financial-close-service.js';
import { TreasuryFinancialCloseReadinessAdapter } from './treasury/financial-close-readiness-adapter.js';
import { InventoryFinancialCloseReadinessAdapter } from './inventory/financial-close-readiness-adapter.js';
import { CompanyCurrencyFinancialCloseReadinessAdapter } from './companies/financial-close-readiness-adapter.js';
import { SettlementFinancialCloseReadinessAdapter } from './reports/financial-close-readiness-adapter.js';
import { CashFlowService } from './reports/cash-flow-service.js';
import { PrismaCashFlowLedgerQueryAdapter } from './reports/adapters/prisma-cash-flow-ledger-query-adapter.js';
import { TreasuryCashFlowAccountAdapter } from './treasury/cash-flow-account-adapter.js';
import { TaxSummaryService } from './reports/tax-summary-service.js';
import { PrismaTaxSummaryQueryAdapter } from './reports/adapters/prisma-tax-summary-query-adapter.js';
import { CostCenterActivityService } from './reports/cost-center-activity-service.js';
import { PrismaCostCenterActivityLedgerQueryAdapter } from './reports/adapters/prisma-cost-center-activity-ledger-query-adapter.js';
import { PosService } from './pos/pos-service.js';
import { PosRecoveryService } from './pos/recovery-service.js';
import { PrismaPosRecoveryQueryAdapter } from './platform/prisma-pos-recovery-query-adapter.js';
import { PrismaPosSaleQueryAdapter } from './pos/adapters/prisma-pos-sale-query-adapter.js';
import { PrismaPosShiftTreasuryAdapter } from "./pos/adapters/prisma-pos-shift-treasury-adapter.js";
import { SourceAccrualPosVarianceAdapter } from "./pos/adapters/source-accrual-pos-variance-adapter.js";
import { PosShiftService } from "./pos/shift-service.js";
import { PosSettingsService } from "./pos/pos-settings-service.js";
import { PosTerminalService } from "./pos/pos-terminal-service.js";
import { PosShiftSummaryService } from "./pos/pos-shift-summary-service.js";
import { PrismaPosTerminalReferenceAdapter } from "./pos/adapters/prisma-pos-terminal-reference-adapter.js";
import { PurchaseOrderService } from "./purchases/purchase-order-service.js";
import { PurchaseRequestService } from "./purchases/purchase-request-service.js";
import { PurchaseRequestApprovalAdapter } from "./purchases/purchase-request-approval-adapter.js";
import { SalesOrderService } from "./sales/sales-order-service.js";
import { SalesOrderStockInventoryAdapter } from "./inventory/sales-order-stock-adapter.js";
import { BranchService } from "./branches/branch-service.js";
import { BranchAccessService } from "./branches/branch-access-service.js";
import { ApprovalDecisionEligibility } from './approvals/approval-decision-eligibility.js';
import { ApprovalService } from './approvals/approval-service.js';
import { PayrollService } from './payroll/payroll-service.js';
import { PayrollBankService } from './payroll/payroll-bank-service.js';
import { PayrollVault } from './payroll/payroll-vault.js';
import { PayrollApprovalAdapter } from './payroll/payroll-approval-adapter.js';
import { PayrollCompanyAdapter } from './companies/payroll-company-adapter.js';
import { PayrollOwnerAdapter } from './users/payroll-owner-adapter.js';
import { PayrollEmployeeAdapter } from './hr/payroll-employee-adapter.js';
import { FinancialCloseApprovalAdapter } from './fiscal/financial-close-approval-adapter.js';
import { ProfessionalProjectService } from './projects/professional-project-service.js';
import { ProfessionalConflictCheckService } from './projects/professional-conflict-check-service.js';
import { GeneralProjectService } from './general-projects/general-project-service.js';
import { GeneralProjectEmployeeAdapter } from './hr/general-project-employee-adapter.js';
import { GeneralProjectCustomerAdapter } from './sales/general-project-customer-adapter.js';
import { ProfessionalProjectPlanningService } from './projects/professional-project-planning-service.js';
import { ProfessionalProjectAccessService } from './projects/professional-project-access-service.js';
import { ProfessionalCustomerAdapter } from './sales/professional-customer-adapter.js';
import { ProfessionalPeopleAdapter } from './users/professional-people-adapter.js';
import { HrService } from './hr/hr-service.js';
import { HrLeaveApprovalAdapter } from './hr/hr-leave-approval-adapter.js';
import { HrCompanyHolidayService } from './hr/hr-company-holiday-service.js';
import { HrWorkScheduleService } from './hr/hr-work-schedule-service.js';
import { HrEndOfServiceEstimateService } from './hr/hr-end-of-service-estimate-service.js';
import { PayrollWageQueryAdapter } from './payroll/payroll-wage-query-port.js';
import { HrEndOfServiceAdapter } from './payroll/hr-end-of-service-adapter.js';
import { HrLeaveRequestService } from './hr/hr-leave-request-service.js';
import { HrLeaveYearClosing } from './hr/hr-leave-year-closing.js';
import { HrLeaveService } from './hr/hr-leave-service.js';
import { HrLeaveStatusSync } from './hr/hr-leave-status.js';
import { ServiceCatalogService } from './service-catalog/service-catalog-service.js';
import { ServiceCatalogRevenueAccountAdapter } from './accounts/service-catalog-revenue-account-adapter.js';
import { ServiceCatalogOutputTaxAdapter } from './tax/service-catalog-output-tax-adapter.js';
import { HrIdentityAdapter } from './users/hr-identity-adapter.js';
import { HrEmployeeAccountAdapter } from './hr/employee-account-adapter.js';
import { IdentityAccountAdapter } from './users/identity-account-adapter.js';
import { WorkforceAccessService } from './workforce-access/workforce-access-service.js';
import { PrismaPlatformAnalyticsQueryAdapter } from './platform-operations/prisma-platform-analytics-query-adapter.js';
import { PlatformBillingService } from './platform-operations/platform-billing-service.js';
import {
  PlatformSubscriptionCatalogService,
  PlatformSubscriptionLifecycleService,
} from './platform-subscriptions/platform-subscription-service.js';
import { createPlatformOperationsService } from './composition/create-platform-operations-service.js';
import { PrismaAuditAppendAdapter } from './audit/prisma-audit-append-adapter.js';
import { ProfessionalEmployeeAdapter } from './hr/professional-employee-adapter.js';
import { ProfessionalOpportunityAdapter } from './crm/professional-opportunity-adapter.js';
import { ProfessionalTimesheetApprovalAdapter } from './projects/professional-timesheet-approval-adapter.js';
import { ProfessionalBillingCurrencyAdapter } from './companies/professional-billing-currency-adapter.js';
import { ProfessionalBillingService } from './projects/professional-billing-service.js';
import { PrismaAccountingAccountQueryAdapter } from './accounts/prisma-account-query-adapter.js';
import { PrismaAccountReferenceLockAdapter } from './accounts/prisma-account-reference-lock-adapter.js';
import { AccountUsageGuard } from './accounts/account-usage-guard.js';
import { CoreAccountUsageQueryAdapter } from './accounts/core-account-usage-query-adapter.js';
import { SalesAccountUsageQueryAdapter } from './sales/sales-account-usage-query-adapter.js';
import { PurchasesAccountUsageQueryAdapter } from './purchases/purchases-account-usage-query-adapter.js';
import { TaxAccountUsageQueryAdapter } from './tax/tax-account-usage-query-adapter.js';
import { TreasuryAccountUsageQueryAdapter } from './treasury/treasury-account-usage-query-adapter.js';
import { InventoryAccountUsageQueryAdapter } from './inventory/inventory-account-usage-query-adapter.js';
import { ReportingAccountUsageQueryAdapter } from './reports/reporting-account-usage-adapter.js';
import { FixedAssetAccountUsageQueryAdapter } from './fixed-assets/fixed-asset-account-usage-query-adapter.js';
import { FixedAssetService } from './fixed-assets/fixed-asset-service.js';
import { FixedAssetCountService } from './fixed-assets/fixed-asset-count-service.js';
import { FixedAssetCountReportService } from './fixed-assets/fixed-asset-count-report-service.js';
import { FixedAssetDepreciationService } from './fixed-assets/fixed-asset-depreciation-service.js';
import { FixedAssetAcquisitionService } from './fixed-assets/fixed-asset-acquisition-service.js';
import { FixedAssetDisposalService } from './fixed-assets/fixed-asset-disposal-service.js';
import { FixedAssetRegisterReportService } from './fixed-assets/fixed-asset-register-report-service.js';
import { FixedAssetExpiriesService } from './fixed-assets/fixed-asset-expiries-service.js';
import { FixedAssetDepreciationForecastService } from './fixed-assets/fixed-asset-depreciation-forecast-service.js';
import { FixedAssetMaintenanceService } from './fixed-assets/fixed-asset-maintenance-service.js';
import { FixedAssetMovementService } from './fixed-assets/fixed-asset-movement-service.js';
import { userBranchScope } from './branches/branch-reference.js';
import { FixedAssetDisposalApprovalAdapter } from './fixed-assets/fixed-asset-disposal-approval-adapter.js';
import { createFixedAssetImportService } from './composition/create-fixed-asset-import-service.js';
import { createFixedAssetLabelService } from './composition/create-fixed-asset-label-service.js';
import { createBarcodeLabelService } from './composition/create-barcode-label-service.js';
import { CompanyCapabilityService } from './platform-subscriptions/company-capability-service.js';
import { PrismaCompanyEntitlementQueryAdapter } from './platform-subscriptions/prisma-company-entitlement-query-adapter.js';
import { PrismaPlatformBillingSubscriptionSnapshotAdapter } from './platform-subscriptions/prisma-platform-billing-subscription-snapshot-adapter.js';
import { PlatformSubscriptionPaymentEvidenceAdapter } from './platform-operations/payments/platform-subscription-payment-evidence-adapter.js';
import { createPlatformPaymentService } from './composition/create-platform-payment-service.js';
import { createSubscriptionUsageService } from './composition/create-subscription-usage-service.js';
import { createSellingProfileService } from './composition/create-selling-profile-service.js';
import { createCashierContextService } from './composition/create-cashier-context-service.js';
import { CrmService } from './crm/crm-service.js';
import { CrmWorkforceAdapter } from './hr/crm-workforce-adapter.js';
import { CrmCurrencyAdapter } from './companies/crm-currency-adapter.js';
import { createOrganizationMembershipService } from './composition/create-organization-membership-service.js';
import { createIntercompanyService } from './composition/create-intercompany-service.js';
import { createConsolidationService } from './composition/create-consolidation-service.js';
import { createConsolidationOwnershipService } from './composition/create-consolidation-ownership-service.js';
import { createGroupCompanyOnboardingService } from './composition/create-group-company-onboarding-service.js';
import { AttendanceService } from './attendance/attendance-service.js';
import { AttendanceWorkforceAdapter } from './hr/attendance-workforce-adapter.js';
import { EmployeeAdvanceService } from './employee-advances/employee-advance-service.js';
import { PayrollAdvanceAdapter } from './employee-advances/payroll-advance-adapter.js';
import { EmployeeAdvanceEmployeeAdapter } from './hr/employee-advance-employee-adapter.js';
import { EmployeeAdvanceCashAdapter } from './treasury/employee-advance-cash-adapter.js';
import { EmployeeExpenseService } from './employee-expenses/employee-expense-service.js';
import { EmployeeExpenseApprovalAdapter } from './employee-expenses/employee-expense-approval-adapter.js';
import { StockCountApprovalAdapter } from './inventory/inventory-count/stock-count-approval-adapter.js';
import { EmployeeExpenseEmployeeAdapter } from './hr/employee-expense-employee-adapter.js';
import { EmployeeExpenseCostCenterAdapter } from './accounts/employee-expense-cost-center-adapter.js';
import { EmployeeExpenseCurrencyAdapter } from './companies/employee-expense-currency-adapter.js';
import { OidcProviderAdapter } from './social-auth/oidc-provider-adapter.js';
import { SocialAuthService } from './social-auth/social-auth-service.js';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ProductImageFilesystem } from './media/product-image-filesystem.js';
import { ProductImageProcessor } from './media/product-image-processor.js';
import { ProductImageService } from './inventory/product-image-service.js';

const config = loadConfig();
if (!config.DATABASE_URL) throw new Error('DATABASE_URL is required to start the API');
operationalMetrics.configure({
  windowMs: config.ALERT_WINDOW_MS,
  minimumTransactionSamples: config.ALERT_MIN_TRANSACTION_SAMPLES,
  deadlockRatioThreshold: config.ALERT_DEADLOCK_RATIO_THRESHOLD,
  retryExhaustedRatioThreshold: config.ALERT_RETRY_EXHAUSTED_RATIO_THRESHOLD,
  requestDeadlineCountThreshold: config.ALERT_REQUEST_DEADLINE_COUNT_THRESHOLD,
  outboxLagMsThreshold: config.ALERT_OUTBOX_LAG_MS_THRESHOLD,
  outboxDeadLetterCountThreshold: config.ALERT_OUTBOX_DEAD_LETTER_COUNT_THRESHOLD,
  cooldownMs: config.ALERT_COOLDOWN_MS,
});
const database = createDatabase(config.DATABASE_URL);
const applicationRoot = fileURLToPath(new URL('../../../', import.meta.url));
const productImageFilesystem = new ProductImageFilesystem({
  root: config.MEDIA_ROOT!,
  prohibitedRoots: [applicationRoot, path.join(applicationRoot, 'apps', 'web', 'dist')],
});
const productImages = new ProductImageService(
  database,
  new ProductImageProcessor({
    maxUploadBytes: config.PRODUCT_IMAGE_MAX_UPLOAD_BYTES,
    maxInputPixels: config.PRODUCT_IMAGE_MAX_INPUT_PIXELS,
  }),
  productImageFilesystem,
);
const accountQueries = new PrismaAccountingAccountQueryAdapter();
const accountReferenceLocks = new PrismaAccountReferenceLockAdapter();
const manualJournals = new ManualJournalService(database, accountReferenceLocks);
const accountUsageGuard = new AccountUsageGuard([
  new CoreAccountUsageQueryAdapter(),
  new SalesAccountUsageQueryAdapter(),
  new PurchasesAccountUsageQueryAdapter(),
  new TaxAccountUsageQueryAdapter(),
  new TreasuryAccountUsageQueryAdapter(),
  new InventoryAccountUsageQueryAdapter(),
  new ReportingAccountUsageQueryAdapter(),
  new FixedAssetAccountUsageQueryAdapter(),
]).activate();
const accountUsageComposition = accountUsageGuard.completeness();
const taxes = new TaxService(database, accountReferenceLocks, accountQueries);
const treasury = new TreasuryService(database, accountReferenceLocks, accountQueries);
// ADR-122: always constructed, so a company can turn reconciliation on in its own settings.
// The rollout policy still answers FEATURE_NOT_AVAILABLE while the effective stage is OFF.
const bankReconciliation = new BankReconciliationService(
  database,
  new BankStatementParser(),
  new PrismaReconciliationLedgerQueryAdapter(),
);
const bankReconciliationSettings = new BankReconciliationSettingsService(database);
// ADR-073: outside production a fixed development key keeps local setup simple;
// production enables two-step sign-in only once MFA_TOTP_ENCRYPTION_KEY is set.
const mfaKeyMaterial = config.MFA_TOTP_ENCRYPTION_KEY
  ?? (config.NODE_ENV === 'production' ? undefined : 'development-only-mfa-totp-encryption-key');
const mfa = new MfaService(database, {
  vault: mfaKeyMaterial ? new TotpSecretVault(mfaKeyMaterial) : null,
  issuer: config.MFA_TOTP_ISSUER,
});
const companyCapabilities = new CompanyCapabilityService(
  new PrismaCompanyEntitlementQueryAdapter(database),
);
const auth = new AuthService(new PrismaAuthStore(database), { verify }, {
  preAuthTtlMinutes: config.PRE_AUTH_TTL_MINUTES,
  sessionTtlHours: config.SESSION_TTL_HOURS,
  companyCapabilities,
  secondFactor: mfa,
});
const socialProviders = {
  ...(config.GOOGLE_OIDC_ENABLED ? { GOOGLE: new OidcProviderAdapter({ provider: 'GOOGLE', clientId: config.GOOGLE_OIDC_CLIENT_ID!, clientSecret: config.GOOGLE_OIDC_CLIENT_SECRET!, redirectUri: config.GOOGLE_OIDC_REDIRECT_URI!, authorizationEndpoint: config.GOOGLE_OIDC_AUTHORIZATION_ENDPOINT, tokenEndpoint: config.GOOGLE_OIDC_TOKEN_ENDPOINT, jwksUri: config.GOOGLE_OIDC_JWKS_URI }) } : {}),
  ...(config.APPLE_OIDC_ENABLED ? { APPLE: new OidcProviderAdapter({ provider: 'APPLE', clientId: config.APPLE_OIDC_CLIENT_ID!, clientSecret: config.APPLE_OIDC_CLIENT_SECRET!, redirectUri: config.APPLE_OIDC_REDIRECT_URI!, authorizationEndpoint: config.APPLE_OIDC_AUTHORIZATION_ENDPOINT, tokenEndpoint: config.APPLE_OIDC_TOKEN_ENDPOINT, jwksUri: config.APPLE_OIDC_JWKS_URI }) } : {}),
};
const companyProvisioning = createCompanyProvisioningService(database);
const registrationOwners = createRegistrationOwnerPorts(database);
const socialAuth = new SocialAuthService(database, {
  // Ephemeral only while every provider is disabled; config validation requires a stable secret before enablement.
  transactionSecret: config.SOCIAL_AUTH_TRANSACTION_SECRET ?? randomBytes(32).toString('base64url'),
  transactionTtlMinutes: config.SOCIAL_AUTH_TRANSACTION_TTL_MINUTES,
  sessionTtlHours: config.SESSION_TTL_HOURS,
  secondFactorChallengeTtlMinutes: config.PRE_AUTH_TTL_MINUTES,
  providers: socialProviders,
  // A new company through Google follows the same switch as the password registration.
  ...(config.SELF_REGISTRATION_ENABLED ? { onboarding: {
    continuationTtlMinutes: config.SOCIAL_ONBOARDING_CONTINUATION_TTL_MINUTES,
    provisioning: companyProvisioning,
    owners: registrationOwners,
  } } : {}),
});
const registrationMailer = config.REGISTRATION_EMAIL_MODE === 'resend'
  ? new ResendRegistrationMailer(config.RESEND_API_KEY!, config.REGISTRATION_EMAIL_FROM!)
  : new DevelopmentRegistrationMailer(config.REGISTRATION_EMAIL_CAPTURE_PATH);
const registrationAuditPepper = config.REGISTRATION_AUDIT_PEPPER ?? 'development-only-registration-audit-pepper';
const registrationTokenSecret = config.REGISTRATION_TOKEN_SECRET ?? 'development-only-registration-token-secret';
const outboxAppender = new PrismaOutboxAppender(config.OUTBOX_MAX_ATTEMPTS);
const registration = config.SELF_REGISTRATION_ENABLED
  ? new RegistrationService(
      database,
      companyProvisioning,
      outboxAppender,
      registrationOwners,
      {
        auditPepper: registrationAuditPepper,
      },
    )
  : undefined;
const registrationVerificationHandler = registration
  ? new RegistrationVerificationHandler(database, registrationMailer, {
      tokenTtlHours: config.REGISTRATION_TOKEN_TTL_HOURS,
      publicAppUrl: config.WEB_ORIGIN,
      tokenSecret: registrationTokenSecret,
      auditPepper: registrationAuditPepper,
    })
  : undefined;
const passwordReset = config.PASSWORD_RESET_ENABLED
  ? new PasswordResetService(database, { hash }, outboxAppender, {
      tokenTtlMinutes: config.PASSWORD_RESET_TOKEN_TTL_MINUTES,
    })
  : undefined;
const passwordResetHandler = passwordReset
  ? new PasswordResetHandler(database, registrationMailer, {
      tokenTtlMinutes: config.PASSWORD_RESET_TOKEN_TTL_MINUTES,
      publicAppUrl: config.WEB_ORIGIN,
      tokenSecret: registrationTokenSecret,
    })
  : undefined;
const outboxHandlers = new Map<string, OutboxHandler>();
if (registrationVerificationHandler) outboxHandlers.set(REGISTRATION_VERIFICATION_REQUESTED, registrationVerificationHandler.handle);
if (passwordResetHandler) outboxHandlers.set(PASSWORD_RESET_REQUESTED, passwordResetHandler.handle);
const approvalNotificationHandler = new ApprovalNotificationHandler(database);
outboxHandlers.set(APPROVAL_REQUEST_CREATED, approvalNotificationHandler.handle);
outboxHandlers.set(APPROVAL_REQUEST_DECIDED, approvalNotificationHandler.handle);
outboxHandlers.set('DataImportCommitted', async (event) => { logEvent('info', 'data_import_committed', { eventId: event.eventId, aggregateId: event.aggregateId, companyId: event.companyId?.toString() ?? null }); });
const outboxWorker = outboxHandlers.size
  ? new OutboxWorker(database, outboxHandlers, {
      pollIntervalMs: config.OUTBOX_POLL_INTERVAL_MS,
      leaseMs: config.OUTBOX_LEASE_MS,
      batchSize: config.OUTBOX_BATCH_SIZE,
      baseBackoffMs: config.OUTBOX_BASE_BACKOFF_MS,
      handlerTimeoutMs: config.OUTBOX_HANDLER_TIMEOUT_MS,
      retentionDays: config.OUTBOX_RETENTION_DAYS,
      metrics: operationalMetrics,
    })
  : undefined;
const customers = new CustomerService(database, accountReferenceLocks, accountQueries);
const suppliers = new SupplierService(database, accountReferenceLocks, accountQueries);
const inventoryCatalog = new InventoryCatalogService(database);
const inventoryBarcodes = new InventoryBarcodeService(database);
const inventoryMovements = new InventoryMovementService(database);
const inventoryAgingReport = new InventoryAgingReportService(new PrismaInventoryAgingReportPort(database));
const {
  salesInvoices,
  purchaseInvoices,
  receipts,
  payments,
} = createFinancialDocumentServices(database, {
  taxes,
  inventory: inventoryCatalog,
  stock: inventoryMovements,
  treasury,
  accountReferences: accountReferenceLocks,
  eInvoices: createEInvoiceIssuer(),
});
// ADR-140: collection follow-ups and automatic reminders share the overdue overview.
const collections = new CollectionFollowUpService(database, (context, input) => salesInvoices.receivablesAging(context, input));
const collectionReminders = new CollectionReminderService(
  database,
  collections,
  (companyId, input) => salesInvoices.companyReceivablesAging(companyId, input),
  outboxAppender,
  config.COLLECTION_REMINDER_EMAIL_MODE === 'resend'
    ? new ResendCollectionReminderMailer(config.RESEND_API_KEY!, config.COLLECTION_REMINDER_EMAIL_FROM!)
    : new LogOnlyCollectionReminderMailer(),
);
outboxHandlers.set(COLLECTION_REMINDER_QUEUED, new CollectionReminderHandler(collectionReminders).handle);
const collectionReminderScheduler = config.COLLECTION_REMINDERS_SCHEDULER_ENABLED
  ? new CollectionReminderScheduler(collectionReminders, config.COLLECTION_REMINDER_SCHEDULER_INTERVAL_MS)
  : undefined;
const posSaleQueries = new PrismaPosSaleQueryAdapter(database);
const posShiftTreasury = new PrismaPosShiftTreasuryAdapter();
const posSettings = new PosSettingsService(database, posShiftTreasury);
const pos = new PosService(database, salesInvoices, receipts, posSaleQueries, { credits: salesInvoices, refunds: receipts, detail: posSaleQueries }, posSettings);
const purchaseOrders = new PurchaseOrderService(database, purchaseInvoices);
const purchaseRequests = new PurchaseRequestService(database, purchaseOrders, new InventoryPurchaseReplenishmentAdapter());
// ADR-123: the worker reads its handler map on each claim, so registering here is in time.
outboxHandlers.set(INVENTORY_REORDER_POINT_REACHED, new AutoReorderHandler(purchaseRequests).handle);
const salesOrders = new SalesOrderService(database, salesInvoices, undefined, new SalesOrderStockInventoryAdapter());
const branches = new BranchService(database);
const branchAccess = new BranchAccessService(database);
const posTerminals = new PosTerminalService(database, new PrismaPosTerminalReferenceAdapter());
const posShifts = new PosShiftService(database, posShiftTreasury, new SourceAccrualPosVarianceAdapter(new SourceAccrualPostingService()));
const posRecovery = new PosRecoveryService(new PrismaPosRecoveryQueryAdapter(database));
const dataImports = new DataImportService(database, customers, suppliers, salesInvoices, purchaseInvoices, outboxAppender);
const fiscal = new FiscalService(database);
const financialClose = new FinancialCloseService(database, {
  treasury: new TreasuryFinancialCloseReadinessAdapter(),
  inventory: new InventoryFinancialCloseReadinessAdapter(),
  currencies: new CompanyCurrencyFinancialCloseReadinessAdapter(),
  settlements: new SettlementFinancialCloseReadinessAdapter(),
});
const professionalProjects = new ProfessionalProjectService(
  database,
  new ProfessionalCustomerAdapter(database),
  new ProfessionalPeopleAdapter(database),
  new ProfessionalEmployeeAdapter(database),
  new ProfessionalOpportunityAdapter(),
);
const professionalConflictChecks = new ProfessionalConflictCheckService(database, new ProfessionalCustomerAdapter(database));
const generalProjects = new GeneralProjectService(database, new GeneralProjectEmployeeAdapter(database), new GeneralProjectCustomerAdapter(database));
const professionalProjectPlanning = new ProfessionalProjectPlanningService(database);
const professionalProjectAccess = new ProfessionalProjectAccessService(database, new ProfessionalPeopleAdapter(database));
const professionalBilling = new ProfessionalBillingService(
  database,
  new ProfessionalBillingCurrencyAdapter(database),
  salesInvoices,
);
const crm = new CrmService(
  database,
  new CrmWorkforceAdapter(database),
  customers,
  customers,
  new CrmCurrencyAdapter(database),
  new PrismaAuditAppendAdapter(),
);
const sourceFinancialPorts = {
  accruals: new SourceAccrualPostingService(),
  payments: new SourcePaymentDraftAdapter(payments),
};
const employeeExpenses = new EmployeeExpenseService(
  database,
  new EmployeeExpenseEmployeeAdapter(),
  new EmployeeExpenseCostCenterAdapter(database),
  new EmployeeExpenseCurrencyAdapter(),
  sourceFinancialPorts,
);
const attendance = new AttendanceService(database, new AttendanceWorkforceAdapter());
const employeeAdvances = new EmployeeAdvanceService(
  database,
  new EmployeeAdvanceEmployeeAdapter(),
  new EmployeeExpenseCostCenterAdapter(database),
  new EmployeeExpenseCurrencyAdapter(),
  new EmployeeAdvanceCashAdapter(),
  sourceFinancialPorts.accruals,
);
const payrollVault = PayrollVault.fromEnvironment(process.env);
const payroll = payrollVault ? new PayrollService(database, new PayrollCompanyAdapter(), new PayrollOwnerAdapter(), new PayrollEmployeeAdapter(), payrollVault, { ...sourceFinancialPorts, advances: new PayrollAdvanceAdapter(employeeAdvances) }) : undefined;
const payrollBank = payrollVault ? new PayrollBankService(database, new PayrollCompanyAdapter(), new PayrollOwnerAdapter(), new PayrollEmployeeAdapter(), payrollVault) : undefined;
const accountingDefaultMappings = new AccountingDefaultMappingService(database);
const fixedAssetDisposals = new FixedAssetDisposalService(database, accountReferenceLocks, accountQueries);
const hrLeaveRequests = new HrLeaveRequestService(database);
const hrLeaveYears = new HrLeaveYearClosing(database);
const hrHolidays = new HrCompanyHolidayService(database);
const hrWorkSchedules = new HrWorkScheduleService(database);
const hrEndOfServiceEstimate = new HrEndOfServiceEstimateService(database, new HrEndOfServiceAdapter(new PayrollOwnerAdapter(), payrollVault ? new PayrollWageQueryAdapter(payrollVault) : null, (companyId) => companyCapabilities.allows(companyId, 'payroll.agreements.manage')));
const hrLeaveStatusSync = config.HR_LEAVE_STATUS_SYNC_ENABLED ? new HrLeaveStatusSync(database) : undefined;
const approvals = new ApprovalService(database, {
  ...(payroll ? { PAYROLL_RUN: new PayrollApprovalAdapter(payroll) } : {}),
  FINANCIAL_CLOSE_RUN: new FinancialCloseApprovalAdapter(financialClose),
  PROFESSIONAL_TIMESHEET: new ProfessionalTimesheetApprovalAdapter(professionalProjects),
  EMPLOYEE_EXPENSE_CLAIM: new EmployeeExpenseApprovalAdapter(employeeExpenses),
  STOCK_COUNT_SESSION: new StockCountApprovalAdapter(inventoryMovements),
  FIXED_ASSET_DISPOSAL: new FixedAssetDisposalApprovalAdapter(fixedAssetDisposals),
  PURCHASE_REQUEST: new PurchaseRequestApprovalAdapter(purchaseRequests),
  LEAVE_REQUEST: new HrLeaveApprovalAdapter(hrLeaveRequests),
}, new ApprovalDecisionEligibility(companyCapabilities), outboxAppender);
const notifications = new NotificationService(database);
const hr = new HrService(database, new HrIdentityAdapter(database));
const hrLeave = new HrLeaveService(database);
const serviceCatalog = new ServiceCatalogService(database,
  new ServiceCatalogRevenueAccountAdapter(database), new ServiceCatalogOutputTaxAdapter(database));
const users = new UserService(database);
const workforceAccess = new WorkforceAccessService(
  database,
  new HrEmployeeAccountAdapter(database),
  new IdentityAccountAdapter(database),
);
const platformAnalytics = new PrismaPlatformAnalyticsQueryAdapter(database);

async function startServer() {
  await productImageFilesystem.initialize();
  const platformOperations = await createPlatformOperationsService(database, platformAnalytics, config);
  const platformBilling = new PlatformBillingService(
    database,
    platformOperations,
    platformAnalytics,
    new PrismaAuditAppendAdapter(),
    undefined,
    new PrismaPlatformBillingSubscriptionSnapshotAdapter(),
  );
  const subscriptionAudit = new PrismaAuditAppendAdapter();
  const subscriptionOperatorAuthorization = {
    async isOperator(userId: bigint) {
      return (await platformOperations.capabilities(userId)).platformOperations;
    },
  };
  const platformSubscriptionCatalog = new PlatformSubscriptionCatalogService(
    database,
    subscriptionOperatorAuthorization,
  );
  const platformSubscriptionLifecycle = new PlatformSubscriptionLifecycleService(
    database,
    subscriptionOperatorAuthorization,
    subscriptionAudit,
    undefined,
    new PlatformSubscriptionPaymentEvidenceAdapter(),
  );
  const platformPayments = createPlatformPaymentService(
    database,
    platformOperations,
    platformAnalytics,
    new PrismaAuditAppendAdapter(),
    config,
  );
  const app = createApp(config, {
    readiness: new DatabaseReadinessService(database, config.READINESS_TIMEOUT_MS, {
      complete: accountUsageComposition.complete,
      enforcementEnabled: accountUsageComposition.enforcementEnabled,
    }),
    metrics: operationalMetrics,
    sensitiveRateLimits: new PrismaRateLimitStore(
      database,
      config.RATE_LIMIT_IDENTITY_SECRET ?? 'local-development-rate-limit-identity-secret',
    ),
    auth,
    mfa,
    socialAuth,
    ...(registration ? { registration } : {}),
    ...(passwordReset ? { passwordReset } : {}),
    users,
    organizationMemberships: createOrganizationMembershipService(database),
    groupCompanyOnboarding: createGroupCompanyOnboardingService(database),
    intercompany: createIntercompanyService(database),
    consolidation: createConsolidationService(database),
    consolidationOwnership: createConsolidationOwnershipService(database),
    workforceAccess,
    platformOperations,
    platformBilling,
    platformSubscriptionCatalog,
    platformSubscriptionLifecycle,
    subscriptionUsage: createSubscriptionUsageService(database, platformAnalytics),
    platformPayments,
    companies: createCompanyService(database),
    printing: new PrintService(database),
    retailReceipts: createRetailReceiptService(database),
    barcodeLabels: createBarcodeLabelService(database),
    eInvoicing: createEInvoicingService(database),
    audit: createAuditService(database),
    security: createSecurityEventService(database),
    fiscal,
    financialClose,
    approvals,
    notifications,
    professionalProjects,
    professionalConflictChecks,
    generalProjects,
    crm,
    professionalProjectPlanning,
    professionalProjectAccess,
    professionalBilling,
    hr,
    hrLeave,
    hrLeaveRequests, hrLeaveYears, hrHolidays, hrWorkSchedules, hrEndOfServiceEstimate,
    serviceCatalog,
    ...(payroll ? { payroll } : {}),
    ...(payrollBank ? { payrollBank } : {}),
    employeeExpenses,
    employeeAdvances,
    attendance,
    accountingDefaultMappings,
    accounts: new AccountService(database, accountUsageGuard),
    journals: manualJournals,
    recurringJournals: new RecurringJournalService(database, manualJournals),
    customers,
    treasury,
    bankReconciliation,
    bankReconciliationSettings,
    inventory: new InventoryService(database),
    inventoryCatalog,
    inventoryCatalogImport: new InventoryCatalogImportService(database),
    productImages,
    inventoryBarcodes,
    inventoryMovements,
    inventoryAgingReport,
    inventoryBinLocations: new InventoryBinLocationService(database),
    inventoryReorderLevels: new InventoryReorderLevelService(database),
    inventoryAutoReorderSettings: new AutoReorderSettingsService(database, outboxAppender),
    inventoryAbcReport: new InventoryAbcReportService(database, userBranchScope),
    inventoryStockCard: new InventoryStockCardService(database),
    receipts,
    suppliers,
    payments,
    cashTransfers: new CashTransferService(database),
    budgets: new BudgetService(database),
    cheques: new ChequeService(database),
    collections,
    collectionReminders,
    costing: new CostingCardService(database),
    reports: new ReportService(database),
    cashFlow: new CashFlowService(database, new PrismaCashFlowLedgerQueryAdapter(), accountReferenceLocks, new TreasuryCashFlowAccountAdapter()),
    taxSummary: new TaxSummaryService(database, new PrismaTaxSummaryQueryAdapter()),
    costCenterActivity: new CostCenterActivityService(database, new PrismaCostCenterActivityLedgerQueryAdapter()),
    taxes,
    salesInvoices,
    recurringSalesInvoices: new RecurringSalesInvoiceService(database, salesInvoices),
    purchaseInvoices,
    dataImports,
    pos,
    posRecovery,
    posShifts,
    posSettings,
    posTerminals,
    posShiftSummary: new PosShiftSummaryService(database),
    purchaseOrders,
    purchaseRequests,
    salesOrders,
    branches,
    branchAccess,
    fixedAssets: new FixedAssetService(database, accountReferenceLocks, accountQueries),
    fixedAssetAcquisitions: new FixedAssetAcquisitionService(database),
    fixedAssetCounts: new FixedAssetCountService(database),
    fixedAssetCountReport: new FixedAssetCountReportService(database),
    fixedAssetLabels: createFixedAssetLabelService(database),
    fixedAssetImport: createFixedAssetImportService(database),
    fixedAssetDepreciation: new FixedAssetDepreciationService(database),
    fixedAssetDisposals,
    fixedAssetRegisterReport: new FixedAssetRegisterReportService(database, userBranchScope),
    fixedAssetExpiries: new FixedAssetExpiriesService(database, userBranchScope),
    fixedAssetDepreciationForecast: new FixedAssetDepreciationForecastService(database, userBranchScope),
    fixedAssetMaintenance: new FixedAssetMaintenanceService(database),
    fixedAssetMovements: new FixedAssetMovementService(database),
    posContext: createCashierContextService(database),
    sellingProfiles: createSellingProfileService(database, accountReferenceLocks),
  });

  const server = app.listen(config.PORT, () => {
    logEvent('info', 'api_started', {
      port: config.PORT,
      environment: config.NODE_ENV,
      requestTimeoutMs: config.HTTP_REQUEST_TIMEOUT_MS,
      headersTimeoutMs: config.HTTP_HEADERS_TIMEOUT_MS,
      keepAliveTimeoutMs: config.HTTP_KEEP_ALIVE_TIMEOUT_MS,
      accountUsageGuardComplete: accountUsageComposition.complete,
      accountUsageGuardEnforcementEnabled: accountUsageComposition.enforcementEnabled,
      accountUsageGuardMissingOwners: accountUsageComposition.missingOwners,
    });
    outboxWorker?.start();
    hrLeaveStatusSync?.start();
    collectionReminderScheduler?.start();
  });
  configureHttpServerTimeouts(server, {
    requestTimeoutMs: config.HTTP_REQUEST_TIMEOUT_MS,
    headersTimeoutMs: config.HTTP_HEADERS_TIMEOUT_MS,
    keepAliveTimeoutMs: config.HTTP_KEEP_ALIVE_TIMEOUT_MS,
  });

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logEvent('info', 'api_shutdown_started', { signal });
    try {
      const workerStopped = Promise.all([outboxWorker?.stop(), hrLeaveStatusSync?.stop(), collectionReminderScheduler?.stop()]);
      await closeGracefully(server, async () => {
        await workerStopped;
        await database.$disconnect();
      }, config.SHUTDOWN_TIMEOUT_MS);
      logEvent('info', 'api_shutdown_completed');
    } catch (error) {
      process.exitCode = 1;
      logEvent('error', 'api_shutdown_failed', { reason: error instanceof Error ? error.message : 'UNKNOWN' });
    }
  };

  process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
  process.once('SIGINT', () => { void shutdown('SIGINT'); });
}

void startServer().catch(async (error) => {
  process.exitCode = 1;
  logEvent('error', 'api_start_failed', { reason: error instanceof Error ? error.message : 'UNKNOWN' });
  await database.$disconnect().catch(() => undefined);
});
