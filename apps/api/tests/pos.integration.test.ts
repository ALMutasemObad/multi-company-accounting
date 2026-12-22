import type { AccountingDefaultMappingSource } from "@prisma/client";
import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import {
  createReceiptService,
  createSalesInvoiceService,
} from "../src/composition/create-financial-document-services.js";
import { createDatabase } from "../src/database.js";
import { createSellingProfileService } from "../src/composition/create-selling-profile-service.js";
import { InventoryCatalogService } from "../src/inventory/inventory-catalog-service.js";
import { InventoryMovementService } from "../src/inventory/inventory-movement-service.js";
import { PrismaPosSaleQueryAdapter } from "../src/pos/adapters/prisma-pos-sale-query-adapter.js";
import { PosService } from "../src/pos/pos-service.js";
import { PosRecoveryService } from "../src/pos/recovery-service.js";
import { PosShiftService } from "../src/pos/shift-service.js";
import { PosSettingsService } from "../src/pos/pos-settings-service.js";
import { PrismaPosShiftTreasuryAdapter } from "../src/pos/adapters/prisma-pos-shift-treasury-adapter.js";
import { SourceAccrualPosVarianceAdapter } from "../src/pos/adapters/source-accrual-pos-variance-adapter.js";
import { SourceAccrualPostingService } from "../src/core-accounting/source-accruals/source-accrual-posting.js";
import { PrismaPosRecoveryQueryAdapter } from "../src/platform/prisma-pos-recovery-query-adapter.js";
import { TaxService } from "../src/tax/tax-service.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";
import { TreasuryService } from "../src/treasury/treasury-service.js";
import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

describe.runIf(enabled)("POS cash-sale vertical slice with MariaDB", () => {
  let app: ReturnType<typeof createApp>;
  let companyId: bigint;
  let userId: bigint;
  let yearId: bigint;
  let periodId: bigint;
  let currencyId: bigint;
  let customerId: bigint;
  let warehouseId: bigint;
  let unitId: bigint;
  let itemId: bigint;
  let balanceId: bigint;
  let cashBankAccountId: bigint;
  let paymentMethodId: bigint;
  let completedSaleId = "";
  const accountIds: bigint[] = [];

  async function removeYear(id: bigint) {
    const documentWhere = { companyId, fiscalPeriod: { fiscalYearId: id } };
    const invoiceWhere = { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } };
    const receiptWhere = { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } };
    const invoiceIds = (await prisma!.salesInvoice.findMany({ where: invoiceWhere, select: { id: true } }))
      .map(({ id: invoiceId }) => invoiceId);
    const movementIds = invoiceIds.length
      ? (await prisma!.inventoryMovement.findMany({
          where: { companyId, sourceType: { in: ["SALES_INVOICE", "SALES_CREDIT_NOTE"] }, sourceId: { in: invoiceIds } },
          select: { id: true },
        })).map(({ id: movementId }) => movementId)
      : [];
    await prisma!.posReturnLine.deleteMany({ where: { companyId, posReturn: { creditNote: { accountingDocument: { fiscalPeriod: { fiscalYearId: id } } } } } });
    await prisma!.posReturn.deleteMany({ where: { companyId, creditNote: { accountingDocument: { fiscalPeriod: { fiscalYearId: id } } } } });
    await prisma!.customerRefund.deleteMany({ where: { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } } });
    await prisma!.posSale.deleteMany({
      where: {
        companyId,
        OR: [
          { salesInvoice: { accountingDocument: { fiscalPeriod: { fiscalYearId: id } } } },
          { receipt: { accountingDocument: { fiscalPeriod: { fiscalYearId: id } } } },
        ],
      },
    });
    await prisma!.receiptAllocation.deleteMany({ where: { companyId, receipt: { accountingDocument: { fiscalPeriod: { fiscalYearId: id } } } } });
    await prisma!.receipt.deleteMany({ where: receiptWhere });
    await prisma!.receivableItem.deleteMany({ where: { companyId, salesInvoice: { accountingDocument: { fiscalPeriod: { fiscalYearId: id } } } } });
    await prisma!.salesInvoice.updateMany({ where: invoiceWhere, data: { arJournalLineId: null } });
    if (movementIds.length) {
      await prisma!.inventoryMovementLine.deleteMany({ where: { companyId, movementId: { in: movementIds } } });
      await prisma!.inventoryMovement.deleteMany({ where: { companyId, id: { in: movementIds } } });
    }
    await prisma!.journalLine.deleteMany({ where: { companyId, journalEntry: { accountingDocument: { fiscalPeriod: { fiscalYearId: id } } } } });
    await prisma!.journalEntry.updateMany({ where: { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } }, data: { reversalOfJournalEntryId: null } });
    await prisma!.journalEntry.deleteMany({ where: { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } } });
    await prisma!.salesInvoiceLine.deleteMany({ where: { companyId, salesInvoice: { accountingDocument: { fiscalPeriod: { fiscalYearId: id } } } } });
    await prisma!.salesInvoice.deleteMany({ where: { ...invoiceWhere, sourceInvoiceId: { not: null } } });
    await prisma!.salesInvoice.deleteMany({ where: invoiceWhere });
    await prisma!.documentPrintArchive.deleteMany({ where: { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } } });
    await prisma!.posShift.updateMany({ where: { companyId, varianceDocument: { fiscalPeriod: { fiscalYearId: id } } }, data: { varianceDocumentId: null } });
    await prisma!.accountingDocument.deleteMany({ where: documentWhere });
    await prisma!.documentSequence.deleteMany({ where: { companyId, fiscalYearId: id } });
    await prisma!.fiscalPeriod.deleteMany({ where: { companyId, fiscalYearId: id } });
    await prisma!.fiscalYear.deleteMany({ where: { companyId, id } });
  }

  const absentCashierEmail = "it-pos-absent@test.invalid";
  // ADR-105: the policy test restores the company to optional shifts even when it fails.
  const clearPosSettings = () => prisma!.posSettings.deleteMany({ where: { companyId } });

  // ADR-091: the shift tests point POS_CASH_OVER_SHORT at their own account and restore the company's mapping afterwards.
  let savedOverShort: { accountId: bigint; source: AccountingDefaultMappingSource } | null | undefined;
  async function restoreOverShortMapping() {
    if (savedOverShort === undefined) return;
    await prisma!.companyAccountingDefaultMapping.deleteMany({ where: { companyId, key: "POS_CASH_OVER_SHORT" } });
    if (savedOverShort) await prisma!.companyAccountingDefaultMapping.create({ data: { companyId, key: "POS_CASH_OVER_SHORT", ...savedOverShort } });
    savedOverShort = undefined;
  }

  beforeAll(async () => {
    const user = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    userId = user.id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true } })).companyId;
    currencyId = (await prisma!.company.findUniqueOrThrow({ where: { id: companyId } })).baseCurrencyId;
    const staleYear = await prisma!.fiscalYear.findFirst({ where: { companyId, name: "IT-POS-2048" } });
    if (staleYear) await removeYear(staleYear.id);
    await clearPosSettings();
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: ["COMPLETE_POS_CHECKOUT", "COMPLETE_POS_RETURN", "OPEN_POS_SHIFT", "CLOSE_POS_SHIFT", "SUPERVISOR_CLOSE_POS_SHIFT", "UPDATE_POS_SETTINGS"] } } });
    await prisma!.auditLog.deleteMany({ where: { companyId, entityType: { in: ["POS_SALE", "POS_RETURN", "CUSTOMER_REFUND", "POS_SHIFT", "POS_SETTINGS"] } } });

    const staleItems = await prisma!.inventoryItem.findMany({ where: { companyId, code: "IT-POS-ITEM" }, select: { id: true } });
    if (staleItems.length) {
      await prisma!.salesItemSellingProfile.deleteMany({ where: { companyId, inventoryItemId: { in: staleItems.map(({ id }) => id) } } });
      await prisma!.inventoryBalance.deleteMany({ where: { companyId, inventoryItemId: { in: staleItems.map(({ id }) => id) } } });
      await prisma!.inventoryItem.deleteMany({ where: { companyId, id: { in: staleItems.map(({ id }) => id) } } });
    }
    await prisma!.unitOfMeasure.deleteMany({ where: { companyId, code: "ITP6" } });
    await prisma!.warehouse.deleteMany({ where: { companyId, code: "IT-POS-WH" } });
    await prisma!.customerAddress.deleteMany({ where: { companyId, customer: { code: "IT-POS-CUSTOMER" } } });
    await prisma!.customer.deleteMany({ where: { companyId, code: "IT-POS-CUSTOMER" } });
    await prisma!.posOpenShift.deleteMany({ where: { companyId, cashBankAccount: { code: "IT-POS-CASH" } } });
    await prisma!.posShift.deleteMany({ where: { companyId, cashBankAccount: { code: "IT-POS-CASH" } } });
    await prisma!.cashBankAccount.deleteMany({ where: { companyId, code: "IT-POS-CASH" } });
    await prisma!.companyAccountingDefaultMapping.deleteMany({ where: { companyId, account: { code: { startsWith: "IT-POS-" } } } });
    await prisma!.account.deleteMany({ where: { companyId, code: { startsWith: "IT-POS-" } } });

    const accountTypes = Object.fromEntries((await prisma!.accountType.findMany()).map((value) => [value.class, value.id]));
    const ar = await prisma!.account.create({ data: { companyId, accountTypeId: accountTypes.ASSET!, code: "IT-POS-AR", nameAr: "ذمم POS اختبارية", level: 1, allowsPosting: true } });
    const cash = await prisma!.account.create({ data: { companyId, accountTypeId: accountTypes.ASSET!, code: "IT-POS-CASH-GL", nameAr: "صندوق POS اختباري", level: 1, allowsPosting: true } });
    const revenue = await prisma!.account.create({ data: { companyId, accountTypeId: accountTypes.REVENUE!, code: "IT-POS-REVENUE", nameAr: "إيراد POS اختباري", level: 1, allowsPosting: true } });
    accountIds.push(ar.id, cash.id, revenue.id);
    customerId = (await prisma!.customer.create({ data: { companyId, receivableAccountId: ar.id, code: "IT-POS-CUSTOMER", nameAr: "عميل POS اختباري" } })).id;
    cashBankAccountId = (await prisma!.cashBankAccount.create({ data: { companyId, ledgerAccountId: cash.id, accountType: "CASH", code: "IT-POS-CASH", nameAr: "صندوق POS" } })).id;
    paymentMethodId = (await prisma!.paymentMethod.findUniqueOrThrow({ where: { code: "CASH" } })).id;
    warehouseId = (await prisma!.warehouse.create({ data: { companyId, branchId: await prisma!.$transaction((tx) => ensureHeadOfficeBranch(tx, companyId)), code: "IT-POS-WH", nameAr: "مستودع POS" } })).id;
    unitId = (await prisma!.unitOfMeasure.create({ data: { companyId, code: "ITP6", nameAr: "وحدة POS", decimalPlaces: 6 } })).id;
    itemId = (await prisma!.inventoryItem.create({ data: { companyId, unitOfMeasureId: unitId, code: "IT-POS-ITEM", nameAr: "صنف POS" } })).id;
    balanceId = (await prisma!.inventoryBalance.create({ data: {
      companyId,
      warehouseId,
      inventoryItemId: itemId,
      onHand: "10.000000",
      inventoryValueBase: "40.0000",
      averageUnitCostBase: "4.00000000",
      isValuationInitialized: true,
    } })).id;
    const year = await prisma!.fiscalYear.create({
      data: {
        companyId,
        name: "IT-POS-2048",
        startDate: new Date("2048-01-01T00:00:00.000Z"),
        endDate: new Date("2048-12-31T00:00:00.000Z"),
        periods: { create: { periodNumber: 1, name: "فترة POS الاختبارية", startDate: new Date("2048-01-01T00:00:00.000Z"), endDate: new Date("2048-12-31T00:00:00.000Z") } },
      },
      include: { periods: true },
    });
    yearId = year.id;
    periodId = year.periods[0]!.id;

    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const taxes = new TaxService(prisma!, new PrismaAccountReferenceLockAdapter());
    const treasury = new TreasuryService(prisma!, new PrismaAccountReferenceLockAdapter());
    const inventory = new InventoryCatalogService(prisma!);
    const stock = new InventoryMovementService(prisma!);
    const sales = createSalesInvoiceService(prisma!, { taxes, inventory, stock });
    const receipts = createReceiptService(prisma!, { treasury });
    const saleQueries = new PrismaPosSaleQueryAdapter(prisma!);
    const posSettings = new PosSettingsService(prisma!, new PrismaPosShiftTreasuryAdapter());
    const pos = new PosService(prisma!, sales, receipts, saleQueries, { credits: sales, refunds: receipts, detail: saleQueries }, posSettings);
    app = createApp({
      NODE_ENV: "test",
      PORT: 3000,
      WEB_ORIGIN: "http://localhost:5173",
      SESSION_COOKIE_SECURE: false,
      PRE_AUTH_TTL_MINUTES: 10,
      SESSION_TTL_HOURS: 12,
      DATABASE_URL: databaseUrl,
    }, { auth, pos, posRecovery: new PosRecoveryService(new PrismaPosRecoveryQueryAdapter(prisma!)),
      posShifts: new PosShiftService(prisma!, new PrismaPosShiftTreasuryAdapter(), new SourceAccrualPosVarianceAdapter(new SourceAccrualPostingService())), posSettings, sellingProfiles: createSellingProfileService(prisma!) });
  });

  afterAll(async () => {
    if (!prisma) return;
    await restoreOverShortMapping();
    await clearPosSettings();
    await prisma.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: ["COMPLETE_POS_CHECKOUT", "COMPLETE_POS_RETURN", "OPEN_POS_SHIFT", "CLOSE_POS_SHIFT", "SUPERVISOR_CLOSE_POS_SHIFT", "UPDATE_POS_SETTINGS"] } } });
    await prisma.auditLog.deleteMany({ where: { companyId, entityType: { in: ["POS_SALE", "POS_RETURN", "CUSTOMER_REFUND", "POS_SHIFT", "POS_SETTINGS", "SALES_INVOICE", "RECEIPT", "INVENTORY_MOVEMENT"] } } });
    if (yearId) await removeYear(yearId);
    if (balanceId) await prisma.inventoryBalance.deleteMany({ where: { id: balanceId, companyId } });
    if (itemId) {
      await prisma.salesItemSellingProfile.deleteMany({ where: { inventoryItemId: itemId, companyId } });
      await prisma.inventoryItem.deleteMany({ where: { id: itemId, companyId } });
    }
    if (unitId) await prisma.unitOfMeasure.deleteMany({ where: { id: unitId, companyId } });
    if (warehouseId) await prisma.warehouse.deleteMany({ where: { id: warehouseId, companyId } });
    if (customerId) await prisma.customer.deleteMany({ where: { id: customerId, companyId } });
    if (cashBankAccountId) {
      await prisma.posOpenShift.deleteMany({ where: { companyId, cashBankAccountId } });
      await prisma.posShift.deleteMany({ where: { companyId, cashBankAccountId } });
    }
    await prisma.user.deleteMany({ where: { emailNormalized: absentCashierEmail } });
    if (cashBankAccountId) await prisma.cashBankAccount.deleteMany({ where: { id: cashBankAccountId, companyId } });
    if (accountIds.length) await prisma.account.deleteMany({ where: { companyId, id: { in: accountIds } } });
    await prisma.$disconnect();
  });

  it("uses persisted selling defaults to post invoice, stock issue, receipt and journals once under concurrent retry", async () => {
    const agent = request.agent(app);
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent.post("/api/v1/auth/login")
      .set("X-CSRF-Token", csrf.body.csrfToken)
      .send({ email: "admin@mcap.local", password })
      .expect(200);
    const companies = await agent.get("/api/v1/auth/companies").expect(200);
    await agent.put("/api/v1/auth/context")
      .set("X-CSRF-Token", login.body.csrfToken)
      .send({ companyId: companies.body.data.find((company: any) => company.id === companyId.toString()).id })
      .expect(204);
    // Owner API setup followed by the same catalogue DTO consumed by the cashier.
    // This complements the HTTP-harness browser tests with a real database path in CI.
    await agent.post(`/api/v1/sales/catalog/items/${itemId}/selling-profile`)
      .set("X-CSRF-Token", login.body.csrfToken)
      .set("Idempotency-Key", `it-pos-selling-profile-${itemId}`)
      .send({ unitPrice: "25.0000", currencyId: currencyId.toString(), revenueAccountId: accountIds[2]!.toString(), taxRateId: null })
      .expect(201);
    const catalog = await agent.get(`/api/v1/sales/catalog/items/${itemId}`).expect(200);
    expect(catalog.body.data).toMatchObject({ inventoryItemId: itemId.toString(), isReady: true,
      sellingProfile: { unitPrice: "25.0000", currencyId: currencyId.toString(), revenueAccountId: accountIds[2]!.toString(), taxRateId: null } });
    const profile = catalog.body.data.sellingProfile;
    const payload = {
      fiscalPeriodId: periodId.toString(),
      documentDate: "2048-08-27",
      description: "بيع POS ذري",
      customerId: customerId.toString(),
      warehouseId: warehouseId.toString(),
      currencyId: profile.currencyId,
      exchangeRate: "1.00000000",
      cashBankAccountId: cashBankAccountId.toString(),
      paymentMethodId: paymentMethodId.toString(),
      referenceNumber: null,
      lines: [{
        inventoryItemId: itemId.toString(),
        description: "صنف POS",
        quantity: "2.000000",
        unitPrice: profile.unitPrice,
        discountAmount: "0.0000",
        revenueAccountId: profile.revenueAccountId,
        costCenterId: null,
        taxRateId: profile.taxRateId,
      }],
    };
    const posContext = { userId: userId.toString(), companyId: companyId.toString() };
    const posHeaders = { "X-POS-Expected-User-Id": posContext.userId, "X-POS-Expected-Company-Id": posContext.companyId };
    const submit = () => agent.post("/api/v1/pos/checkouts")
      .set(posHeaders)
      .set("X-CSRF-Token", login.body.csrfToken)
      .set("Idempotency-Key", "550e8400-e29b-41d4-a716-446655440000")
      .send(payload);
    const [first, retry] = await Promise.all([submit(), submit()]);
    expect([first.status, retry.status]).toEqual([201, 201]);
    expect(retry.body).toEqual(first.body);
    const recovered = await agent.post("/api/v1/pos/checkouts/recovery").set(posHeaders).set("X-CSRF-Token", login.body.csrfToken)
      .send({ attemptKey: "550e8400-e29b-41d4-a716-446655440000" }).expect(200);
    const { posContext: confirmedContext, ...originalResult } = first.body;
    expect(confirmedContext).toEqual(posContext);
    expect(recovered.body).toEqual({ outcome: "CONFIRMED", result: originalResult, posContext });
    expect(recovered.body.result).not.toHaveProperty("posContext");
    expect(first.body).toMatchObject({
      invoice: { status: "POSTED", total: "50.0000", baseTotal: "50.0000" },
      receipt: { status: "POSTED" },
    });

    const sale = await prisma!.posSale.findUniqueOrThrow({
      where: { id: BigInt(first.body.id) },
      include: {
        salesInvoice: { include: { accountingDocument: { include: { journalEntries: true } }, receivableItem: true } },
        receipt: { include: { accountingDocument: { include: { journalEntries: true } }, allocations: true } },
      },
    });
    expect(sale.salesInvoice.accountingDocument.status).toBe("POSTED");
    expect(recovered.body.result.invoice.id).toBe(sale.salesInvoiceId.toString());
    expect(sale.receipt.accountingDocument.status).toBe("POSTED");
    expect(sale.salesInvoice.receivableItem).toMatchObject({ status: "SETTLED" });
    expect(sale.salesInvoice.receivableItem!.outstandingAmount.toFixed(4)).toBe("0.0000");
    expect(sale.receipt.allocations).toHaveLength(1);
    expect(sale.salesInvoice.accountingDocument.journalEntries).toHaveLength(1);
    expect(sale.receipt.accountingDocument.journalEntries).toHaveLength(1);
    expect(await prisma!.idempotencyRecord.findFirstOrThrow({
      where: { companyId, operation: "COMPLETE_POS_CHECKOUT", status: "COMPLETED" },
    })).toMatchObject({ responseStatus: 201 });
    expect(await prisma!.inventoryMovement.count({ where: { companyId, sourceType: "SALES_INVOICE", sourceId: sale.salesInvoiceId, sourceEvent: "POST" } })).toBe(1);
    const balanceAfterSale = await prisma!.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } });
    expect(balanceAfterSale.onHand.toFixed(6)).toBe("8.000000");
    expect(balanceAfterSale.inventoryValueBase.toFixed(4)).toBe("32.0000");

    const beforeFailure = {
      documents: await prisma!.accountingDocument.count({ where: { companyId, fiscalPeriodId: periodId } }),
      invoices: await prisma!.salesInvoice.count({ where: { companyId, accountingDocument: { fiscalPeriodId: periodId } } }),
      movements: await prisma!.inventoryMovement.count({ where: { companyId, sourceType: "SALES_INVOICE" } }),
      sales: await prisma!.posSale.count({ where: { companyId } }),
      receipts: await prisma!.receipt.count({ where: { companyId } }),
      journals: await prisma!.journalEntry.count({ where: { companyId } }),
      journalLines: await prisma!.journalLine.count({ where: { companyId } }),
      archives: await prisma!.documentPrintArchive.count({ where: { companyId } }),
      audits: await prisma!.auditLog.count({ where: { companyId } }),
    };
    const failure = await agent.post("/api/v1/pos/checkouts")
      .set(posHeaders)
      .set("X-CSRF-Token", login.body.csrfToken)
      .set("Idempotency-Key", "650e8400-e29b-41d4-a716-446655440000")
      .send({ ...payload, cashBankAccountId: "999999999999", description: "يجب عكسه" })
      .expect(422);
    expect(failure.body).toMatchObject({ status: 422, code: "POS_CHECKOUT_REJECTED", reason: "INVALID_CASH_BANK_ACCOUNT" });
    // Simulate a caller that lost that HTTP response: proof comes from the retained row.
    const rejected = await agent.post("/api/v1/pos/checkouts/recovery").set(posHeaders).set("X-CSRF-Token", login.body.csrfToken)
      .send({ attemptKey: "650e8400-e29b-41d4-a716-446655440000" }).expect(200);
    expect(rejected.body).toEqual({ outcome: "REJECTED", rejection: { code: "POS_CHECKOUT_REJECTED", reason: "INVALID_CASH_BANK_ACCOUNT" }, posContext });
    await agent.post("/api/v1/pos/checkouts").set(posHeaders).set("X-CSRF-Token", login.body.csrfToken)
      .set("Idempotency-Key", "650e8400-e29b-41d4-a716-446655440000")
      .send({ ...payload, cashBankAccountId: "999999999999", description: "يجب عكسه" }).expect(422);
    // Changing the body cannot make the sealed key into a successful new sale.
    await agent.post("/api/v1/pos/checkouts").set(posHeaders).set("X-CSRF-Token", login.body.csrfToken)
      .set("Idempotency-Key", "650e8400-e29b-41d4-a716-446655440000").send(payload).expect(409);
    expect({
      documents: await prisma!.accountingDocument.count({ where: { companyId, fiscalPeriodId: periodId } }),
      invoices: await prisma!.salesInvoice.count({ where: { companyId, accountingDocument: { fiscalPeriodId: periodId } } }),
      movements: await prisma!.inventoryMovement.count({ where: { companyId, sourceType: "SALES_INVOICE" } }),
      sales: await prisma!.posSale.count({ where: { companyId } }),
      receipts: await prisma!.receipt.count({ where: { companyId } }),
      journals: await prisma!.journalEntry.count({ where: { companyId } }),
      journalLines: await prisma!.journalLine.count({ where: { companyId } }),
      archives: await prisma!.documentPrintArchive.count({ where: { companyId } }),
      audits: await prisma!.auditLog.count({ where: { companyId } }),
    }).toEqual(beforeFailure);
    expect((await prisma!.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } })).onHand.toFixed(6)).toBe("8.000000");

    await agent.post("/api/v1/pos/checkouts")
      .set(posHeaders)
      .set("X-CSRF-Token", login.body.csrfToken)
      .set("Idempotency-Key", "550e8400-e29b-41d4-a716-446655440000")
      .send({ ...payload, description: "طلب مالي مختلف" })
      .expect(409);
    const listed = await agent.get("/api/v1/pos/sales?page=1&pageSize=10").set(posHeaders).expect(200);
    expect(listed.body.posContext).toEqual(posContext);
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0].id).toBe(first.body.id);
    const foreign = await new PrismaPosSaleQueryAdapter(prisma!).list(
      { companyId: companyId + 999_999n, userId },
      { page: 1, pageSize: 10 },
    );
    expect(foreign).toEqual({ data: [], total: 0 });
    completedSaleId = first.body.id;
  }, 30_000);

  it("returns sold quantities through a posted credit note and cash refund, once per key and never beyond the sale (ADR-031)", async () => {
    expect(completedSaleId).not.toBe("");
    const agent = request.agent(app);
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf.body.csrfToken)
      .send({ email: "admin@mcap.local", password }).expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", login.body.csrfToken).send({ companyId: companyId.toString() }).expect(204);
    const posHeaders = { "X-POS-Expected-User-Id": userId.toString(), "X-POS-Expected-Company-Id": companyId.toString() };
    const detail = await agent.get(`/api/v1/pos/sales/${completedSaleId}`).set(posHeaders).expect(200);
    expect(detail.body.lines).toEqual([expect.objectContaining({ lineNumber: 1, quantity: "2.000000", returnedQuantity: "0.000000" })]);
    expect(detail.body.returns).toEqual([]);
    const body = {
      fiscalPeriodId: periodId.toString(),
      documentDate: "2048-08-28",
      cashBankAccountId: cashBankAccountId.toString(),
      paymentMethodId: paymentMethodId.toString(),
      referenceNumber: null,
      reason: "عيب مصنعي",
      lines: [{ sourceLineNumber: 1, quantity: "1.000000" }],
    };
    const send = (key: string, payload: object = body) => agent.post(`/api/v1/pos/sales/${completedSaleId}/returns`)
      .set(posHeaders).set("X-CSRF-Token", login.body.csrfToken).set("Idempotency-Key", key).send(payload);
    const [first, retry] = await Promise.all([send("750e8400-e29b-41d4-a716-446655440000"), send("750e8400-e29b-41d4-a716-446655440000")]);
    expect([first.status, retry.status], JSON.stringify([first.body, retry.body])).toEqual([201, 201]);
    expect(retry.body).toEqual(first.body);
    expect(first.body).toMatchObject({ posSaleId: completedSaleId, creditNote: { status: "POSTED", total: "25.0000" }, refund: { status: "POSTED", amount: "25.0000" } });

    const saved = await prisma!.posReturn.findUniqueOrThrow({
      where: { id: BigInt(first.body.id) },
      include: {
        creditNote: { include: { accountingDocument: { include: { journalEntries: { include: { lines: true } } } } } },
        customerRefund: { include: { accountingDocument: { include: { journalEntries: { include: { lines: true } } } } } },
        posSale: { include: { salesInvoice: { include: { receivableItem: true } } } },
      },
    });
    expect(saved.creditNote.accountingDocument.documentType).toBe("SALES_CREDIT_NOTE");
    expect(saved.creditNote.sourceInvoiceId).toBe(saved.posSale.salesInvoiceId);
    expect(saved.customerRefund.accountingDocument.documentType).toBe("CUSTOMER_REFUND");
    const refundLines = saved.customerRefund.accountingDocument.journalEntries.flatMap((entry) => entry.lines);
    expect(refundLines.map((line) => [line.accountId, line.customerId, line.debitAmount.toFixed(4), line.creditAmount.toFixed(4)])).toEqual(expect.arrayContaining([
      [accountIds[0], customerId, "25.0000", "0.0000"],
      [accountIds[1], null, "0.0000", "25.0000"],
    ]));
    // Refund re-opened the settled receivable and the credit note consumed it again.
    expect(saved.posSale.salesInvoice.receivableItem).toMatchObject({ status: "SETTLED" });
    expect(saved.posSale.salesInvoice.receivableItem!.outstandingAmount.toFixed(4)).toBe("0.0000");
    expect((await prisma!.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } })).onHand.toFixed(6)).toBe("9.000000");

    await send("850e8400-e29b-41d4-a716-446655440000", { ...body, lines: [{ sourceLineNumber: 1, quantity: "1.500000" }] })
      .expect(422).expect(({ body: problem }) => expect(problem.reason).toBe("RETURN_EXCEEDS_SALE"));
    await send("950e8400-e29b-41d4-a716-446655440000", { ...body, lines: [{ sourceLineNumber: 2, quantity: "1.000000" }] })
      .expect(422).expect(({ body: problem }) => expect(problem.reason).toBe("INVALID_RETURN_LINE"));
    await send("a50e8400-e29b-41d4-a716-446655440000", { ...body, reason: "تكملة المرتجع" }).expect(201);
    const after = await agent.get(`/api/v1/pos/sales/${completedSaleId}`).set(posHeaders).expect(200);
    expect(after.body.lines[0].returnedQuantity).toBe("2.000000");
    expect(after.body.returns).toHaveLength(2);
    await send("b50e8400-e29b-41d4-a716-446655440000", { ...body, reason: "لا يجوز" })
      .expect(422).expect(({ body: problem }) => expect(problem.reason).toBe("RETURN_EXCEEDS_SALE"));
    expect((await prisma!.inventoryBalance.findUniqueOrThrow({ where: { id: balanceId } })).onHand.toFixed(6)).toBe("10.000000");
    const cashBalance = await prisma!.journalLine.aggregate({ where: { companyId, accountId: accountIds[1]! }, _sum: { debitAmount: true, creditAmount: true } });
    expect(cashBalance._sum?.debitAmount?.sub(cashBalance._sum?.creditAmount ?? 0).toFixed(4)).toBe("0.0000");
  }, 30_000);

  it("closes a cashier shift with a Z report built from its own sales and refunds (ADR-032)", async () => {
    const agent = request.agent(app);
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf.body.csrfToken)
      .send({ email: "admin@mcap.local", password }).expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", login.body.csrfToken).send({ companyId: companyId.toString() }).expect(204);
    const posHeaders = { "X-POS-Expected-User-Id": userId.toString(), "X-POS-Expected-Company-Id": companyId.toString() };
    const post = (path: string, key: string, body: object) => agent.post(`/api/v1${path}`)
      .set(posHeaders).set("X-CSRF-Token", login.body.csrfToken).set("Idempotency-Key", key).send(body);
    const openBody = { cashBankAccountId: cashBankAccountId.toString(), openingFloat: "100.0000" };
    const [opened, reopened] = await Promise.all([
      post("/pos/shifts", "c50e8400-e29b-41d4-a716-446655440000", openBody),
      post("/pos/shifts", "c50e8400-e29b-41d4-a716-446655440000", openBody),
    ]);
    expect([opened.status, reopened.status], JSON.stringify([opened.body, reopened.body])).toEqual([201, 201]);
    expect(reopened.body).toEqual(opened.body);
    expect(opened.body).toMatchObject({ status: "OPEN", openingFloat: "100.0000", expectedCash: "100.0000", salesCount: 0 });
    const shiftId = opened.body.id as string;
    await post("/pos/shifts", "d50e8400-e29b-41d4-a716-446655440000", openBody)
      .expect(409).expect(({ body }) => expect(body.reason).toBe("SHIFT_ALREADY_OPEN"));

    const sale = await post("/pos/checkouts", "e50e8400-e29b-41d4-a716-446655440000", {
      fiscalPeriodId: periodId.toString(),
      documentDate: "2048-08-29",
      description: "بيع داخل وردية",
      customerId: customerId.toString(),
      warehouseId: warehouseId.toString(),
      currencyId: currencyId.toString(),
      exchangeRate: "1.00000000",
      cashBankAccountId: cashBankAccountId.toString(),
      paymentMethodId: paymentMethodId.toString(),
      referenceNumber: null,
      lines: [{ inventoryItemId: itemId.toString(), description: "صنف POS", quantity: "2.000000", unitPrice: "25.0000",
        discountAmount: "0.0000", revenueAccountId: accountIds[2]!.toString(), costCenterId: null, taxRateId: null }],
    }).expect(201);
    expect((await prisma!.posSale.findUniqueOrThrow({ where: { id: BigInt(sale.body.id) } })).shiftId).toBe(BigInt(shiftId));
    const returned = await post(`/pos/sales/${sale.body.id}/returns`, "f50e8400-e29b-41d4-a716-446655440000", {
      fiscalPeriodId: periodId.toString(), documentDate: "2048-08-29", cashBankAccountId: cashBankAccountId.toString(),
      paymentMethodId: paymentMethodId.toString(), referenceNumber: null, reason: "استبدال", lines: [{ sourceLineNumber: 1, quantity: "1.000000" }],
    }).expect(201);
    expect((await prisma!.posReturn.findUniqueOrThrow({ where: { id: BigInt(returned.body.id) } })).shiftId).toBe(BigInt(shiftId));

    const live = await agent.get(`/api/v1/pos/shifts/${shiftId}`).set(posHeaders).expect(200);
    expect(live.body).toMatchObject({ status: "OPEN", salesCount: 1, salesTotal: "50.0000", returnsCount: 1, refundsTotal: "25.0000", expectedCash: "125.0000", countedCash: null });
    await post(`/pos/shifts/${shiftId}/close`, "150e8400-e29b-41d4-a716-446655440001", { countedCash: "124.0000" })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("SHIFT_VARIANCE_NOTE_REQUIRED"));
    const closeBody = { countedCash: "124.0000", closingNote: "نقص عملة معدنية", documentDate: "2048-08-29" };

    // ADR-091: without an over/short account the journal cannot post, so the shift stays open.
    const previous = await prisma!.companyAccountingDefaultMapping.findUnique({ where: { companyId_key: { companyId, key: "POS_CASH_OVER_SHORT" } } });
    savedOverShort = previous ? { accountId: previous.accountId, source: previous.source } : null;
    await prisma!.companyAccountingDefaultMapping.deleteMany({ where: { companyId, key: "POS_CASH_OVER_SHORT" } });
    await post(`/pos/shifts/${shiftId}/close`, "050e8400-e29b-41d4-a716-446655440009", closeBody)
      .expect(422).expect(({ body }) => expect(body.reason).toBe("SHIFT_VARIANCE_ACCOUNTING_DEFAULT_MAPPING_REQUIRED"));
    expect((await prisma!.posShift.findUniqueOrThrow({ where: { id: BigInt(shiftId) } })).status).toBe("OPEN");
    const accountTypes = Object.fromEntries((await prisma!.accountType.findMany()).map((value) => [value.class, value.id]));
    const overShort = await prisma!.account.create({ data: { companyId, accountTypeId: accountTypes.EXPENSE!, code: "IT-POS-OVER-SHORT", nameAr: "عجز وزيادة صندوق اختباري", level: 1, allowsPosting: true } });
    accountIds.push(overShort.id);
    await prisma!.companyAccountingDefaultMapping.create({ data: { companyId, key: "POS_CASH_OVER_SHORT", accountId: overShort.id, source: "MANUAL" } });

    const closed = await post(`/pos/shifts/${shiftId}/close`, "250e8400-e29b-41d4-a716-446655440001", closeBody).expect(200);
    expect(closed.body).toMatchObject({ status: "CLOSED", salesTotal: "50.0000", refundsTotal: "25.0000", expectedCash: "125.0000",
      countedCash: "124.0000", variance: "-1.0000", closingNote: "نقص عملة معدنية", version: 2,
      varianceJournal: { documentDate: "2048-08-29", status: "POSTED" } });
    const shortage = await prisma!.journalLine.findMany({ where: { companyId, journalEntry: { accountingDocumentId: BigInt(closed.body.varianceJournal.documentId) } }, orderBy: { lineNumber: "asc" } });
    expect(shortage.map((line) => [line.accountId, line.debitAmount.toFixed(4), line.creditAmount.toFixed(4)]))
      .toEqual([[overShort.id, "1.0000", "0.0000"], [accountIds[1]!, "0.0000", "1.0000"]]);
    expect((await prisma!.accountingDocument.findUniqueOrThrow({ where: { id: BigInt(closed.body.varianceJournal.documentId) } })).documentType).toBe("POS_CASH_VARIANCE");
    const replay = await post(`/pos/shifts/${shiftId}/close`, "250e8400-e29b-41d4-a716-446655440001", closeBody).expect(200);
    expect(replay.body).toEqual(closed.body);
    await post(`/pos/shifts/${shiftId}/close`, "350e8400-e29b-41d4-a716-446655440001", closeBody)
      .expect(422).expect(({ body }) => expect(body.reason).toBe("SHIFT_NOT_OPEN"));
    expect(await prisma!.posOpenShift.count({ where: { companyId, cashBankAccountId } })).toBe(0);

    // After the close, cash on this account is no longer attributed to the closed shift.
    const later = await post(`/pos/sales/${sale.body.id}/returns`, "450e8400-e29b-41d4-a716-446655440001", {
      fiscalPeriodId: periodId.toString(), documentDate: "2048-08-30", cashBankAccountId: cashBankAccountId.toString(),
      paymentMethodId: paymentMethodId.toString(), referenceNumber: null, reason: "بعد الإغلاق", lines: [{ sourceLineNumber: 1, quantity: "1.000000" }],
    }).expect(201);
    expect((await prisma!.posReturn.findUniqueOrThrow({ where: { id: BigInt(later.body.id) } })).shiftId).toBeNull();
    const frozen = await agent.get(`/api/v1/pos/shifts/${shiftId}`).set(posHeaders).expect(200);
    expect(frozen.body).toMatchObject({ refundsTotal: "25.0000", expectedCash: "125.0000" });
    const listed = await agent.get("/api/v1/pos/shifts?status=CLOSED&page=1&pageSize=5").set(posHeaders).expect(200);
    expect(listed.body.data.map((row: { id: string }) => row.id)).toContain(shiftId);

    // An overage debits the cash ledger and credits over/short; a matching count posts nothing.
    const second = await post("/pos/shifts", "c60e8400-e29b-41d4-a716-446655440000", openBody).expect(201);
    const over = await post(`/pos/shifts/${second.body.id}/close`, "260e8400-e29b-41d4-a716-446655440001",
      { countedCash: "102.5000", closingNote: "زيادة غير مفسرة", documentDate: "2048-08-30" }).expect(200);
    expect(over.body).toMatchObject({ variance: "2.5000", varianceJournal: { documentDate: "2048-08-30", status: "POSTED" } });
    const overage = await prisma!.journalLine.findMany({ where: { companyId, journalEntry: { accountingDocumentId: BigInt(over.body.varianceJournal.documentId) } }, orderBy: { lineNumber: "asc" } });
    expect(overage.map((line) => [line.accountId, line.debitAmount.toFixed(4), line.creditAmount.toFixed(4)]))
      .toEqual([[accountIds[1]!, "2.5000", "0.0000"], [overShort.id, "0.0000", "2.5000"]]);
    const third = await post("/pos/shifts", "c70e8400-e29b-41d4-a716-446655440000", openBody).expect(201);
    const even = await post(`/pos/shifts/${third.body.id}/close`, "270e8400-e29b-41d4-a716-446655440001", { countedCash: "100.0000" }).expect(200);
    expect(even.body).toMatchObject({ variance: "0.0000", varianceJournal: null });
    await restoreOverShortMapping();
  }, 30_000);

  it("lets a supervisor close an absent cashier's shift and can require an open shift for cash (ADR-105)", async () => {
    const agent = request.agent(app);
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf.body.csrfToken)
      .send({ email: "admin@mcap.local", password }).expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", login.body.csrfToken).send({ companyId: companyId.toString() }).expect(204);
    const posHeaders = { "X-POS-Expected-User-Id": userId.toString(), "X-POS-Expected-Company-Id": companyId.toString() };
    const send = (method: "post" | "put", path: string, key: string, body: object) => agent[method](`/api/v1${path}`)
      .set(posHeaders).set("X-CSRF-Token", login.body.csrfToken).set("Idempotency-Key", key).send(body);
    const checkoutBody = {
      fiscalPeriodId: periodId.toString(), documentDate: "2048-08-30", description: "بيع بسياسة الوردية",
      customerId: customerId.toString(), warehouseId: warehouseId.toString(), currencyId: currencyId.toString(), exchangeRate: "1.00000000",
      cashBankAccountId: cashBankAccountId.toString(), paymentMethodId: paymentMethodId.toString(), referenceNumber: null,
      lines: [{ inventoryItemId: itemId.toString(), description: "صنف POS", quantity: "1.000000", unitPrice: "25.0000",
        discountAmount: "0.0000", revenueAccountId: accountIds[2]!.toString(), costCenterId: null, taxRateId: null }],
    };
    const refused = async (attemptKey: string, reason: string) => {
      await send("post", "/pos/checkouts", attemptKey, checkoutBody).expect(422)
        .expect(({ body }) => expect(body).toMatchObject({ code: "POS_CHECKOUT_REJECTED", reason }));
      // The sealed refusal lets the cashier's cart unlock instead of staying unconfirmed.
      await agent.post("/api/v1/pos/checkouts/recovery").set(posHeaders).set("X-CSRF-Token", login.body.csrfToken).send({ attemptKey })
        .expect(200).expect(({ body }) => expect(body).toMatchObject({ outcome: "REJECTED", rejection: { reason } }));
    };

    // An absent cashier holds the drawer.
    const absent = await prisma!.user.upsert({ where: { emailNormalized: absentCashierEmail }, update: {},
      create: { emailNormalized: absentCashierEmail, displayName: "IT POS absent cashier" } });
    const openBody = { cashBankAccountId: cashBankAccountId.toString(), openingFloat: "40.0000" };
    const opened = await send("post", "/pos/shifts", "a10e8400-e29b-41d4-a716-446655440000", openBody).expect(201);
    const shiftId = opened.body.id as string;
    await prisma!.posShift.update({ where: { id_companyId: { id: BigInt(shiftId), companyId } }, data: { openedById: absent.id } });
    await refused("a20e8400-e29b-41d4-a716-446655440000", "SHIFT_HELD_BY_OTHER_CASHIER");
    await send("post", `/pos/shifts/${shiftId}/close`, "a30e8400-e29b-41d4-a716-446655440000", { countedCash: "40.0000" })
      .expect(422).expect(({ body }) => expect(body.reason).toBe("SHIFT_HELD_BY_OTHER_CASHIER"));
    await send("post", `/pos/shifts/${shiftId}/supervisor-close`, "a40e8400-e29b-41d4-a716-446655440000", { countedCash: "40.0000" }).expect(400);
    const closeBody = { countedCash: "40.0000", closingNote: "غادر الكاشير دون إغلاق" };
    const [closed, replayed] = await Promise.all([
      send("post", `/pos/shifts/${shiftId}/supervisor-close`, "a50e8400-e29b-41d4-a716-446655440000", closeBody),
      send("post", `/pos/shifts/${shiftId}/supervisor-close`, "a50e8400-e29b-41d4-a716-446655440000", closeBody),
    ]);
    expect([closed.status, replayed.status], JSON.stringify([closed.body, replayed.body])).toEqual([200, 200]);
    expect(replayed.body).toEqual(closed.body);
    expect(closed.body).toMatchObject({ status: "CLOSED", openedBy: { id: absent.id.toString() }, closedBy: { id: userId.toString() },
      variance: "0.0000", closingNote: closeBody.closingNote, varianceJournal: null });
    const audit = await prisma!.auditLog.findFirstOrThrow({ where: { companyId, entityType: "POS_SHIFT", entityId: shiftId, action: "POS_SHIFT_CLOSED" } });
    expect(audit.details).toMatchObject({ supervised: true, openedById: absent.id.toString() });
    const history = await agent.get(`/api/v1/pos/shifts?status=CLOSED&cashBankAccountId=${cashBankAccountId}`).set(posHeaders).expect(200);
    expect(history.body.data[0].id).toBe(shiftId);
    expect(history.body.data.every((row: { cashBankAccount: { id: string } }) => row.cashBankAccount.id === cashBankAccountId.toString())).toBe(true);

    // The company policy: defaults, optimistic version, then a refused sale and an accepted one.
    await agent.get("/api/v1/pos/settings").set(posHeaders).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ requireOpenShift: false, version: 0 }));
    await send("put", "/pos/settings", "b10e8400-e29b-41d4-a716-446655440000", { requireOpenShift: true, version: 0 }).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ requireOpenShift: true, version: 1 }));
    await send("put", "/pos/settings", "b20e8400-e29b-41d4-a716-446655440000", { requireOpenShift: false, version: 0 }).expect(409);
    await refused("b30e8400-e29b-41d4-a716-446655440000", "SHIFT_REQUIRED");
    const salesBefore = await prisma!.posSale.count({ where: { companyId } });
    // The policy is about cash drawers only; an account of another type is never blocked by it.
    await prisma!.cashBankAccount.update({ where: { id_companyId: { id: cashBankAccountId, companyId } }, data: { accountType: "BANK" } });
    try {
      const bankSale = await send("post", "/pos/checkouts", "b40e8400-e29b-41d4-a716-446655440000", checkoutBody);
      expect(bankSale.body.reason).not.toBe("SHIFT_REQUIRED");
    } finally {
      await prisma!.cashBankAccount.update({ where: { id_companyId: { id: cashBankAccountId, companyId } }, data: { accountType: "CASH" } });
    }
    const second = await send("post", "/pos/shifts", "b50e8400-e29b-41d4-a716-446655440000", openBody).expect(201);
    const sale = await send("post", "/pos/checkouts", "b60e8400-e29b-41d4-a716-446655440000", checkoutBody).expect(201);
    expect((await prisma!.posSale.findUniqueOrThrow({ where: { id: BigInt(sale.body.id) } })).shiftId).toBe(BigInt(second.body.id));
    expect(await prisma!.posSale.count({ where: { companyId } })).toBeGreaterThan(salesBefore);
    await send("post", `/pos/shifts/${second.body.id}/close`, "b70e8400-e29b-41d4-a716-446655440000", { countedCash: "65.0000" }).expect(200);
    await send("post", `/pos/sales/${sale.body.id}/returns`, "b80e8400-e29b-41d4-a716-446655440000", {
      fiscalPeriodId: periodId.toString(), documentDate: "2048-08-30", cashBankAccountId: cashBankAccountId.toString(),
      paymentMethodId: paymentMethodId.toString(), referenceNumber: null, reason: "رد بلا وردية", lines: [{ sourceLineNumber: 1, quantity: "1.000000" }],
    }).expect(422).expect(({ body }) => expect(body.reason).toBe("SHIFT_REQUIRED"));
    await send("put", "/pos/settings", "b90e8400-e29b-41d4-a716-446655440000", { requireOpenShift: false, version: 1 }).expect(200);
  }, 30_000);
});
