import { describe, expect, it } from 'vitest';
import {
  createCompanyCurrencyRequestSchema,
  createReceiptRequestSchema,
  guardedOpenApiOperations,
  loginRequestSchema,
  openApiContractCoverage,
  openApiOperationRoutes,
  openApiRequestBodySchemas,
  parseOpenApiResponseBody,
  completePasswordResetRequestSchema,
  startPasswordResetRequestSchema,
  resendSelfRegistrationVerificationRequestSchema,
  startSelfRegistrationRequestSchema,
  verifySelfRegistrationRequestSchema,
  selectCompanyContextRequestSchema,
  replaceCompanySettingsRequestSchema,
  replaceCompanyCurrenciesRequestSchema,
  updateCurrentCompanyRequestSchema,
  upsertCompanyExchangeRateRequestSchema,
  type LoginRequest,
} from '../src/generated/openapi-request-guards.js';

describe('generated OpenAPI request guards', () => {
  it('guards general project requests independently of the legacy professional project contract', () => {
    const managerEmployeeId = '7a76e4d7-cfa4-49fa-846f-e7b024d67820';
    expect(openApiRequestBodySchemas.createGeneralProject.parse({ nameAr: ' مشروع عام ', customerId: '9007199254740993', managerEmployeeId }))
      .toMatchObject({ nameAr: 'مشروع عام', customerId: 9007199254740993n, managerEmployeeId });
    expect(openApiRequestBodySchemas.createGeneralProject.safeParse({ nameAr: 'مشروع', kind: 'LEGAL_MATTER' }).success).toBe(false);
    expect(openApiRequestBodySchemas.updateGeneralProject.safeParse({ version: 0 }).success).toBe(false);
    expect(openApiRequestBodySchemas.assignGeneralProjectMember.safeParse({ version: 0, employeeId: managerEmployeeId, role: 'PROFESSIONAL' }).success).toBe(false);
    expect(openApiRequestBodySchemas.transitionGeneralProject.safeParse({ version: 0, status: 'ON_HOLD', reason: 'short' }).success).toBe(false);
  });
  it('accepts distinct subscription modules after BigInt conversion and rejects duplicates', () => {
    const draft = {
      displayName: 'Free BHD', description: null, billingCycle: 'MONTHLY', currencyCode: 'BHD',
      recurringFee: '0', includedUsers: 1000000, pricePerAdditionalUser: '0',
      includedEmployees: 1000000, pricePerAdditionalEmployee: '0',
      includedPostedDocuments: 1000000, pricePerAdditionalPostedDocument: '0',
      taxRate: '0', paymentTermsDays: 0, trialDays: 0,
      effectiveFrom: '2026-09-30T00:00:00.000Z', selfServicePolicy: 'IMMEDIATE_FREE',
      modules: [
        { moduleId: '1', selectionMode: 'INCLUDED', additionalRecurringFee: null },
        { moduleId: '2', selectionMode: 'INCLUDED', additionalRecurringFee: null },
      ],
      version: 2,
    };
    expect(openApiRequestBodySchemas.updatePlatformSubscriptionPlanDraft.parse(draft).modules)
      .toEqual([{ ...draft.modules[0], moduleId: 1n }, { ...draft.modules[1], moduleId: 2n }]);
    expect(openApiRequestBodySchemas.updatePlatformSubscriptionPlanDraft.safeParse({
      ...draft, modules: [draft.modules[0], { ...draft.modules[0] }],
    }).success).toBe(false);
  });

  it('exposes the guarded operation inventory', () => {
    expect(openApiContractCoverage).toEqual({ operations: 628, requestBodies: 336, responseBodies: 4197 });
    expect(openApiOperationRoutes).toMatchObject({
      'GET /service-catalog/selection-options': 'listServiceSelectionOptions',
      'GET /service-catalog/reference-options/revenue-accounts': 'listServiceRevenueAccountOptions',
      'GET /service-catalog/reference-options/output-tax-rates': 'listServiceOutputTaxOptions',
      'GET /general-projects': 'listGeneralProjects',
      'GET /fixed-assets': 'listFixedAssets',
      'POST /fixed-assets/{assetId}/void': 'voidFixedAsset',
      'GET /fixed-assets/{assetId}/maintenance': 'listFixedAssetMaintenance',
      'POST /fixed-assets/{assetId}/maintenance': 'openFixedAssetMaintenance',
      'POST /fixed-assets/{assetId}/maintenance/{recordId}/return': 'returnFixedAssetMaintenance',
      'POST /fixed-assets/{assetId}/maintenance/{recordId}/cancel': 'cancelFixedAssetMaintenance',
      'PATCH /fixed-asset-categories/{categoryId}': 'updateFixedAssetCategory',
      'POST /fixed-asset-counts/{countId}/scans': 'scanFixedAssetCount',
      'POST /fixed-asset-counts/{countId}/lines/{lineId}/reset': 'resetFixedAssetCountLine',
      'GET /general-projects/{generalProjectId}/phases': 'listGeneralProjectPhases',
      'POST /general-projects/{generalProjectId}/phases': 'createGeneralProjectPhase',
      'PATCH /general-projects/{generalProjectId}/phases/{phaseId}': 'updateGeneralProjectPhase',
      'GET /general-projects/{generalProjectId}/phases/{phaseId}/tasks': 'listGeneralProjectTasks',
      'POST /general-projects/{generalProjectId}/phases/{phaseId}/tasks': 'createGeneralProjectTask',
      'PATCH /general-projects/{generalProjectId}/tasks/{taskId}': 'updateGeneralProjectTask',
      'GET /general-projects/{generalProjectId}/tasks/{taskId}/assignments': 'listGeneralProjectTaskAssignments',
      'POST /general-projects/{generalProjectId}/tasks/{taskId}/assignments': 'assignGeneralProjectTaskMember',
      'POST /general-projects/{generalProjectId}/tasks/{taskId}/assignments/{assignmentId}/unassign': 'unassignGeneralProjectTaskMember',
      'POST /general-projects/{generalProjectId}/tasks/{taskId}/transition': 'transitionGeneralProjectTask',
      'POST /general-projects/{generalProjectId}/tasks/{taskId}/progress': 'progressGeneralProjectTask',
      'GET /general-projects/{generalProjectId}/task-dependencies': 'listGeneralProjectTaskDependencies',
      'GET /general-projects/{generalProjectId}/task-options': 'listGeneralProjectTaskOptions',
      'POST /general-projects/{generalProjectId}/follow': 'followGeneralProject',
      'POST /general-projects/{generalProjectId}/unfollow': 'unfollowGeneralProject',
      'GET /general-projects/{generalProjectId}/comments': 'listGeneralProjectComments',
      'POST /general-projects/{generalProjectId}/comments': 'addGeneralProjectComment',
      'POST /general-projects/{generalProjectId}/task-dependencies': 'addGeneralProjectTaskDependency',
      'POST /general-projects/{generalProjectId}/task-dependencies/{dependencyId}/remove': 'removeGeneralProjectTaskDependency',
      'POST /general-projects/{generalProjectId}/phases/{phaseId}/transition': 'transitionGeneralProjectPhase',
      'POST /general-projects': 'createGeneralProject',
      'POST /general-projects/{generalProjectId}/transition': 'transitionGeneralProject',
      'GET /pos/context/identity': 'getPosContextIdentity',
      'GET /auth/social/accounts': 'getCurrentSocialAccounts',
      'DELETE /auth/social/accounts/{provider}': 'unlinkCurrentSocialAccount',
      'GET /pos/context/period': 'resolvePosContextPeriod',
      'GET /pos/context/references/{field}/{referenceId}': 'getPosContextReference',
      'GET /pos/context/options/{field}': 'listPosContextOptions',
      'GET /sales-invoices/{id}/receipt-preview': 'getRetailReceiptPreview',
      'GET /organizations/{organizationId}/dashboard': 'getOrganizationDashboard',
      'GET /organizations/{organizationId}/company-options': 'getOrganizationCompanyOptions',
      'POST /organizations/{organizationId}/companies': 'createOrganizationCompany',
      'GET /company-profile': 'getCompanyProfile',
      'PATCH /company-profile': 'updateCompanyProfile',
      'GET /company-compliance': 'getCompanyCompliance',
      'PATCH /company-compliance': 'updateCompanyCompliance',
      'GET /inventory-valuation-report': 'getInventoryValuationReport',
      'GET /inventory-valuation-report.xlsx': 'exportInventoryValuationReportXlsx',
      'GET /inventory-count-sessions/{sessionId}/lookup': 'lookupInventoryCountItem',
      'GET /inventory-count-sessions/{sessionId}/entries.xlsx': 'exportInventoryCountEntriesXlsx',
      'GET /inventory-aging-report': 'getInventoryAgingReport',
      'GET /inventory-aging-report.xlsx': 'exportInventoryAgingReportXlsx',
      'GET /external-stock-positions.xlsx': 'exportExternalStockPositionsXlsx',
      'POST /external-stock-positions/events': 'recordExternalStockPositionEvent',
      'POST /external-stock-position-events/{eventId}/reverse': 'reverseExternalStockPositionEvent',
      'GET /inventory-count-sessions': 'listInventoryCountSessions',
      'POST /inventory-count-sessions/{sessionId}/approve': 'approveInventoryCountSession',
      'GET /inventory-barcode-settings': 'getInventoryBarcodeSettings',
      'PUT /inventory-barcode-settings': 'updateInventoryBarcodeSettings',
      'POST /inventory-items/catalog-import/preview': 'previewInventoryCatalogImport',
      'POST /inventory-items/catalog-import/commit': 'commitInventoryCatalogImport',
      'GET /inventory-items/{inventoryItemId}/barcodes/{barcodeId}/label-50x25.pdf': 'printInventoryBarcodeCompactLabel',
      'POST /auth/social/onboarding': 'completeSocialOnboarding',
      'DELETE /auth/social/onboarding': 'cancelSocialOnboarding',
      'POST /auth/login/mfa': 'loginSecondFactor',
      'GET /auth/mfa': 'getMfaStatus',
      'POST /auth/mfa/totp/disable': 'disableTotp',
      'PUT /budgets/{budgetId}/lines': 'replaceBudgetLines',
      'GET /budgets/{budgetId}/variance': 'getBudgetVariance',
    });
    expect(guardedOpenApiOperations).toHaveLength(336);
    expect(guardedOpenApiOperations).toEqual(expect.arrayContaining([
      'updateInventoryBarcodeSettings', 'previewInventoryCatalogImport', 'commitInventoryCatalogImport',
    ]));
    expect(guardedOpenApiOperations).toContain('unlinkCurrentSocialAccount');
    expect(guardedOpenApiOperations).toContain('completeSocialOnboarding');
    expect(guardedOpenApiOperations).toContain('createOrganizationCompany');
    expect(guardedOpenApiOperations).toEqual(expect.arrayContaining(['updateCompanyProfile', 'updateCompanyCompliance']));
    expect(guardedOpenApiOperations).toEqual(expect.arrayContaining(['createItemSellingProfile', 'updateItemSellingProfile']));
    expect(guardedOpenApiOperations).toContain("setPlatformSubscriptionPublicListing");
    expect(guardedOpenApiOperations).toEqual(expect.arrayContaining([
      "createExternalInventoryParty", "recordExternalStockPositionEvent",
    ]));
    expect(guardedOpenApiOperations).toEqual(expect.arrayContaining([
      "createInventoryCountSession", "enterInventoryCountQuantities", "addInventoryCountEntry",
      "submitInventoryCountSession", "approveInventoryCountSession",
    ]));
    expect(guardedOpenApiOperations).toEqual(expect.arrayContaining(["createOrganizationMember", "updateOrganizationMember"]));
    expect(guardedOpenApiOperations).toEqual(expect.arrayContaining([
      "createServiceCategory", "updateServiceCategory", "transitionServiceCategory",
      "createServiceOffering", "updateServiceOffering",
      "transitionServiceOffering", "createServiceVariant", "updateServiceVariant", "transitionServiceVariant",
    ]));
    expect(guardedOpenApiOperations).toEqual(expect.arrayContaining([
      'createCrmLead', 'markCrmLeadContacted', 'qualifyCrmLead', 'convertCrmLead',
      'moveCrmOpportunityStage', 'createCrmActivity', 'completeCrmActivity',
    ]));
    expect(guardedOpenApiOperations).toEqual(expect.arrayContaining([
      'login', 'upsertPlatformBillingAccount', 'createPlatformSubscriptionPlan', 'updatePlatformSubscriptionPlanDraft', 'publishPlatformSubscriptionPlanVersion', 'schedulePlatformCompanySubscriptionChange', 'requestCompanySubscriptionChange', 'issuePlatformBillingInvoice', 'recordPlatformBillingPayment', 'voidPlatformBillingInvoice', 'createUser', 'linkUserEmployee', 'createManualJournal', 'createReceipt', 'updatePaymentMethod', 'createWarehouse', 'createUnitOfMeasure', 'createInventoryItem', 'createInventoryMovement', 'initializeInventoryBalanceValuation', 'reverseInventoryMovement', 'createInventoryItemBarcode', 'updateInventoryItemBarcode', 'setPrimaryInventoryItemBarcode', 'deactivateInventoryItemBarcode', 'resolveInventoryBarcode', 'resolveInventoryBarcodeBatch', 'previewDataImport', 'commitDataImport', 'previewBankStatement', 'commitBankStatementImport', 'createBankReconciliationSession', 'generateBankReconciliationSuggestions', 'approveBankReconciliationMatch', 'createManualBankReconciliationMatch', 'releaseBankReconciliationMatch', 'classifyBankStatementLine', 'closeBankReconciliationSession', 'startFinancialCloseRun', 'refreshFinancialCloseRun', 'createApprovalRequest', 'approveApprovalRequest', 'rejectApprovalRequest', 'createEmployeeExpenseClaim', 'updateEmployeeExpenseClaim', 'createProfessionalProject', 'assignProfessionalProjectMember', 'createProfessionalTimeEntry', 'createProfessionalTimesheet', 'createProfessionalServiceContract', 'endProfessionalServiceContract', 'createProfessionalServiceRate', 'endProfessionalServiceRate', 'createProfessionalBillingRun', 'updateProfessionalProjectAccess', 'grantProfessionalProjectAccess', 'revokeProfessionalProjectAccess', 'updateProfessionalProjectTimeBudget', 'createProfessionalProjectStage', 'updateProfessionalProjectStage', 'transitionProfessionalProjectStage', 'createProfessionalProjectTask', 'updateProfessionalProjectTask', 'transitionProfessionalProjectTask', 'createProfessionalProjectTaskDependency', 'removeProfessionalProjectTaskDependency', 'createHrDepartment', 'updateHrDepartment', 'createHrPosition', 'updateHrPosition', 'createEmployee', 'updateEmployee', 'transitionEmployee', 'createEmploymentContract', 'endEmploymentContract', 'returnFinancialCloseRun', 'updateCashFlowMapping',
    ]));
  });

  it('validates narrow service account and output-tax option responses', () => {
    const meta = { page: 1, pageSize: 20, total: 1, totalPages: 1 };
    const accounts = { data: [{ id: '31', code: '4101', nameAr: 'إيراد', nameEn: null }], meta };
    const taxes = { data: [{ id: '41', code: 'TAX-1', nameAr: 'ضريبة', rate: '15.0000' }], meta };
    expect(parseOpenApiResponseBody('listServiceRevenueAccountOptions', 200, accounts)).toEqual(accounts);
    expect(parseOpenApiResponseBody('listServiceOutputTaxOptions', 200, taxes)).toEqual(taxes);
    expect(() => parseOpenApiResponseBody('listServiceOutputTaxOptions', 200, {
      ...taxes, data: [{ ...taxes.data[0], rate: '15' }],
    })).toThrow();
    expect(() => parseOpenApiResponseBody('listServiceRevenueAccountOptions', 200, {
      ...accounts, data: [{ ...accounts.data[0], accountBalance: '999' }],
    })).toThrow();
  });

  it('requires Account expectedVersion and exposes the resulting version', () => {
    expect(openApiRequestBodySchemas.updateAccount.safeParse({ nameAr: 'تعديل' }).success).toBe(false);
    expect(openApiRequestBodySchemas.updateAccount.safeParse({ expectedVersion: 3 }).success).toBe(false);
    expect(openApiRequestBodySchemas.updateAccount.parse({ expectedVersion: 3, nameAr: '  تعديل  ' })).toEqual({ expectedVersion: 3, nameAr: 'تعديل' });
    for (const operation of ['deactivateAccount', 'deleteAccount'] as const) {
      expect(openApiRequestBodySchemas[operation].safeParse({ reason: 'سبب موثق' }).success).toBe(false);
      expect(openApiRequestBodySchemas[operation].parse({ expectedVersion: 4, reason: '  سبب موثق  ' })).toEqual({ expectedVersion: 4, reason: 'سبب موثق' });
    }
    const account = { id: '1', accountTypeId: '2', parentAccountId: null, code: '1000', nameAr: 'الأصول', nameEn: null, level: 1, allowsPosting: false, isControlAccount: false, isActive: true, version: 5, sourceTemplateCode: null, sourceTemplateKey: null };
    expect(parseOpenApiResponseBody('getAccount', 200, account)).toMatchObject({ id: '1', version: 5 });
    expect(() => parseOpenApiResponseBody('getAccount', 200, { ...account, version: undefined })).toThrow();
  });

  it('keeps warehouse codes server-owned and versioned changes contract-backed', () => {
    expect(openApiRequestBodySchemas.createWarehouse.parse({
      nameAr: '  المستودع الرئيسي  ', nameEn: 'Main', address: 'Riyadh',
    })).toEqual({ nameAr: 'المستودع الرئيسي', nameEn: 'Main', address: 'Riyadh' });
    expect(openApiRequestBodySchemas.createWarehouse.safeParse({ code: 'MANUAL', nameAr: 'مستودع' }).success).toBe(false);
    expect(openApiRequestBodySchemas.updateWarehouse.safeParse({ nameAr: 'مستودع' }).success).toBe(false);
    expect(openApiRequestBodySchemas.deactivateWarehouse.safeParse({ version: 0, reason: 'لا' }).success).toBe(false);
  });

  it('keeps organization roles separate and accepts signed per-company net metrics', () => {
    expect(openApiRequestBodySchemas.createOrganizationMember.parse({
      email: '  OWNER@EXAMPLE.TEST ', role: 'VIEWER',
    })).toEqual({ email: 'OWNER@EXAMPLE.TEST', role: 'VIEWER' });
    expect(openApiRequestBodySchemas.createOrganizationMember.safeParse({
      email: 'owner@example.test', role: 'PLATFORM_OPERATOR',
    }).success).toBe(false);
    expect(parseOpenApiResponseBody('getOrganizationDashboard', 200, {
      generatedAt: '2026-09-04T12:00:00.000Z',
      period: { days: 30, from: '2026-08-06', to: '2026-09-04' },
      organization: {
        id: '1', code: 'GROUP', name: 'Group', role: 'OWNER', memberCount: 1,
        canManageMembers: true, canManageOwners: true,
      },
      companies: [{
        id: '2', code: 'COMPANY', name: 'Company', timezone: 'Asia/Riyadh', isActive: true,
        canSwitch: true, baseCurrencyCode: 'SAR',
        metricAccess: { activeUsers: true, postedDocuments: true, postedSales: true, postedPurchases: true },
        activeUsers: 1, postedDocuments: 2,
        postedSalesBase: '-5.0000', postedPurchasesBase: '10.0000',
      }],
      boundaries: {
        companyAccessRequired: true, companyPermissionsRequired: true, consolidatedStatements: false,
        intercompanyEliminations: false, crossCurrencyAggregation: false,
      },
    })).toMatchObject({ organization: { role: 'OWNER' }, companies: [{ postedSalesBase: '-5.0000' }] });
    expect(parseOpenApiResponseBody('getOrganizationDashboard', 200, {
      generatedAt: '2026-09-04T12:00:00.000Z',
      period: { days: 30, from: '2026-08-06', to: '2026-09-04' },
      organization: { id: '1', code: 'GROUP', name: 'Group', role: 'VIEWER', memberCount: 1, canManageMembers: false, canManageOwners: false },
      companies: [{
        id: '11', code: 'COMPANY', name: 'Company', timezone: 'Asia/Riyadh', isActive: true,
        canSwitch: true, baseCurrencyCode: 'SAR',
        metricAccess: { activeUsers: false, postedDocuments: false, postedSales: false, postedPurchases: false },
        activeUsers: null, postedDocuments: null, postedSalesBase: null, postedPurchasesBase: null,
      }],
      boundaries: {
        companyAccessRequired: true, companyPermissionsRequired: true, consolidatedStatements: false,
        intercompanyEliminations: false, crossCurrencyAggregation: false,
      },
    })).toMatchObject({ companies: [{ activeUsers: null, postedSalesBase: null }] });
  });

  it('enforces semantic unit codes and server-owned inventory item codes', () => {
    expect(openApiRequestBodySchemas.createUnitOfMeasure.parse({
      code: ' ea ', nameAr: '  حبة  ', decimalPlaces: 0,
    })).toEqual({ code: 'ea', nameAr: 'حبة', decimalPlaces: 0 });
    expect(openApiRequestBodySchemas.createUnitOfMeasure.safeParse({ code: '1EA', nameAr: 'حبة', decimalPlaces: 0 }).success).toBe(false);
    expect(openApiRequestBodySchemas.updateUnitOfMeasure.safeParse({ version: 0, code: 'KG' }).success).toBe(false);
    expect(openApiRequestBodySchemas.createInventoryItem.parse({
      unitOfMeasureId: '12', nameAr: '  قلم  ', description: null,
    })).toEqual({ unitOfMeasureId: 12n, nameAr: 'قلم', description: null });
    expect(openApiRequestBodySchemas.createInventoryItem.safeParse({
      code: 'MANUAL', unitOfMeasureId: '12', nameAr: 'قلم',
    }).success).toBe(false);
  });

  it('validates invoice catalog links and six-decimal item quantities', () => {
    const line = {
      inventoryItemId: '41',
      description: 'قلم',
      quantity: '2.125000',
      unitPrice: '10.0000',
      discountAmount: '0.0000',
      revenueAccountId: '8',
    };
    expect(openApiRequestBodySchemas.createSalesInvoice.parse({
      documentType: 'SALES_INVOICE',
      fiscalPeriodId: '1',
      documentDate: '2045-01-01',
      dueDate: '2045-01-01',
      description: 'فاتورة أصناف',
      customerId: '2',
      warehouseId: '9',
      currencyId: '3',
      exchangeRate: '1.00000000',
      lines: [line],
    })).toMatchObject({ warehouseId: 9n, lines: [{ inventoryItemId: 41n, quantity: '2.125000' }] });
    expect(openApiRequestBodySchemas.createSalesInvoice.safeParse({
      documentType: 'SALES_INVOICE', fiscalPeriodId: '1', documentDate: '2045-01-01',
      dueDate: '2045-01-01', description: 'فاتورة', customerId: '2', currencyId: '3',
      exchangeRate: '1.00000000', lines: [{ ...line, quantity: '2.1234567' }],
    }).success).toBe(false);
  });

  it('normalizes inventory movement identifiers and bounds quantity precision', () => {
    expect(openApiRequestBodySchemas.createInventoryMovement.parse({
      movementType: 'TRANSFER',
      movementDate: '2026-08-24',
      description: '  تحويل بين مستودعين  ',
      externalReference: null,
      lines: [{ inventoryItemId: '41', fromWarehouseId: '9', toWarehouseId: '10', quantity: '2.125000' }],
    })).toEqual({
      movementType: 'TRANSFER',
      movementDate: '2026-08-24',
      description: 'تحويل بين مستودعين',
      externalReference: null,
      lines: [{ inventoryItemId: 41n, fromWarehouseId: 9n, toWarehouseId: 10n, quantity: '2.125000' }],
    });
    expect(openApiRequestBodySchemas.createInventoryMovement.safeParse({
      movementType: 'RECEIPT', movementDate: '2026-08-24', description: 'استلام',
      lines: [{ inventoryItemId: '41', toWarehouseId: '9', quantity: '2.1234567' }],
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.createInventoryMovement.safeParse({
      movementType: 'DELETE_STOCK', movementDate: '2026-08-24', description: 'نوع مرفوض',
      lines: [{ inventoryItemId: '41', toWarehouseId: '9', quantity: '1' }],
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.reverseInventoryMovement.parse({
      version: 0,
      reversalDate: '2026-08-25',
      reason: '  تصحيح حركة خاطئة  ',
    })).toEqual({ version: 0, reversalDate: '2026-08-25', reason: 'تصحيح حركة خاطئة' });
  });

  it('validates platform pricing, invoice, payment, and void commands from the canonical contract', () => {
    expect(openApiRequestBodySchemas.upsertPlatformBillingAccount.parse({
      status: 'ACTIVE', planName: '  Business  ', billingCycle: 'MONTHLY', currencyCode: 'SAR',
      recurringFee: '100', includedUsers: 5, pricePerAdditionalUser: '10.5',
      includedEmployees: 5, pricePerAdditionalEmployee: '4', includedPostedDocuments: 100,
      pricePerAdditionalPostedDocument: '0.5', taxRate: '15', paymentTermsDays: 30, version: 0,
    })).toMatchObject({ planName: 'Business', recurringFee: '100', version: 0 });
    expect(openApiRequestBodySchemas.upsertPlatformBillingAccount.safeParse({
      status: 'ACTIVE', planName: 'Business', billingCycle: 'MONTHLY', currencyCode: 'sar',
      recurringFee: '-1', includedUsers: 0, pricePerAdditionalUser: '0', includedEmployees: 0,
      pricePerAdditionalEmployee: '0', includedPostedDocuments: 0,
      pricePerAdditionalPostedDocument: '0', taxRate: '0', paymentTermsDays: 30,
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.issuePlatformBillingInvoice.parse({
      periodStart: '2026-08-01', periodEnd: '2026-08-31', issueDate: '2026-09-01',
      adjustments: [{ description: '  Discount  ', amount: '-5.2500' }],
    }).adjustments).toEqual([{ description: 'Discount', amount: '-5.2500' }]);
    expect(openApiRequestBodySchemas.recordPlatformBillingPayment.safeParse({
      invoiceVersion: 0, paymentDate: '2026-09-02', amount: '20', method: 'CRYPTO',
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.voidPlatformBillingInvoice.parse({ version: 1, reason: '  Duplicate invoice  ' }))
      .toEqual({ version: 1, reason: 'Duplicate invoice' });
  });

  it('distinguishes unpriced subscription drafts and normalizes lifecycle identifiers', () => {
    const draft = {
      code: 'BASIC_CONFIGURED', displayName: '  Basic  ', description: null,
      billingCycle: 'MONTHLY', currencyCode: 'SAR', recurringFee: null,
      includedUsers: null, pricePerAdditionalUser: null,
      includedEmployees: null, pricePerAdditionalEmployee: null,
      includedPostedDocuments: null, pricePerAdditionalPostedDocument: null,
      taxRate: '0', paymentTermsDays: 0, trialDays: 0,
      effectiveFrom: '2026-09-01T00:00:00.000Z', selfServicePolicy: 'DISABLED', modules: [],
    };
    expect(openApiRequestBodySchemas.createPlatformSubscriptionPlan.parse(draft)).toMatchObject({
      code: 'BASIC_CONFIGURED', displayName: 'Basic', recurringFee: null,
    });
    expect(openApiRequestBodySchemas.createPlatformSubscriptionPlan.safeParse({ ...draft, recurringFee: -1 }).success).toBe(false);
    expect(openApiRequestBodySchemas.createPlatformSubscriptionPlan.safeParse({ ...draft, paymentProviderSecret: 'forbidden' }).success).toBe(false);
    expect(openApiRequestBodySchemas.schedulePlatformCompanySubscriptionChange.parse({
      targetPlanVersionId: '12', optionalModuleIds: ['3', '5'],
      effectiveAt: '2026-09-01T00:00:00.000Z', subscriptionVersion: 4,
    })).toMatchObject({ targetPlanVersionId: 12n, optionalModuleIds: [3n, 5n], subscriptionVersion: 4 });
    expect(parseOpenApiResponseBody('listPlatformSubscriptionPlans', 200, {
      plans: [{ id: '11', code: 'BASIC_CONFIGURED', active: true, version: 2, latestVersion: null, updatedAt: '2026-09-01T00:00:00.000Z' }],
      meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
    })).toMatchObject({ plans: [{ code: 'BASIC_CONFIGURED', latestVersion: null }] });
  });

  it('requires an exact expected company for owner subscription changes and rejects legacy or ambiguous bodies', () => {
    const financial = { targetPlanVersionId: '12', optionalModuleIds: ['3', '5'], subscriptionVersion: 4 };
    const body = { ...financial, expectedCompanyId: '9007199254740993' };
    expect(openApiRequestBodySchemas.requestCompanySubscriptionChange.parse(body)).toEqual({
      expectedCompanyId: 9007199254740993n, targetPlanVersionId: 12n, optionalModuleIds: [3n, 5n], subscriptionVersion: 4,
    });
    expect(openApiRequestBodySchemas.requestCompanySubscriptionChange.safeParse(financial).success).toBe(false);
    for (const expectedCompanyId of [null, 9, '0', '-9', '9.5', 'company-b']) {
      expect(openApiRequestBodySchemas.requestCompanySubscriptionChange.safeParse({ ...financial, expectedCompanyId }).success).toBe(false);
    }
    expect(openApiRequestBodySchemas.requestCompanySubscriptionChange.safeParse({ ...body, companyId: '9' }).success).toBe(false);
  });

  it('validates professional project and personal time commands', () => {
    expect(openApiRequestBodySchemas.createProfessionalProject.parse({
      customerId: '12',
      nameAr: '  قضية استشارية  ',
      kind: 'LEGAL_MATTER',
      billingModel: 'TIME_AND_MATERIALS',
      startDate: '2057-08-27',
    })).toMatchObject({ customerId: 12n, nameAr: 'قضية استشارية' });
    expect(openApiRequestBodySchemas.createProfessionalProject.safeParse({
      code: 'MANUAL', customerId: '12', nameAr: 'قضية', kind: 'LEGAL_MATTER', billingModel: 'FIXED_FEE', startDate: '2057-08-27',
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.createProfessionalTimeEntry.safeParse({
      projectId: '5aa8b232-356c-4d55-8b89-f27d44d1678d', workDate: '2057-08-27', minutes: 1441, isBillable: true, description: 'عمل',
    }).success).toBe(false);
  });

  it('validates ethical-wall commands and the strict access response', () => {
    const projectId = '5aa8b232-356c-4d55-8b89-f27d44d1678d';
    const grantId = '74d5c65e-3381-4aba-a3ae-0b61409375f6';

    expect(openApiRequestBodySchemas.updateProfessionalProjectAccess.parse({
      accessVersion: 2,
      accessMode: 'RESTRICTED',
      reason: '  قضية سرية  ',
    })).toEqual({ accessVersion: 2, accessMode: 'RESTRICTED', reason: 'قضية سرية' });
    expect(openApiRequestBodySchemas.grantProfessionalProjectAccess.parse({
      accessVersion: 3,
      userId: '7',
      reason: '  عضو فريق القضية  ',
    })).toEqual({ accessVersion: 3, userId: 7n, reason: 'عضو فريق القضية' });
    expect(openApiRequestBodySchemas.revokeProfessionalProjectAccess.parse({
      accessVersion: 4,
      grantVersion: 1,
      reason: '  انتهت الحاجة  ',
    })).toEqual({ accessVersion: 4, grantVersion: 1, reason: 'انتهت الحاجة' });
    expect(openApiRequestBodySchemas.updateProfessionalProjectAccess.safeParse({
      accessVersion: 2,
      accessMode: 'BYPASS',
      reason: 'غير مسموح',
    }).success).toBe(false);

    expect(parseOpenApiResponseBody('getProfessionalProjectAccess', 200, {
      projectId,
      accessMode: 'RESTRICTED',
      accessVersion: 5,
      grants: [{
        id: grantId,
        user: { id: '7', displayName: 'مستشار القضية', nameEn: null },
        isActive: true,
        version: 1,
        grantReason: 'عضو فريق القضية',
        grantedAt: '2057-08-27T10:00:00.000Z',
        revocationReason: null,
        revokedAt: null,
      }],
    })).toMatchObject({ accessMode: 'RESTRICTED', grants: [{ user: { id: '7' } }] });
    expect(() => parseOpenApiResponseBody('getProfessionalProjectAccess', 200, {
      projectId,
      accessMode: 'RESTRICTED',
      accessVersion: 5,
      grants: [],
      bypass: true,
    })).toThrow();
  });

  it('validates professional contracts, rates, and billing commands', () => {
    expect(openApiRequestBodySchemas.createProfessionalServiceContract.parse({
      projectId: '5aa8b232-356c-4d55-8b89-f27d44d1678d',
      currencyId: '12',
      contractReference: '  RET-2026-01  ',
      effectiveFrom: '2057-08-27',
      paymentTermsDays: 30,
    })).toMatchObject({ currencyId: 12n, contractReference: 'RET-2026-01' });
    expect(openApiRequestBodySchemas.createProfessionalServiceRate.parse({
      contractId: '5aa8b232-356c-4d55-8b89-f27d44d1678d',
      userId: '7',
      hourlyRate: '450.0000',
      effectiveFrom: '2057-08-27',
    })).toMatchObject({ userId: 7n, hourlyRate: '450.0000' });
    expect(openApiRequestBodySchemas.createProfessionalBillingRun.parse({
      projectId: '5aa8b232-356c-4d55-8b89-f27d44d1678d',
      contractId: '74d5c65e-3381-4aba-a3ae-0b61409375f6',
      contractVersion: 0,
      sourceDateFrom: '2057-08-27',
      sourceDateTo: '2057-08-31',
      fiscalPeriodId: '3',
      documentDate: '2057-08-31',
      exchangeRate: '1.00000000',
      revenueAccountId: '9',
      costCenterId: null,
    })).toMatchObject({ fiscalPeriodId: 3n, revenueAccountId: 9n, costCenterId: null });
    expect(openApiRequestBodySchemas.createProfessionalBillingRun.safeParse({
      projectId: '5aa8b232-356c-4d55-8b89-f27d44d1678d',
      contractId: '74d5c65e-3381-4aba-a3ae-0b61409375f6',
      contractVersion: 0,
      sourceDateFrom: '2057-08-27',
      sourceDateTo: '2057-08-31',
      fiscalPeriodId: '3',
      documentDate: '2057-08-31',
      exchangeRate: '1',
      revenueAccountId: '9',
    }).success).toBe(false);
  });

  it('validates professional planning commands and the derived plan response', () => {
    const stageId = '5aa8b232-356c-4d55-8b89-f27d44d1678d';
    const predecessorTaskId = '74d5c65e-3381-4aba-a3ae-0b61409375f6';
    const successorTaskId = 'a4bb7408-9423-4fa3-81d5-3d34ea7f6a12';
    expect(openApiRequestBodySchemas.updateProfessionalProjectTimeBudget.parse({
      planningVersion: 2, timeBudgetMinutes: null,
    })).toEqual({ planningVersion: 2, timeBudgetMinutes: null });
    expect(openApiRequestBodySchemas.updateProfessionalProjectTimeBudget.safeParse({
      planningVersion: 2, timeBudgetMinutes: 0,
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.updateProfessionalProjectTimeBudget.parse({
      planningVersion: 2, timeBudgetMinutes: 4294967295,
    })).toEqual({ planningVersion: 2, timeBudgetMinutes: 4294967295 });
    expect(openApiRequestBodySchemas.updateProfessionalProjectTimeBudget.safeParse({
      planningVersion: 2, timeBudgetMinutes: 4294967296,
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.createProfessionalProjectStage.parse({
      planningVersion: 2, nameAr: '  البحث والتحليل  ', plannedStartDate: null, targetEndDate: '2057-09-30',
    })).toEqual({ planningVersion: 2, nameAr: 'البحث والتحليل', plannedStartDate: null, targetEndDate: '2057-09-30' });
    expect(openApiRequestBodySchemas.createProfessionalProjectTask.parse({
      planningVersion: 3, titleAr: '  إعداد المذكرة  ', assigneeUserId: '7', estimatedMinutes: 240,
      plannedStartDate: null, dueDate: null,
    })).toMatchObject({ planningVersion: 3, titleAr: 'إعداد المذكرة', assigneeUserId: 7n, estimatedMinutes: 240 });
    expect(openApiRequestBodySchemas.createProfessionalProjectTaskDependency.parse({
      planningVersion: 4, predecessorTaskId, successorTaskId,
    })).toEqual({ planningVersion: 4, predecessorTaskId, successorTaskId });
    expect(openApiRequestBodySchemas.transitionProfessionalProjectTask.safeParse({
      planningVersion: 4, version: 0, status: 'BLOCKED', reason: 'سبب غير صالح',
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.updateProfessionalProjectStage.safeParse({
      planningVersion: 4, version: 0,
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.createProfessionalProjectTask.safeParse({
      planningVersion: 4, titleAr: 'مهمة', assigneeUserId: '7', estimatedMinutes: 0,
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.createProfessionalProjectTask.safeParse({
      planningVersion: 4, titleAr: 'مهمة', assigneeUserId: '7', estimatedMinutes: 4294967296,
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.updateProfessionalProjectTask.safeParse({
      planningVersion: 4, version: 0, estimatedMinutes: 4294967296,
    }).success).toBe(false);

    expect(parseOpenApiResponseBody('getProfessionalProjectPlan', 200, {
      projectId: stageId,
      planningVersion: 5,
      summary: {
        timeBudgetMinutes: 1200,
        estimatedMinutes: 480,
        actualMinutes: 90,
        approvedMinutes: 60,
        allocatedActualMinutes: 90,
        unallocatedActualMinutes: 0,
        remainingBudgetMinutes: 1110,
        overBudgetMinutes: 0,
        taskCounts: { TODO: 1, IN_PROGRESS: 1, COMPLETED: 0, CANCELLED: 0 },
      },
      stages: [{
        id: stageId,
        sequence: 1,
        nameAr: 'البحث والتحليل',
        nameEn: null,
        description: null,
        status: 'IN_PROGRESS',
        plannedStartDate: null,
        targetEndDate: '2057-09-30',
        version: 1,
        summary: {
          estimatedMinutes: 480,
          actualMinutes: 90,
          approvedMinutes: 60,
          taskCounts: { TODO: 1, IN_PROGRESS: 1, COMPLETED: 0, CANCELLED: 0 },
        },
        tasks: [{
          id: predecessorTaskId,
          stageId,
          sequence: 1,
          titleAr: 'إعداد المذكرة',
          titleEn: null,
          description: null,
          status: 'IN_PROGRESS',
          assigneeUserId: '7',
          estimatedMinutes: 240,
          plannedStartDate: null,
          dueDate: null,
          completedAt: null,
          version: 1,
          actualMinutes: 90,
          approvedMinutes: 60,
        }],
      }],
      dependencies: [{ id: successorTaskId, predecessorTaskId, successorTaskId, isActive: true, version: 0 }],
    })).toMatchObject({ planningVersion: 5, stages: [{ tasks: [{ assigneeUserId: '7' }] }] });
  });

  it('validates HR foundation commands and keeps master-data codes server-owned', () => {
    expect(openApiRequestBodySchemas.createHrDepartment.parse({
      nameAr: '  الشؤون القانونية  ', nameEn: '  Legal affairs  ', description: null,
    })).toEqual({ nameAr: 'الشؤون القانونية', nameEn: 'Legal affairs', description: null });
    expect(openApiRequestBodySchemas.createHrDepartment.safeParse({
      code: 'DEP-MANUAL', nameAr: 'الشؤون القانونية',
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.updateHrDepartment.safeParse({
      version: 0, isActive: false,
    }).success).toBe(true);
    expect(openApiRequestBodySchemas.createEmployee.parse({
      nameAr: '  مستشار قانوني  ', employmentType: 'FULL_TIME', hireDate: '2057-08-27',
    })).toMatchObject({ nameAr: 'مستشار قانوني', employmentType: 'FULL_TIME' });
    expect(openApiRequestBodySchemas.createEmployee.safeParse({
      nameAr: 'مستشار قانوني', employmentType: 'FULL_TIME', hireDate: '2057-08-27', userId: '12',
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.createUser.parse({
      employeeId: 'f219c95d-f972-4943-badc-9a84aa78c0a3',
      email: 'counsel@example.com',
      temporaryPassword: 'temporary-secret',
    })).toMatchObject({ email: 'counsel@example.com' });
    expect(openApiRequestBodySchemas.createUser.safeParse({
      employeeId: 'f219c95d-f972-4943-badc-9a84aa78c0a3',
      email: 'counsel@example.com',
      temporaryPassword: 'temporary-secret',
      nameAr: 'اسم مكرر',
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.linkUserEmployee.safeParse({
      employeeId: 'f219c95d-f972-4943-badc-9a84aa78c0a3',
    }).success).toBe(true);
    expect(openApiRequestBodySchemas.createEmployee.safeParse({
      employeeNumber: 'EMP-MANUAL', nameAr: 'مستشار', employmentType: 'FULL_TIME', hireDate: '2057-08-27',
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.transitionEmployee.safeParse({
      version: 1, status: 'TERMINATED', effectiveDate: '2057-09-01', reason: 'إنهاء موثق',
    }).success).toBe(true);
    expect(openApiRequestBodySchemas.createEmploymentContract.safeParse({
      contractType: 'CONSULTANT', titleAr: 'عقد استشاري', startDate: '2057-08-27', salary: '1000.00',
    }).success).toBe(false);
  });

  it('enforces the password-reset boundary from OpenAPI', () => {
    expect(startPasswordResetRequestSchema.parse({ email: ' owner@example.com ', locale: 'ar' }))
      .toEqual({ email: 'owner@example.com', locale: 'ar' });
    expect(startPasswordResetRequestSchema.safeParse({ email: 'owner@example.com', locale: 'ur' }).success).toBe(true);
    expect(startPasswordResetRequestSchema.safeParse({ email: 'owner@example.com', locale: 'hi' }).success).toBe(true);
    expect(startPasswordResetRequestSchema.safeParse({ email: 'owner@example.com', locale: 'fr' }).success).toBe(true);
    expect(startPasswordResetRequestSchema.safeParse({ email: 'owner@example.com', locale: 'not_a_locale' }).success).toBe(false);
    expect(startPasswordResetRequestSchema.safeParse({ email: 'owner@example.com', locale: 'ar', extra: true }).success).toBe(false);

    const token = 'a'.repeat(43);
    expect(completePasswordResetRequestSchema.safeParse({ token, password: 'a secure new password' }).success).toBe(true);
    expect(completePasswordResetRequestSchema.safeParse({ token: 'bad token', password: 'a secure new password' }).success).toBe(false);
    expect(completePasswordResetRequestSchema.safeParse({ token, password: 'too short' }).success).toBe(false);
  });

  it('enforces the public registration boundary from OpenAPI', () => {
    const registration = {
      email: ' owner@example.com ', password: 'a secure password', displayName: '  Owner  ',
      organizationName: '  Group  ', companyName: '  Company  ', phone: ' +9671000000 ',
      countryCode: 'ye', primaryBusinessActivityCode: ' PROFESSIONAL_SERVICES ', timezone: ' Asia/Aden ',
      baseCurrencyCode: 'YER', locale: 'ar', chartTemplateCode: 'PROFESSIONAL_SERVICES',
    } as const;
    expect(startSelfRegistrationRequestSchema.parse(registration)).toMatchObject({ email: 'owner@example.com', displayName: 'Owner', timezone: 'Asia/Aden' });
    expect(startSelfRegistrationRequestSchema.safeParse({ ...registration, locale: 'ur' }).success).toBe(true);
    expect(startSelfRegistrationRequestSchema.safeParse({ ...registration, locale: 'hi' }).success).toBe(true);
    expect(startSelfRegistrationRequestSchema.safeParse({ ...registration, password: 'short' }).success).toBe(false);
    expect(startSelfRegistrationRequestSchema.safeParse({ ...registration, baseCurrencyCode: 'yer' }).success).toBe(false);
    expect(startSelfRegistrationRequestSchema.safeParse({ ...registration, extra: true }).success).toBe(false);
    expect(resendSelfRegistrationVerificationRequestSchema.parse({ email: ' owner@example.com ' })).toEqual({ email: 'owner@example.com' });
    expect(verifySelfRegistrationRequestSchema.safeParse({ token: 'x'.repeat(43) }).success).toBe(true);
    expect(verifySelfRegistrationRequestSchema.safeParse({ token: 'bad token' }).success).toBe(false);
  });

  it('enforces the expanded group-company onboarding boundary from OpenAPI', () => {
    const input = {
      companyName: '  Branch company  ', phone: ' +966500000000 ', countryCode: 'sa',
      primaryBusinessActivityCode: ' RETAIL_TRADE ', chartTemplateCode: ' RETAIL_INVENTORY ',
      timezone: ' Asia/Riyadh ', baseCurrencyCode: 'SAR',
    } as const;
    expect(openApiRequestBodySchemas.createOrganizationCompany.parse(input)).toEqual({
      companyName: 'Branch company', phone: '+966500000000', countryCode: 'sa',
      primaryBusinessActivityCode: 'RETAIL_TRADE', chartTemplateCode: 'RETAIL_INVENTORY',
      timezone: 'Asia/Riyadh', baseCurrencyCode: 'SAR',
    });
    expect(openApiRequestBodySchemas.createOrganizationCompany.safeParse({
      companyName: 'Branch company', timezone: 'Asia/Riyadh', baseCurrencyCode: 'SAR',
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.createOrganizationCompany.safeParse({ ...input, sourceCompanyId: '1' }).success).toBe(false);
  });

  it('strictly guards company profile and compliance updates without accepting binary branding data', () => {
    expect(openApiRequestBodySchemas.updateCompanyProfile.parse({
      version: 2, tradeName: '  Northstar  ', countryCode: 'ye', primaryBusinessActivityCode: ' PROFESSIONAL_SERVICES ',
      phone: ' +9671000000 ', website: 'https://northstar.example',
    })).toMatchObject({
      version: 2, tradeName: 'Northstar', countryCode: 'ye',
      primaryBusinessActivityCode: 'PROFESSIONAL_SERVICES', phone: '+9671000000',
    });
    expect(openApiRequestBodySchemas.updateCompanyProfile.safeParse({ version: 2, logoBase64: 'secret-binary' }).success).toBe(false);
    expect(openApiRequestBodySchemas.updateCompanyCompliance.parse({
      version: 1,
      legalName: '  Northstar LLC  ',
      commercialRegistration: {
        documentType: 'COMMERCIAL_REGISTRATION', number: ' 1234567890 ', issuedAt: '2026-01-01', expiresAt: '2027-01-01',
      },
      nationalAddress: { countryCode: 'ye', city: '  Sana’a  ' },
    })).toMatchObject({
      version: 1, legalName: 'Northstar LLC',
      commercialRegistration: { number: '1234567890' },
      nationalAddress: { countryCode: 'ye', city: 'Sana’a' },
    });
    expect(openApiRequestBodySchemas.updateCompanyCompliance.safeParse({ version: 0 }).success).toBe(false);
    expect(openApiRequestBodySchemas.updateCompanyCompliance.safeParse({
      version: 0, commercialRegistration: { documentType: 'COMMERCIAL_REGISTRATION', scannedDocument: 'binary' },
    }).success).toBe(false);
  });

  it('validates login with the compatibility limits declared in OpenAPI', () => {
    const input: LoginRequest = { email: 'user@example.com', password: 'x'.repeat(1024) };
    expect(loginRequestSchema.parse(input)).toEqual(input);
    expect(loginRequestSchema.safeParse({ ...input, password: '' }).success).toBe(false);
    expect(loginRequestSchema.safeParse({ ...input, password: 'x'.repeat(1025) }).success).toBe(false);
    expect(loginRequestSchema.safeParse({ ...input, extra: true }).success).toBe(false);
  });

  it('validates the selected company identifier without coercion', () => {
    expect(selectCompanyContextRequestSchema.parse({ companyId: '1001' })).toEqual({ companyId: 1001n });
    expect(selectCompanyContextRequestSchema.safeParse({ companyId: '0' }).success).toBe(false);
    expect(selectCompanyContextRequestSchema.safeParse({ companyId: 1001 }).success).toBe(false);
    expect(selectCompanyContextRequestSchema.safeParse({ companyId: '1001', extra: true }).success).toBe(false);
  });

  it('trims company updates and requires at least one declared field', () => {
    const input = { name: '  شركة الاختبار  ', timezone: '  Asia/Riyadh  ' };
    expect(updateCurrentCompanyRequestSchema.parse(input)).toEqual({ name: 'شركة الاختبار', timezone: 'Asia/Riyadh' });
    expect(updateCurrentCompanyRequestSchema.safeParse({}).success).toBe(false);
    expect(updateCurrentCompanyRequestSchema.safeParse({ name: '   ' }).success).toBe(false);
    expect(updateCurrentCompanyRequestSchema.safeParse({ name: 'شركة', extra: true }).success).toBe(false);
  });

  it('requires the single supported company setting', () => {
    const input = { settings: [{ key: 'accounting.manual_journal_maker_checker_enabled' as const, value: true }] };
    expect(replaceCompanySettingsRequestSchema.parse(input)).toEqual(input);
    expect(replaceCompanySettingsRequestSchema.safeParse({ settings: [] }).success).toBe(false);
    expect(replaceCompanySettingsRequestSchema.safeParse({ settings: [input.settings[0], input.settings[0]] }).success).toBe(false);
    expect(replaceCompanySettingsRequestSchema.safeParse({ settings: [{ key: 'unknown', value: true }] }).success).toBe(false);
  });

  it('keeps duplicate currency identifiers compatible and validates their transport type', () => {
    const input = { currencyIds: ['2', '2'] };
    expect(replaceCompanyCurrenciesRequestSchema.parse(input)).toEqual({ currencyIds: [2n, 2n] });
    expect(replaceCompanyCurrenciesRequestSchema.safeParse({ currencyIds: ['0'] }).success).toBe(false);
    expect(replaceCompanyCurrenciesRequestSchema.safeParse({ currencyIds: [2] }).success).toBe(false);
    expect(replaceCompanyCurrenciesRequestSchema.safeParse({ currencyIds: Array.from({ length: 51 }, () => '2') }).success).toBe(false);
  });

  it('normalizes and validates a company-owned currency request', () => {
    const input = { code: ' ABC ', nameAr: '  عملة اختبار  ', decimals: 3 };
    expect(createCompanyCurrencyRequestSchema.parse(input)).toEqual({ code: 'ABC', nameAr: 'عملة اختبار', decimals: 3 });
    expect(createCompanyCurrencyRequestSchema.safeParse({ ...input, code: 'abc' }).success).toBe(false);
    expect(createCompanyCurrencyRequestSchema.safeParse({ ...input, code: 'ABCD' }).success).toBe(false);
    expect(createCompanyCurrencyRequestSchema.safeParse({ ...input, decimals: 9 }).success).toBe(false);
    expect(createCompanyCurrencyRequestSchema.safeParse({ ...input, extra: true }).success).toBe(false);
  });

  it('validates positive exchange rates and trims their optional source', () => {
    const input = { currencyId: '2', rateDate: '2026-08-21', rate: '0.10000000', source: '  البنك  ' };
    expect(upsertCompanyExchangeRateRequestSchema.parse(input)).toEqual({ ...input, currencyId: 2n, source: 'البنك' });
    expect(upsertCompanyExchangeRateRequestSchema.safeParse({ ...input, rate: '0.00000000' }).success).toBe(false);
    expect(upsertCompanyExchangeRateRequestSchema.safeParse({ ...input, rate: '1.0000000' }).success).toBe(false);
    expect(upsertCompanyExchangeRateRequestSchema.safeParse({ ...input, source: '   ' }).success).toBe(false);
  });

  it('enforces nested BIGINT conversion and receipt counterparty XOR', () => {
    const input = {
      fiscalPeriodId: '1', documentDate: '2026-08-22', description: 'قبض', customerId: '2',
      cashBankAccountId: '3', paymentMethodId: '4', currencyId: '5', exchangeRate: '1.00000000',
      amount: '10.0000', counterpartyName: 'عميل', allocations: [{ receivableItemId: '6', allocatedAmount: '10.0000' }],
    };
    expect(createReceiptRequestSchema.parse(input)).toMatchObject({
      fiscalPeriodId: 1n, customerId: 2n, cashBankAccountId: 3n,
      allocations: [{ receivableItemId: 6n, allocatedAmount: '10.0000' }],
    });
    expect(createReceiptRequestSchema.safeParse({ ...input, counterAccountId: null }).success).toBe(true);
    expect(createReceiptRequestSchema.safeParse({ ...input, counterAccountId: '7' }).success).toBe(false);
    expect(createReceiptRequestSchema.safeParse({ ...input, customerId: undefined }).success).toBe(false);
  });

  it('preserves legacy normalization and optional defaults in generated operational guards', () => {
    expect(openApiRequestBodySchemas.createRole.parse({
      nameAr: '  مدير مخصص  ', nameEn: '  Custom manager  ',
    })).toEqual({ nameAr: 'مدير مخصص', nameEn: 'Custom manager', permissionIds: [] });

    expect(openApiRequestBodySchemas.updateSalesInvoice.parse({
      version: 2,
      description: '  تعديل الفاتورة  ',
      customerAddress: '  الرياض  ',
      notes: '  ملاحظة  ',
    })).toEqual({
      version: 2,
      description: 'تعديل الفاتورة',
      customerAddress: 'الرياض',
      notes: 'ملاحظة',
    });

    expect(openApiRequestBodySchemas.createCustomer.safeParse({
      receivableAccountId: '1', nameAr: 'عميل', nameEn: 'x'.repeat(201),
    }).success).toBe(false);
    expect(openApiRequestBodySchemas.createReceipt.safeParse({
      fiscalPeriodId: '1', documentDate: '2026-08-22', description: 'قبض', customerId: '2',
      cashBankAccountId: '3', paymentMethodId: '4', currencyId: '5', exchangeRate: '1.00000000',
      amount: '10.0000', counterpartyName: 'عميل', counterpartyTaxNumber: 'x'.repeat(65),
    }).success).toBe(false);
  });

  it('validates generated JSON response bodies', () => {
    expect(parseOpenApiResponseBody('getCurrentAuthorization', 200, {
      user: { id: '7', displayName: 'مستخدم' },
      selectedCompany: { id: '12', name: 'المنشأة التجريبية', timezone: 'Asia/Riyadh' },
      modules: ['SALES', 'TREASURY', 'GENERAL_PROJECTS'],
      permissions: ['receipts.view', 'sales_invoices.view'],
    })).toMatchObject({ selectedCompany: { id: '12' }, modules: ['SALES', 'TREASURY', 'GENERAL_PROJECTS'], permissions: ['receipts.view', 'sales_invoices.view'] });
    expect(() => parseOpenApiResponseBody('getCurrentAuthorization', 200, {
      user: { id: '7', displayName: 'مستخدم' },
      selectedCompany: null,
      modules: [],
      permissions: [],
      roleNames: ['ADMINISTRATOR'],
    })).toThrow();
    expect(parseOpenApiResponseBody('getHealth', 200, {
      status: 'ok', service: 'mcap-finance-api', checks: { database: 'ok', latencyMs: 2.5 },
    })).toMatchObject({ status: 'ok', service: 'mcap-finance-api' });
    expect(() => parseOpenApiResponseBody('getHealth', 200, {
      status: 'invalid', service: 'mcap-finance-api',
    })).toThrow();
    const billingSummary = {
      generatedAt: '2026-08-29T12:00:00.000Z',
      metrics: {
        totalCompanies: 100, configuredCompanies: 41, unconfiguredCompanies: 59,
        activeAccounts: 20, overdueInvoices: 5,
      },
      currencies: [],
      accounts: [],
      meta: { page: 3, pageSize: 10, total: 41, totalPages: 5 },
    };
    expect(parseOpenApiResponseBody('getPlatformBillingSummary', 200, billingSummary))
      .toMatchObject({ meta: { page: 3, total: 41 } });
    expect(() => parseOpenApiResponseBody('getPlatformBillingSummary', 200, {
      ...billingSummary,
      meta: undefined,
    })).toThrow();
    expect(parseOpenApiResponseBody('getPlatformCompanyBilling', 200, {
      company: { id: '9', name: 'شركة تسعة', isActive: true, baseCurrencyCode: 'SAR' },
      account: null,
      totals: { billed: '0.0000', paid: '0.0000', balance: '0.0000', overdue: '0.0000' },
      invoices: [],
      meta: { page: 1, pageSize: 10, total: 0, totalPages: 0 },
    })).toMatchObject({ meta: { page: 1, totalPages: 0 } });
    expect(parseOpenApiResponseBody('getCurrentFinancialCloseRun', 200, { run: null })).toEqual({ run: null });
    expect(parseOpenApiResponseBody('createProfessionalBillingRun', 201, {
      run: {
        id: '74d5c65e-3381-4aba-a3ae-0b61409375f6',
        project: { id: '5aa8b232-356c-4d55-8b89-f27d44d1678d', code: 'PRJ-000001', nameAr: 'قضية', nameEn: null },
        contract: { id: 'db98e719-b9f2-443a-adb2-58ae58128c38', contractReference: 'RET-1' },
        contractVersion: 0,
        sourceDateFrom: '2057-08-27',
        sourceDateTo: '2057-08-27',
        sourceEntryCount: 1,
        sourceMinutes: 60,
        invoice: {
          id: '11', documentId: '12', documentNumber: 'SINV-000001', status: 'POSTED',
          currency: { id: '2', code: 'SAR', nameAr: 'الريال' }, total: '450.0000', baseTotal: '450.0000',
        },
        createdAt: '2057-08-27T12:00:00.000Z',
      },
    })).toMatchObject({ run: { sourceEntryCount: 1, invoice: { status: 'POSTED' } } });
  });

  it('validates financial close workflow command bodies', () => {
    expect(openApiRequestBodySchemas.startFinancialCloseRun.parse({ version: 3 })).toEqual({ version: 3 });
    expect(openApiRequestBodySchemas.createApprovalRequest.parse({
      subjectType: 'FINANCIAL_CLOSE_RUN',
      subjectId: '37e9cfd7-fde1-4d9e-a5d5-3193390c38bd',
      subjectVersion: 1,
    })).toMatchObject({ subjectType: 'FINANCIAL_CLOSE_RUN', subjectVersion: 1 });
    expect(openApiRequestBodySchemas.approveApprovalRequest.parse({ version: 1 })).toEqual({ version: 1 });
    expect(openApiRequestBodySchemas.rejectApprovalRequest.parse({ version: 1, reason: 'حزمة تحتاج إلى مراجعة إضافية' })).toMatchObject({ version: 1 });
    expect(openApiRequestBodySchemas.returnFinancialCloseRun.parse({ version: 2, reason: 'إعادة موثقة للتحضير' })).toEqual({ version: 2, reason: 'إعادة موثقة للتحضير' });
    expect(openApiRequestBodySchemas.closeFiscalPeriod.parse({
      version: 4,
      closeRunId: '37e9cfd7-fde1-4d9e-a5d5-3193390c38bd',
      closeRunVersion: 2,
    })).toMatchObject({ version: 4, closeRunVersion: 2 });
  });
});
