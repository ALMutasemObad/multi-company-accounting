import { randomUUID } from "node:crypto";
import { branchDocumentSequence, documentBranchScope, resolveDocumentBranch } from "../branches/branch-reference.js";
import { Prisma, type AccountingDocument, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import {
  lockAccountingDocument,
  PostingEngine,
  type PostingFailureReason,
  type PostingLinePlan,
} from "../core-accounting/posting-engine.js";
import { FiscalService } from "../fiscal/fiscal-service.js";
import {
  InventoryInvoiceSelectionError,
  inventoryQuantityFitsUnit,
  type InventoryInvoiceCatalogPort,
} from "../inventory/inventory-catalog-service.js";
import {
  InventoryMovementError,
  type InventoryInvoiceStockPort,
} from "../inventory/inventory-movement-service.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import type { PayableInvoicePort } from "../payables/payable-item-service.js";
import { archiveDocument } from "../printing/print-archive.js";
import { calculateTaxDocument, TaxCalculationError } from "../tax/tax-calculator.js";
import { TaxError, type TaxQuotePort } from "../tax/tax-service.js";
import type { ActorContext } from "../platform/actor-context.js";
import type { AccountReferenceLockPort } from "../accounts/account-reference-lock-port.js";
import {
  PurchaseInvoiceError,
  type PurchaseInvoiceImportGroup,
  type PurchaseInvoiceImportPort,
  type PurchaseInvoiceInput,
  type PurchaseInvoiceFixedAssetLinkPort,
  type PurchaseInvoiceLineInput,
} from "./purchase-invoice-ports.js";

export { PurchaseInvoiceError } from "./purchase-invoice-ports.js";
export type {
  PurchaseInvoiceErrorReason,
  PurchaseInvoiceInput,
  PurchaseInvoiceLineInput,
} from "./purchase-invoice-ports.js";

export type PurchaseInvoiceUpdate = { version: number } & Partial<PurchaseInvoiceInput>;

type PurchaseInvoiceStockSnapshot = {
  id: bigint;
  warehouseId: bigint | null;
  sourceInvoiceId: bigint | null;
  exchangeRate: Prisma.Decimal;
  accountingDocument: {
    documentType: string;
    documentNumber: string;
    documentDate: Date;
  };
  lines: Array<{
    inventoryItemId: bigint | null;
    quantity: Prisma.Decimal;
    netAmount: Prisma.Decimal;
  }>;
};

export type PurchaseInvoiceDependencies = {
  taxes: TaxQuotePort;
  inventory: InventoryInvoiceCatalogPort;
  stock: InventoryInvoiceStockPort;
  payables: PayableInvoicePort;
  accountReferences: AccountReferenceLockPort;
  fixedAssetLinks?: PurchaseInvoiceFixedAssetLinkPort | undefined;
};

const asDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
const day = (value: Date) => value.toISOString().slice(0, 10);
const decimal = (value: Prisma.Decimal.Value) => new Prisma.Decimal(value);
const money = (value: Prisma.Decimal.Value) => decimal(value).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

const documentJson = (value: AccountingDocument) => ({
  branchId: value.branchId?.toString() ?? null,
  id: value.id.toString(),
  documentType: value.documentType,
  documentNumber: value.documentNumber,
  documentDate: day(value.documentDate),
  description: value.description,
  status: value.status,
  fiscalPeriodId: value.fiscalPeriodId.toString(),
  version: value.version,
  createdBy: value.createdBy.toString(),
  createdAt: value.createdAt.toISOString(),
  postedBy: value.postedBy?.toString() ?? null,
  postedAt: value.postedAt?.toISOString() ?? null,
  reversedByDocumentId: value.reversedByDocumentId?.toString() ?? null,
});

const purchaseInvoiceInclude = {
  accountingDocument: true,
  supplier: { select: { id: true, code: true, nameAr: true } },
  currency: { select: { id: true, code: true, nameAr: true } },
  sourceInvoice: { include: { accountingDocument: true } },
  debitNotes: { include: { accountingDocument: true } },
  lines: {
    orderBy: { lineNumber: "asc" as const },
    include: {
      debitAccount: { select: { id: true, code: true, nameAr: true } },
      costCenter: { select: { id: true, code: true, nameAr: true } },
      taxRate: { select: { id: true, code: true, nameAr: true, rate: true } },
    },
  },
  payableItem: {
    include: {
      paymentAllocations: {
        include: { payment: { include: { accountingDocument: true } } },
      },
    },
  },
} as const;

type PurchaseInvoiceRecord = Prisma.PurchaseInvoiceGetPayload<{ include: typeof purchaseInvoiceInclude }>;
const purchaseInvoiceCommandInclude = {
  accountingDocument: true,
  lines: { orderBy: { lineNumber: "asc" as const } },
} as const;
type PurchaseInvoiceCommandRecord = Prisma.PurchaseInvoiceGetPayload<{ include: typeof purchaseInvoiceCommandInclude }>;
type SerializedAccountingDocument = ReturnType<typeof documentJson>;
type PurchaseCommandJsonInput = {
  document: AccountingDocument | SerializedAccountingDocument;
  generatedJournalEntryIds?: string[];
  ids?: string[];
  requestId: string;
};
type PurchaseAgingGroup = {
  supplierId: string;
  supplierCode: string;
  supplierName: string;
  current: Prisma.Decimal;
  days1To30: Prisma.Decimal;
  days31To60: Prisma.Decimal;
  days61To90: Prisma.Decimal;
  daysOver90: Prisma.Decimal;
  total: Prisma.Decimal;
  invoices: Array<{ id: string; documentNumber: string; documentDate: string; dueDate: string; total: string; outstanding: string; ageDays: number }>;
};
type AgingBucket = "current" | "days1To30" | "days31To60" | "days61To90" | "daysOver90";

export class PurchaseInvoiceService implements PurchaseInvoiceImportPort {
  private readonly fiscal: FiscalService;
  private readonly posting = new PostingEngine();
  private readonly payables: PayableInvoicePort;
  private readonly taxes: TaxQuotePort;
  private readonly inventory: InventoryInvoiceCatalogPort;
  private readonly stock: InventoryInvoiceStockPort;
  private readonly accountReferences: AccountReferenceLockPort;
  private readonly commands: IdempotentCommandExecutor;
  private readonly fixedAssetLinks: PurchaseInvoiceFixedAssetLinkPort | undefined;

  constructor(
    private readonly prisma: PrismaClient,
    dependencies: PurchaseInvoiceDependencies,
  ) {
    this.fiscal = new FiscalService(prisma);
    this.taxes = dependencies.taxes;
    this.inventory = dependencies.inventory;
    this.stock = dependencies.stock;
    this.payables = dependencies.payables;
    this.accountReferences = dependencies.accountReferences;
    this.fixedAssetLinks = dependencies.fixedAssetLinks;
    this.commands = new IdempotentCommandExecutor(prisma);
  }

  private include() {
    return purchaseInvoiceInclude;
  }

  async list(context: ActorContext, input: {
    page: number;
    pageSize: number;
    documentType?: "PURCHASE_INVOICE" | "PURCHASE_DEBIT_NOTE" | undefined;
    status?: "DRAFT" | "POSTED" | "CANCELLED" | "REVERSED" | undefined;
    supplierId?: bigint | undefined;
    dateFrom?: string | undefined;
    dateTo?: string | undefined;
    dueFrom?: string | undefined;
    dueTo?: string | undefined;
    search?: string | undefined;
    outstandingOnly?: boolean | undefined;
  }) {
    const branchScope = await documentBranchScope(this.prisma, context);
    const where: Prisma.PurchaseInvoiceWhereInput = {
      companyId: context.companyId,
      ...(input.supplierId ? { supplierId: input.supplierId } : {}),
      ...(input.dueFrom || input.dueTo ? { dueDate: { ...(input.dueFrom ? { gte: asDate(input.dueFrom) } : {}), ...(input.dueTo ? { lte: asDate(input.dueTo) } : {}) } } : {}),
      accountingDocument: {
        ...branchScope,
        ...(input.documentType ? { documentType: input.documentType } : { documentType: { in: ["PURCHASE_INVOICE", "PURCHASE_DEBIT_NOTE"] } }),
        ...(input.status ? { status: input.status } : {}),
        ...(input.dateFrom || input.dateTo ? { documentDate: { ...(input.dateFrom ? { gte: asDate(input.dateFrom) } : {}), ...(input.dateTo ? { lte: asDate(input.dateTo) } : {}) } } : {}),
        ...(input.search ? { OR: [{ documentNumber: { contains: input.search } }, { description: { contains: input.search } }] } : {}),
      },
      ...(input.search ? { OR: [{ supplierNameSnapshot: { contains: input.search } }, { accountingDocument: { OR: [{ documentNumber: { contains: input.search } }, { description: { contains: input.search } }] } }] } : {}),
    };
    const filteredWhere: Prisma.PurchaseInvoiceWhereInput = input.outstandingOnly
      ? {
          AND: [
            where,
            { accountingDocument: { documentType: "PURCHASE_INVOICE", status: "POSTED" } },
            { payableItem: { is: { outstandingAmount: { gt: 0 } } } },
          ],
        }
      : where;
    const [data, total] = await this.prisma.$transaction([
      this.prisma.purchaseInvoice.findMany({
        where: filteredWhere,
        include: this.include(),
        orderBy: [{ accountingDocument: { documentDate: "desc" } }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      this.prisma.purchaseInvoice.count({ where: filteredWhere }),
    ]);
    return { data, total };
  }

  async get(context: ActorContext, id: bigint) {
    const invoice = await this.prisma.purchaseInvoice.findFirst({ where: { id, companyId: context.companyId, accountingDocument: await documentBranchScope(this.prisma, context) }, include: this.include() });
    if (!invoice) throw new PurchaseInvoiceError("NOT_FOUND");
    return invoice;
  }

  async create(context: ActorContext, input: PurchaseInvoiceInput) {
    const period = await this.openPeriod(context.companyId, input.fiscalPeriodId);
    this.validDate(period, input.documentDate);
    const documentBranchId = await this.noteSourceBranch(this.prisma, context, input)
      ?? await resolveDocumentBranch(this.prisma, context, { warehouseIds: [input.warehouseId] });
    const documentNumber = await this.fiscal.reserveDocumentNumber(context, period.fiscalYearId, input.documentType, undefined, documentBranchId);
    return this.prisma.$transaction(async (tx) => {
      const currentPeriod = await tx.fiscalPeriod.findFirst({ where: { id: input.fiscalPeriodId, companyId: context.companyId } });
      if (!currentPeriod || currentPeriod.status === "CLOSED") throw new PurchaseInvoiceError("PERIOD_CLOSED");
      this.validDate(currentPeriod, input.documentDate);
      const prepared = await this.prepare(tx, context.companyId, input);
      const document = await tx.accountingDocument.create({
        data: {
          branchId: documentBranchId,
          companyId: context.companyId,
          fiscalPeriodId: input.fiscalPeriodId,
          documentType: input.documentType,
          documentNumber,
          documentDate: asDate(input.documentDate),
          description: input.description,
          createdBy: context.userId,
        },
      });
      const invoice = await tx.purchaseInvoice.create({
        data: {
          companyId: context.companyId,
          accountingDocumentId: document.id,
          supplierId: input.supplierId,
          warehouseId: prepared.inventory.warehouse?.id ?? null,
          supplierInvoiceNumber: input.supplierInvoiceNumber?.trim() || null,
          sourceInvoiceId: input.documentType === "PURCHASE_DEBIT_NOTE" ? input.sourceInvoiceId ?? null : null,
          currencyId: input.currencyId,
          exchangeRate: decimal(input.exchangeRate),
          dueDate: asDate(input.dueDate),
          subtotal: prepared.calculation.subtotal,
          discountTotal: prepared.calculation.discountTotal,
          taxableTotal: prepared.calculation.taxableTotal,
          taxTotal: prepared.calculation.taxTotal,
          total: prepared.calculation.total,
          baseTotal: prepared.calculation.baseTotal,
          supplierNameSnapshot: prepared.supplier.nameAr,
          supplierTaxLast4: prepared.supplier.taxNumberLast4,
          supplierAddressSnapshot: prepared.supplierAddress,
          warehouseCodeSnapshot: prepared.inventory.warehouse?.code ?? null,
          warehouseNameSnapshot: prepared.inventory.warehouse?.nameAr ?? null,
          notes: input.notes ?? null,
          lines: { create: prepared.calculation.lines },
        },
        include: this.include(),
      });
      await this.audit(tx, context, "PURCHASE_INVOICE_CREATED", invoice.id, { documentType: input.documentType });
      return invoice;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async update(context: ActorContext, id: bigint, input: PurchaseInvoiceUpdate) {
    return this.prisma.$transaction(async (tx) => {
      const branchScope = await documentBranchScope(tx, context);
      let current = await tx.purchaseInvoice.findFirst({ where: { id, companyId: context.companyId, accountingDocument: branchScope }, include: { accountingDocument: true, lines: { orderBy: { lineNumber: "asc" } } } });
      if (!current) throw new PurchaseInvoiceError("NOT_FOUND");
      if (!await lockAccountingDocument(tx, context.companyId, current.accountingDocumentId)) {
        throw new PurchaseInvoiceError("NOT_FOUND");
      }
      current = await tx.purchaseInvoice.findFirst({ where: { id, companyId: context.companyId, accountingDocument: branchScope }, include: { accountingDocument: true, lines: { orderBy: { lineNumber: "asc" } } } });
      if (!current) throw new PurchaseInvoiceError("NOT_FOUND");
      if (current.accountingDocument.status !== "DRAFT") throw new PurchaseInvoiceError("INVALID_STATE");
      if (current.accountingDocument.version !== input.version) throw new PurchaseInvoiceError("VERSION_CONFLICT");
      if (input.documentType && input.documentType !== current.accountingDocument.documentType) throw new PurchaseInvoiceError("INVALID_STATE");
      const merged: PurchaseInvoiceInput = {
        documentType: current.accountingDocument.documentType as "PURCHASE_INVOICE" | "PURCHASE_DEBIT_NOTE",
        fiscalPeriodId: input.fiscalPeriodId ?? current.accountingDocument.fiscalPeriodId,
        documentDate: input.documentDate ?? day(current.accountingDocument.documentDate),
        dueDate: input.dueDate ?? day(current.dueDate),
        description: input.description ?? current.accountingDocument.description,
        supplierId: input.supplierId ?? current.supplierId,
        warehouseId: input.warehouseId === undefined ? current.warehouseId : input.warehouseId,
        supplierInvoiceNumber: input.supplierInvoiceNumber === undefined ? current.supplierInvoiceNumber : input.supplierInvoiceNumber,
        sourceInvoiceId: input.sourceInvoiceId === undefined ? current.sourceInvoiceId : input.sourceInvoiceId,
        currencyId: input.currencyId ?? current.currencyId,
        exchangeRate: input.exchangeRate ?? current.exchangeRate.toFixed(8),
        supplierAddress: input.supplierAddress === undefined ? current.supplierAddressSnapshot : input.supplierAddress,
        notes: input.notes === undefined ? current.notes : input.notes,
        lines: input.lines ?? current.lines.map((line) => ({
          description: line.description,
          inventoryItemId: line.inventoryItemId,
          quantity: line.quantity.toFixed(6),
          unitPrice: line.unitPrice.toFixed(4),
          discountAmount: line.discountAmount.toFixed(4),
          debitAccountId: line.debitAccountId,
          costCenterId: line.costCenterId,
          taxRateId: line.taxRateId,
        })),
      };
      const period = await tx.fiscalPeriod.findFirst({ where: { id: merged.fiscalPeriodId, companyId: context.companyId } });
      if (!period || period.status === "CLOSED") throw new PurchaseInvoiceError("PERIOD_CLOSED");
      this.validDate(period, merged.documentDate);
      const prepared = await this.prepare(tx, context.companyId, merged, id);
      const changed = await tx.accountingDocument.updateMany({
        where: { id: current.accountingDocumentId, companyId: context.companyId, status: "DRAFT", version: input.version },
        data: { fiscalPeriodId: merged.fiscalPeriodId, documentDate: asDate(merged.documentDate), description: merged.description, version: { increment: 1 } },
      });
      if (changed.count !== 1) throw new PurchaseInvoiceError("VERSION_CONFLICT");
      await tx.purchaseInvoiceLine.deleteMany({ where: { purchaseInvoiceId: id, companyId: context.companyId } });
      await tx.purchaseInvoice.update({
        where: { id },
        data: {
          supplierId: merged.supplierId,
          warehouseId: prepared.inventory.warehouse?.id ?? null,
          supplierInvoiceNumber: merged.supplierInvoiceNumber?.trim() || null,
          sourceInvoiceId: merged.documentType === "PURCHASE_DEBIT_NOTE" ? merged.sourceInvoiceId ?? null : null,
          currencyId: merged.currencyId,
          exchangeRate: decimal(merged.exchangeRate),
          dueDate: asDate(merged.dueDate),
          subtotal: prepared.calculation.subtotal,
          discountTotal: prepared.calculation.discountTotal,
          taxableTotal: prepared.calculation.taxableTotal,
          taxTotal: prepared.calculation.taxTotal,
          total: prepared.calculation.total,
          baseTotal: prepared.calculation.baseTotal,
          supplierNameSnapshot: prepared.supplier.nameAr,
          supplierTaxLast4: prepared.supplier.taxNumberLast4,
          supplierAddressSnapshot: prepared.supplierAddress,
          warehouseCodeSnapshot: prepared.inventory.warehouse?.code ?? null,
          warehouseNameSnapshot: prepared.inventory.warehouse?.nameAr ?? null,
          notes: merged.notes ?? null,
          lines: { create: prepared.calculation.lines },
        },
      });
      await this.audit(tx, context, "PURCHASE_INVOICE_UPDATED", id);
      return tx.purchaseInvoice.findUniqueOrThrow({ where: { id }, include: this.include() });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  post(context: ActorContext, id: bigint, version: number, key: string) {
    return this.command(context, id, "POST_PURCHASE_INVOICE", key, JSON.stringify({ id: id.toString(), version }), async (tx, invoice) => {
      const input = this.inputFrom(invoice);
      const prepared = await this.prepare(tx, context.companyId, input, invoice.id, false);

      const isDebitNote = input.documentType === "PURCHASE_DEBIT_NOTE";
      const zero = decimal(0);
      const detailLines: PostingLinePlan[] = [];
      const inventoryNetLines: PostingLinePlan[] = [];
      let inventoryFinancialBase = zero;
      let lineNumber = 2;
      for (const line of prepared.calculation.lines) {
        const baseNet = money(line.netAmount.mul(invoice.exchangeRate));
        const netPostingLine: PostingLinePlan = {
          lineNumber: lineNumber++,
          accountId: line.debitAccountId,
          costCenterId: line.costCenterId,
          description: line.description,
          currencyId: invoice.currencyId,
          exchangeRate: invoice.exchangeRate,
          debitAmount: isDebitNote ? zero : line.netAmount,
          creditAmount: isDebitNote ? line.netAmount : zero,
          baseDebitAmount: isDebitNote ? zero : baseNet,
          baseCreditAmount: isDebitNote ? baseNet : zero,
        };
        detailLines.push(netPostingLine);
        if (line.inventoryItemId) {
          inventoryNetLines.push(netPostingLine);
          inventoryFinancialBase = inventoryFinancialBase.add(baseNet);
        }
        if (line.taxAmount.gt(0)) {
          const taxAccountId = prepared.taxAccounts.get(line.taxRateId!.toString());
          if (!taxAccountId) throw new PurchaseInvoiceError("INVALID_TAX_RATE");
          const baseTax = money(line.taxAmount.mul(invoice.exchangeRate));
          detailLines.push({
            lineNumber: lineNumber++,
            accountId: taxAccountId,
            description: `ضريبة: ${line.description}`,
            currencyId: invoice.currencyId,
            exchangeRate: invoice.exchangeRate,
            debitAmount: isDebitNote ? zero : line.taxAmount,
            creditAmount: isDebitNote ? line.taxAmount : zero,
            baseDebitAmount: isDebitNote ? zero : baseTax,
            baseCreditAmount: isDebitNote ? baseTax : zero,
          });
        }
      }
      const baseTotal = detailLines.reduce((sum, line) => sum.add(isDebitNote ? line.baseCreditAmount as Prisma.Decimal : line.baseDebitAmount as Prisma.Decimal), zero);
      const postingLines: PostingLinePlan[] = [{
        lineNumber: 1,
        accountId: prepared.supplier.payableAccountId,
        supplierId: invoice.supplierId,
        description: invoice.accountingDocument.description,
        currencyId: invoice.currencyId,
        exchangeRate: invoice.exchangeRate,
        debitAmount: isDebitNote ? invoice.total : zero,
        creditAmount: isDebitNote ? zero : invoice.total,
        baseDebitAmount: isDebitNote ? baseTotal : zero,
        baseCreditAmount: isDebitNote ? zero : baseTotal,
      }, ...detailLines];
      let replacementInventoryAccountId: bigint | undefined;
      const result = await this.posting.postPlan(tx, {
        companyId: context.companyId,
        documentId: invoice.accountingDocumentId,
        expectedVersion: version,
        actorUserId: context.userId,
        error: (reason) => this.postingError(reason),
        beforeLedger: async (postingTx) => {
          if (input.documentType === "PURCHASE_DEBIT_NOTE") {
            const source = await postingTx.purchaseInvoice.findFirst({
              where: { id: input.sourceInvoiceId!, companyId: context.companyId },
              select: { accountingDocumentId: true },
            });
            if (!source) throw new PurchaseInvoiceError("INVALID_SOURCE_INVOICE");
            await lockAccountingDocument(
              postingTx,
              context.companyId,
              source.accountingDocumentId,
            );
            await this.validateDebitItemQuantities(
              postingTx,
              context.companyId,
              input.sourceInvoiceId!,
              input.lines,
              invoice.id,
            );
            await this.payables.applyDebit(postingTx, {
              companyId: context.companyId,
              sourceInvoiceId: input.sourceInvoiceId!,
              amount: prepared.calculation.total,
              baseAmount: baseTotal,
              invalid: () => new PurchaseInvoiceError("INVALID_SOURCE_INVOICE"),
              overAllocation: () => new PurchaseInvoiceError("DEBIT_EXCEEDS_INVOICE"),
              conflict: () => new PurchaseInvoiceError("VERSION_CONFLICT"),
            });
          }
          const stock = await this.applyStockMovement(
            postingTx,
            context,
            invoice,
            "POST",
            day(invoice.accountingDocument.documentDate),
          );
          if (stock) {
            if (this.replaceInventoryPostingAccount(stock.inventoryAccountId, inventoryNetLines)) {
              replacementInventoryAccountId = stock.inventoryAccountId;
            }
            const difference = money(inventoryFinancialBase.sub(stock.totalCostBase));
            if (isDebitNote && !difference.isZero()) {
              const amount = difference.abs();
              const nextLineNumber = Math.max(...postingLines.map((line) => line.lineNumber)) + 1;
              postingLines.push({
                lineNumber: nextLineNumber,
                accountId: difference.gt(0)
                  ? stock.inventoryAccountId
                  : stock.costOfGoodsSoldAccountId,
                description: `فرق تكلفة مرتجع: ${invoice.accountingDocument.documentNumber}`,
                currencyId: stock.baseCurrencyId,
                exchangeRate: 1,
                debitAmount: amount,
                creditAmount: zero,
                baseDebitAmount: amount,
                baseCreditAmount: zero,
              }, {
                lineNumber: nextLineNumber + 1,
                accountId: difference.gt(0)
                  ? stock.costOfGoodsSoldAccountId
                  : stock.inventoryAccountId,
                description: `فرق تكلفة مرتجع: ${invoice.accountingDocument.documentNumber}`,
                currencyId: stock.baseCurrencyId,
                exchangeRate: 1,
                debitAmount: zero,
                creditAmount: amount,
                baseDebitAmount: zero,
                baseCreditAmount: amount,
              });
            }
          }
        },
        afterAccountLocks: async (postingTx) => {
          if (replacementInventoryAccountId !== undefined) {
            await this.replaceInventoryDebitAccount(
              postingTx,
              context.companyId,
              invoice.id,
              replacementInventoryAccountId,
            );
          }
        },
        afterEntries: async (postingTx, entries) => {
          const apLine = entries[0]?.lines.find((line) => line.lineNumber === 1);
          if (!apLine) throw new PurchaseInvoiceError("INVALID_LINE");
          await postingTx.purchaseInvoice.update({
            where: { id },
            data: { apJournalLineId: apLine.id, baseTotal },
          });
          if (!isDebitNote) {
            await this.payables.createForInvoice(postingTx, {
              companyId: context.companyId,
              purchaseInvoiceId: invoice.id,
              supplierId: invoice.supplierId,
              currencyId: invoice.currencyId,
              dueDate: invoice.dueDate,
              originalAmount: invoice.total,
              originalBaseAmount: baseTotal,
            });
          }
        },
        entries: [{
          entryNumber: 1,
          entryDate: invoice.accountingDocument.documentDate,
          description: invoice.accountingDocument.description,
          lines: postingLines,
        }],
      });
      await archiveDocument(tx, context, invoice.accountingDocumentId);
      return { document: result.document, ids: result.entries.map((entry) => entry.id.toString()) };
    });
  }

  async resolveImportedDraft(tx: Prisma.TransactionClient, companyId: bigint, group: PurchaseInvoiceImportGroup): Promise<PurchaseInvoiceInput> {
    const first = group.rows[0]!.values;
    const documentDate = asDate(first.document_date!);
    const period = await tx.fiscalPeriod.findFirst({ where: { companyId, status: "OPEN", startDate: { lte: documentDate }, endDate: { gte: documentDate } }, orderBy: { startDate: "desc" } });
    if (!period) throw new PurchaseInvoiceError("PERIOD_CLOSED");
    const supplier = await tx.supplier.findFirst({ where: { companyId, code: first.supplier_code!, isActive: true } });
    if (!supplier) throw new PurchaseInvoiceError("INVALID_SUPPLIER");
    const inventoryItemCodes = [...new Set(group.rows.flatMap((row) => row.values.inventory_item_code ? [row.values.inventory_item_code] : []))];
    let importedInventory;
    try {
      importedInventory = await this.inventory.resolveImportedInvoiceSelection(tx, {
        companyId,
        warehouseCode: first.warehouse_code,
        inventoryItemCodes,
      });
    } catch (error) {
      if (error instanceof InventoryInvoiceSelectionError) {
        throw new PurchaseInvoiceError(error.reason);
      }
      throw error;
    }
    const companyCurrency = await tx.companyCurrency.findFirst({ where: { companyId, isActive: true, currency: { code: first.currency_code!, isActive: true } } });
    if (!companyCurrency) throw new PurchaseInvoiceError("INVALID_CURRENCY");
    let taxRateIds: Map<string, bigint>;
    try {
      taxRateIds = await this.taxes.resolveCodeIds(tx, companyId, "INPUT", group.rows.map((row) => row.values.tax_code ?? ""));
    } catch (error) {
      if (error instanceof TaxError) throw new PurchaseInvoiceError("INVALID_TAX_RATE");
      throw error;
    }
    const lines: PurchaseInvoiceLineInput[] = [];
    for (const row of group.rows) {
      const account = await tx.account.findFirst({ where: { companyId, code: row.values.account_code! } });
      if (!account) throw new PurchaseInvoiceError("INVALID_ACCOUNT");
      const costCenter = row.values.cost_center_code ? await tx.costCenter.findFirst({ where: { companyId, code: row.values.cost_center_code, isActive: true } }) : null;
      if (row.values.cost_center_code && !costCenter) throw new PurchaseInvoiceError("INVALID_COST_CENTER");
      lines.push({ inventoryItemId: row.values.inventory_item_code ? importedInventory.itemsByCode.get(row.values.inventory_item_code)!.id : null, description: row.values.line_description!, quantity: row.values.quantity!, unitPrice: row.values.unit_price!, discountAmount: row.values.discount_amount || "0", debitAccountId: account.id, costCenterId: costCenter?.id ?? null, taxRateId: row.values.tax_code ? taxRateIds.get(row.values.tax_code)! : null });
    }
    const input: PurchaseInvoiceInput = { documentType: "PURCHASE_INVOICE", fiscalPeriodId: period.id, documentDate: first.document_date!, dueDate: first.due_date!, description: first.description!, supplierId: supplier.id, supplierInvoiceNumber: first.supplier_invoice_number || null, warehouseId: importedInventory.warehouse?.id ?? null, currencyId: companyCurrency.currencyId, exchangeRate: first.exchange_rate!, supplierAddress: first.supplier_address || null, notes: first.notes || null, lines };
    this.validDate(period, input.documentDate);
    await this.prepare(tx, companyId, input, undefined, false);
    return input;
  }

  async createImportedDraft(tx: Prisma.TransactionClient, context: ActorContext, input: PurchaseInvoiceInput, source: "DATA_IMPORT" | "PURCHASE_ORDER" = "DATA_IMPORT") {
    const period = await tx.fiscalPeriod.findFirst({ where: { id: input.fiscalPeriodId, companyId: context.companyId } });
    if (!period || period.status === "CLOSED") throw new PurchaseInvoiceError("PERIOD_CLOSED");
    this.validDate(period, input.documentDate);
    const documentBranchId = await this.noteSourceBranch(tx, context, input)
      ?? await resolveDocumentBranch(tx, context, { warehouseIds: [input.warehouseId] });
    const documentNumber = await this.reserveInTransaction(tx, context.companyId, period.fiscalYearId, "PURCHASE_INVOICE", documentBranchId);
    const prepared = await this.prepare(tx, context.companyId, input);
    const document = await tx.accountingDocument.create({ data: { companyId: context.companyId, branchId: documentBranchId, fiscalPeriodId: input.fiscalPeriodId, documentType: "PURCHASE_INVOICE", documentNumber, documentDate: asDate(input.documentDate), description: input.description, createdBy: context.userId } });
    const invoice = await tx.purchaseInvoice.create({
      data: { companyId: context.companyId, accountingDocumentId: document.id, supplierId: input.supplierId, supplierInvoiceNumber: input.supplierInvoiceNumber?.trim() || null, warehouseId: prepared.inventory.warehouse?.id ?? null, currencyId: input.currencyId, exchangeRate: decimal(input.exchangeRate), dueDate: asDate(input.dueDate), subtotal: prepared.calculation.subtotal, discountTotal: prepared.calculation.discountTotal, taxableTotal: prepared.calculation.taxableTotal, taxTotal: prepared.calculation.taxTotal, total: prepared.calculation.total, baseTotal: prepared.calculation.baseTotal, supplierNameSnapshot: prepared.supplier.nameAr, supplierTaxLast4: prepared.supplier.taxNumberLast4, supplierAddressSnapshot: prepared.supplierAddress, warehouseCodeSnapshot: prepared.inventory.warehouse?.code ?? null, warehouseNameSnapshot: prepared.inventory.warehouse?.nameAr ?? null, notes: input.notes ?? null, lines: { create: prepared.calculation.lines } },
      include: this.include(),
    });
    await this.audit(tx, context, "PURCHASE_INVOICE_CREATED", invoice.id, { documentType: "PURCHASE_INVOICE", source });
    return invoice;
  }

  async cancel(context: ActorContext, id: bigint, version: number, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const invoice = await tx.purchaseInvoice.findFirst({ where: { id, companyId: context.companyId, accountingDocument: await documentBranchScope(tx, context) }, include: { accountingDocument: true } });
      if (!invoice) throw new PurchaseInvoiceError("NOT_FOUND");
      if (invoice.accountingDocument.status !== "DRAFT") throw new PurchaseInvoiceError("INVALID_STATE");
      const changed = await tx.accountingDocument.updateMany({ where: { id: invoice.accountingDocumentId, companyId: context.companyId, status: "DRAFT", version }, data: { status: "CANCELLED", version: { increment: 1 } } });
      if (changed.count !== 1) throw new PurchaseInvoiceError("VERSION_CONFLICT");
      await this.audit(tx, context, "PURCHASE_INVOICE_CANCELLED", id, { reason });
      return { document: await tx.accountingDocument.findUniqueOrThrow({ where: { id_companyId: { id: invoice.accountingDocumentId, companyId: context.companyId } } }), ids: [] as string[], requestId: randomUUID() };
    });
  }

  reverse(context: ActorContext, id: bigint, input: { version: number; reversalDate: string; reason: string }, key: string) {
    return this.command(context, id, "REVERSE_PURCHASE_INVOICE", key, JSON.stringify({ id: id.toString(), ...input }), async (tx, invoice) => {
      const result = await this.posting.reverse(tx, {
        companyId: context.companyId,
        documentId: invoice.accountingDocumentId,
        expectedVersion: input.version,
        actorUserId: context.userId,
        reversalDate: asDate(input.reversalDate),
        description: (original) => `عكس ${original.documentNumber}: ${input.reason}`,
        reserveDocumentNumber: (sequenceTx, period, documentType, branchId) =>
          this.reserveInTransaction(
            sequenceTx,
            context.companyId,
            period.fiscalYearId,
            documentType,
            branchId,
          ),
        beforeLedger: async (postingTx, original) => {
          if (original.documentType === "PURCHASE_INVOICE") {
            if (this.fixedAssetLinks && await this.fixedAssetLinks.liveCardsForInvoice(postingTx, context.companyId, invoice.id) > 0) {
              throw new PurchaseInvoiceError("FIXED_ASSET_LINKED");
            }
            await this.payables.reverseInvoice(postingTx, {
              companyId: context.companyId,
              purchaseInvoiceId: invoice.id,
              invalid: () => new PurchaseInvoiceError("INVALID_SOURCE_INVOICE"),
              hasSettlements: () => new PurchaseInvoiceError("HAS_SETTLEMENTS"),
              conflict: () => new PurchaseInvoiceError("VERSION_CONFLICT"),
            });
          } else if (original.documentType === "PURCHASE_DEBIT_NOTE") {
            if (!invoice.sourceInvoiceId)
              throw new PurchaseInvoiceError("INVALID_SOURCE_INVOICE");
            await this.payables.reverseDebit(postingTx, {
              companyId: context.companyId,
              sourceInvoiceId: invoice.sourceInvoiceId,
              amount: invoice.total,
              baseAmount: invoice.baseTotal,
              invalid: () => new PurchaseInvoiceError("INVALID_SOURCE_INVOICE"),
              conflict: () => new PurchaseInvoiceError("VERSION_CONFLICT"),
            });
          }
          await this.applyStockMovement(
            postingTx,
            context,
            invoice,
            "REVERSE",
            input.reversalDate,
          );
        },
        error: (reason) => this.postingError(reason),
      });
      return { document: result.document, ids: result.entries.map((entry) => entry.id.toString()) };
    });
  }

  async payablesAging(context: ActorContext, input: { asOf: string; supplierId?: bigint | undefined }) {
    const asOf = asDate(input.asOf);
    const company = await this.prisma.company.findUniqueOrThrow({
      where: { id: context.companyId },
      include: { baseCurrency: { select: { id: true, code: true, nameAr: true, decimals: true } } },
    });
    const invoices = await this.prisma.purchaseInvoice.findMany({
      where: { companyId: context.companyId, ...(input.supplierId ? { supplierId: input.supplierId } : {}), accountingDocument: { ...await documentBranchScope(this.prisma, context), documentType: "PURCHASE_INVOICE", status: "POSTED", documentDate: { lte: asOf } } },
      include: this.include(),
      orderBy: [{ supplier: { code: "asc" } }, { dueDate: "asc" }],
    });
    const rows = invoices.map((invoice) => {
      const outstanding = money(this.outstanding(invoice, asOf).mul(invoice.exchangeRate));
      const ageDays = Math.max(0, Math.floor((asOf.getTime() - invoice.dueDate.getTime()) / 86_400_000));
      const bucket: AgingBucket = invoice.dueDate >= asOf ? "current" : ageDays <= 30 ? "days1To30" : ageDays <= 60 ? "days31To60" : ageDays <= 90 ? "days61To90" : "daysOver90";
      return { invoice, outstanding, ageDays, bucket };
    }).filter((row) => !row.outstanding.equals(0));
    const grouped = new Map<string, PurchaseAgingGroup>();
    for (const row of rows) {
      const key = row.invoice.supplierId.toString();
      const current = grouped.get(key) ?? { supplierId: key, supplierCode: row.invoice.supplier.code, supplierName: row.invoice.supplier.nameAr, current: decimal(0), days1To30: decimal(0), days31To60: decimal(0), days61To90: decimal(0), daysOver90: decimal(0), total: decimal(0), invoices: [] };
      current[row.bucket] = current[row.bucket].add(row.outstanding);
      current.total = current.total.add(row.outstanding);
      current.invoices.push({ id: row.invoice.id.toString(), documentNumber: row.invoice.accountingDocument.documentNumber, documentDate: day(row.invoice.accountingDocument.documentDate), dueDate: day(row.invoice.dueDate), total: row.invoice.baseTotal.toFixed(4), outstanding: row.outstanding.toFixed(4), ageDays: row.ageDays });
      grouped.set(key, current);
    }
    const data = Array.from(grouped.values()).map((row) => ({ ...row, current: row.current.toFixed(4), days1To30: row.days1To30.toFixed(4), days31To60: row.days31To60.toFixed(4), days61To90: row.days61To90.toFixed(4), daysOver90: row.daysOver90.toFixed(4), total: row.total.toFixed(4) }));
    const totals = data.reduce((value, row) => ({ current: value.current.add(row.current), days1To30: value.days1To30.add(row.days1To30), days31To60: value.days31To60.add(row.days31To60), days61To90: value.days61To90.add(row.days61To90), daysOver90: value.daysOver90.add(row.daysOver90), total: value.total.add(row.total) }), { current: decimal(0), days1To30: decimal(0), days31To60: decimal(0), days61To90: decimal(0), daysOver90: decimal(0), total: decimal(0) });
    return {
      asOf: input.asOf,
      baseCurrency: { ...company.baseCurrency, id: company.baseCurrency.id.toString() },
      data,
      totals: Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, (value as Prisma.Decimal).toFixed(4)])),
    };
  }

  static json(value: PurchaseInvoiceRecord) {
    const paid = value.payableItem ? value.payableItem.paymentAllocations.filter((allocation) => allocation.payment.accountingDocument.status === "POSTED").reduce((sum: Prisma.Decimal, allocation) => sum.add(allocation.allocatedAmount), decimal(0)) : decimal(0);
    const debited = value.debitNotes.filter((note) => note.accountingDocument.status === "POSTED").reduce((sum: Prisma.Decimal, note) => sum.add(note.total), decimal(0));
    const outstanding = value.accountingDocument.documentType === "PURCHASE_INVOICE" ? value.payableItem?.outstandingAmount ?? value.total.sub(paid).sub(debited) : decimal(0);
    const outstandingBase = value.accountingDocument.documentType !== "PURCHASE_INVOICE"
      ? decimal(0)
      : !value.payableItem
        ? value.baseTotal
        : value.payableItem.originalBaseAmount.gt(0)
          ? value.payableItem.outstandingBaseAmount
          : outstanding.equals(0) || value.total.lte(0)
            ? decimal(0)
            : money(value.baseTotal.mul(outstanding).div(value.total));
    return {
      id: value.id.toString(),
      document: documentJson(value.accountingDocument),
      supplierId: value.supplierId.toString(),
      supplierInvoiceNumber: value.supplierInvoiceNumber,
      supplier: value.supplier ? { ...value.supplier, id: value.supplier.id.toString() } : undefined,
      warehouseId: value.warehouseId?.toString() ?? null,
      warehouseCodeSnapshot: value.warehouseCodeSnapshot,
      warehouseNameSnapshot: value.warehouseNameSnapshot,
      sourceInvoiceId: value.sourceInvoiceId?.toString() ?? null,
      sourceInvoiceNumber: value.sourceInvoice?.accountingDocument.documentNumber ?? null,
      payableItemId: value.payableItem?.id.toString() ?? null,
      settlementVersion: value.payableItem?.version ?? null,
      currencyId: value.currencyId.toString(),
      currency: value.currency ? { ...value.currency, id: value.currency.id.toString() } : undefined,
      exchangeRate: value.exchangeRate.toFixed(8),
      dueDate: day(value.dueDate),
      subtotal: value.subtotal.toFixed(4),
      discountTotal: value.discountTotal.toFixed(4),
      taxableTotal: value.taxableTotal.toFixed(4),
      taxTotal: value.taxTotal.toFixed(4),
      total: value.total.toFixed(4),
      baseTotal: value.baseTotal.toFixed(4),
      paidAmount: paid.toFixed(4),
      debitedAmount: debited.toFixed(4),
      outstandingAmount: outstanding.toFixed(4),
      outstandingBaseAmount: outstandingBase.toFixed(4),
      settlementStatus: outstanding.lte(0) ? "PAID" : paid.gt(0) || debited.gt(0) ? "PARTIAL" : "OPEN",
      supplierNameSnapshot: value.supplierNameSnapshot,
      supplierTaxMasked: value.supplierTaxLast4 ? `****${value.supplierTaxLast4}` : null,
      supplierAddressSnapshot: value.supplierAddressSnapshot,
      notes: value.notes,
      lines: value.lines.map((line) => ({
        id: line.id.toString(),
        lineNumber: line.lineNumber,
        inventoryItemId: line.inventoryItemId?.toString() ?? null,
        inventoryItemCodeSnapshot: line.inventoryItemCodeSnapshot,
        inventoryItemNameSnapshot: line.inventoryItemNameSnapshot,
        unitOfMeasureCodeSnapshot: line.unitOfMeasureCodeSnapshot,
        description: line.description,
        debitAccountId: line.debitAccountId.toString(),
        debitAccount: line.debitAccount ? { ...line.debitAccount, id: line.debitAccount.id.toString() } : undefined,
        costCenterId: line.costCenterId?.toString() ?? null,
        costCenter: line.costCenter ? { ...line.costCenter, id: line.costCenter.id.toString() } : null,
        taxRateId: line.taxRateId?.toString() ?? null,
        taxRate: line.taxRate ? { ...line.taxRate, id: line.taxRate.id.toString(), rate: line.taxRate.rate.toFixed(4) } : null,
        quantity: line.quantity.toFixed(6),
        unitPrice: line.unitPrice.toFixed(4),
        discountAmount: line.discountAmount.toFixed(4),
        netAmount: line.netAmount.toFixed(4),
        taxRateSnapshot: line.taxRateSnapshot.toFixed(4),
        taxAmount: line.taxAmount.toFixed(4),
        totalAmount: line.totalAmount.toFixed(4),
      })),
    };
  }

  static commandJson(value: PurchaseCommandJsonInput) {
    return { document: "companyId" in value.document ? documentJson(value.document) : value.document, generatedJournalEntryIds: value.generatedJournalEntryIds ?? value.ids ?? [], requestId: value.requestId };
  }

  private outstanding(invoice: PurchaseInvoiceRecord, asOf?: Date) {
    if (!asOf && invoice.payableItem) return invoice.payableItem.outstandingAmount;
    const paid = invoice.payableItem?.paymentAllocations.filter((allocation) => allocation.payment.accountingDocument.status === "POSTED" && (!asOf || allocation.payment.accountingDocument.documentDate <= asOf)).reduce((sum: Prisma.Decimal, allocation) => sum.add(allocation.allocatedAmount), decimal(0)) ?? decimal(0);
    const debited = invoice.debitNotes.filter((note) => note.accountingDocument.status === "POSTED" && (!asOf || note.accountingDocument.documentDate <= asOf)).reduce((sum: Prisma.Decimal, note) => sum.add(note.total), decimal(0));
    return invoice.total.sub(paid).sub(debited);
  }

  /**
   * ADR-035 phase 3b-3: a note is filed under its source invoice's branch, and a
   * user limited to some branches may raise one only on an invoice they can see.
   */
  private async noteSourceBranch(client: Prisma.TransactionClient, context: ActorContext,
    input: { documentType: string; sourceInvoiceId?: bigint | null | undefined }) {
    if (input.documentType !== "PURCHASE_DEBIT_NOTE" || !input.sourceInvoiceId) return null;
    const source = await client.purchaseInvoice.findFirst({
      where: { id: input.sourceInvoiceId, companyId: context.companyId, accountingDocument: await documentBranchScope(client, context) },
      select: { accountingDocument: { select: { branchId: true } } },
    });
    if (!source) throw new PurchaseInvoiceError("INVALID_SOURCE_INVOICE");
    return source.accountingDocument.branchId;
  }

  private async prepare(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    input: PurchaseInvoiceInput,
    currentId?: bigint,
    lockDebitAccounts = true,
  ) {
    if (input.documentType === "PURCHASE_DEBIT_NOTE" && !input.sourceInvoiceId) throw new PurchaseInvoiceError("SOURCE_INVOICE_REQUIRED");
    if (input.documentType === "PURCHASE_INVOICE" && input.sourceInvoiceId) throw new PurchaseInvoiceError("INVALID_SOURCE_INVOICE");
    if (asDate(input.dueDate) < asDate(input.documentDate)) throw new PurchaseInvoiceError("INVALID_TOTAL");
    const supplier = await tx.supplier.findFirst({ where: { id: input.supplierId, companyId, isActive: true }, include: { addresses: { orderBy: [{ isPrimary: "desc" }, { id: "asc" }] } } });
    if (!supplier) throw new PurchaseInvoiceError("INVALID_SUPPLIER");
    await this.validAccount(tx, companyId, supplier.payableAccountId);
    const company = await tx.company.findUniqueOrThrow({ where: { id: companyId } });
    const currency = await tx.companyCurrency.findFirst({ where: { companyId, currencyId: input.currencyId, isActive: true, currency: { isActive: true, OR: [{ scope: 'GLOBAL', ownerCompanyId: null }, { scope: 'COMPANY', ownerCompanyId: companyId }] } } });
    if (!currency || (input.currencyId === company.baseCurrencyId && !decimal(input.exchangeRate).equals(1))) throw new PurchaseInvoiceError("INVALID_CURRENCY");
    const debitAccountIds = input.lines.map((line) => line.debitAccountId);
    const accountIds = lockDebitAccounts
      ? await this.lockDebitAccounts(tx, companyId, debitAccountIds)
      : this.sortedUniqueAccountIds(debitAccountIds);
    const accounts = await tx.account.findMany({ where: { companyId, id: { in: accountIds }, isActive: true, allowsPosting: true }, include: { accountType: true, _count: { select: { children: true } } } });
    if (accounts.length !== accountIds.length || accounts.some((account) => account._count.children || !["ASSET", "EXPENSE"].includes(account.accountType.class))) throw new PurchaseInvoiceError("INVALID_ACCOUNT");
    const costCenterIds = [...new Set(input.lines.flatMap((line) => line.costCenterId ? [line.costCenterId.toString()] : []))].map(BigInt);
    if (costCenterIds.length && await tx.costCenter.count({ where: { companyId, id: { in: costCenterIds }, isActive: true } }) !== costCenterIds.length) throw new PurchaseInvoiceError("INVALID_COST_CENTER");
    let inventory;
    try {
      inventory = await this.inventory.resolveInvoiceSelection(tx, {
        companyId,
        warehouseId: input.warehouseId,
        inventoryItemIds: input.lines.flatMap((line) =>
          line.inventoryItemId ? [line.inventoryItemId] : [],
        ),
      });
    } catch (error) {
      if (error instanceof InventoryInvoiceSelectionError) {
        throw new PurchaseInvoiceError(error.reason);
      }
      throw error;
    }
    for (const line of input.lines) {
      if (!line.inventoryItemId) continue;
      const item = inventory.items.get(line.inventoryItemId.toString());
      if (!item) throw new PurchaseInvoiceError("INVALID_INVENTORY_ITEM");
      if (!inventoryQuantityFitsUnit(line.quantity, item.unitOfMeasure.decimalPlaces)) {
        throw new PurchaseInvoiceError("INVALID_QUANTITY_PRECISION");
      }
    }
    const taxIds = [...new Set(input.lines.flatMap((line) => line.taxRateId ? [line.taxRateId.toString()] : []))].map(BigInt);
    let taxQuotes;
    try {
      taxQuotes = await this.taxes.resolveQuotes(tx, companyId, "INPUT", taxIds);
    } catch (error) {
      if (error instanceof TaxError) throw new PurchaseInvoiceError("INVALID_TAX_RATE");
      throw error;
    }
    let calculation;
    try {
      const taxCalculation = calculateTaxDocument(input.lines.map((line) => ({
        description: line.description,
        accountId: line.debitAccountId,
        costCenterId: line.costCenterId ?? null,
        taxRateId: line.taxRateId ?? null,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        discountAmount: line.discountAmount,
        taxRate: line.taxRateId
          ? taxQuotes.get(line.taxRateId.toString())!.rate.toFixed(4)
          : "0.0000",
      })), input.exchangeRate);
      calculation = {
        ...taxCalculation,
        lines: taxCalculation.lines.map(({ accountId, ...line }, index) => {
          const inventoryItemId = input.lines[index]!.inventoryItemId ?? null;
          const item = inventoryItemId
            ? inventory.items.get(inventoryItemId.toString())
            : undefined;
          return {
            ...line,
            debitAccountId: accountId,
            inventoryItemId,
            inventoryItemCodeSnapshot: item?.code ?? null,
            inventoryItemNameSnapshot: item?.nameAr ?? null,
            unitOfMeasureCodeSnapshot: item?.unitOfMeasure.code ?? null,
          };
        }),
      };
    } catch (error) {
      if (error instanceof TaxCalculationError) throw new PurchaseInvoiceError(error.reason);
      throw error;
    }
    if (input.documentType === "PURCHASE_DEBIT_NOTE") {
      const source = await tx.purchaseInvoice.findFirst({ where: { id: input.sourceInvoiceId!, companyId, supplierId: input.supplierId, accountingDocument: { documentType: "PURCHASE_INVOICE", status: "POSTED" } } });
      if (
        !source ||
        source.currencyId !== input.currencyId ||
        !source.exchangeRate.equals(decimal(input.exchangeRate))
      ) throw new PurchaseInvoiceError("INVALID_SOURCE_INVOICE");
      await this.validateDebitLimit(tx, companyId, source.id, calculation.total, currentId);
      await this.validateDebitItemQuantities(tx, companyId, source.id, input.lines, currentId);
    }
    const preferredAddress = supplier.addresses.find((address) => address.addressType === "BILLING") ?? supplier.addresses[0];
    const supplierAddress = input.supplierAddress ?? (preferredAddress ? [preferredAddress.line1, preferredAddress.line2, preferredAddress.city, preferredAddress.region, preferredAddress.postalCode].filter(Boolean).join("، ") : null);
    return {
      supplier,
      supplierAddress,
      calculation,
      inventory,
      taxAccounts: new Map([...taxQuotes].flatMap(([id, quote]) =>
        quote.accountId ? [[id, quote.accountId] as const] : [])),
    };
  }

  private inputFrom(value: PurchaseInvoiceCommandRecord): PurchaseInvoiceInput {
    return { documentType: value.accountingDocument.documentType as PurchaseInvoiceInput["documentType"], fiscalPeriodId: value.accountingDocument.fiscalPeriodId, documentDate: day(value.accountingDocument.documentDate), dueDate: day(value.dueDate), description: value.accountingDocument.description, supplierId: value.supplierId, warehouseId: value.warehouseId, supplierInvoiceNumber: value.supplierInvoiceNumber, sourceInvoiceId: value.sourceInvoiceId, currencyId: value.currencyId, exchangeRate: value.exchangeRate.toFixed(8), supplierAddress: value.supplierAddressSnapshot, notes: value.notes, lines: value.lines.map((line) => ({ inventoryItemId: line.inventoryItemId, description: line.description, quantity: line.quantity.toFixed(6), unitPrice: line.unitPrice.toFixed(4), discountAmount: line.discountAmount.toFixed(4), debitAccountId: line.debitAccountId, costCenterId: line.costCenterId, taxRateId: line.taxRateId })) };
  }

  private async validateDebitLimit(tx: Prisma.TransactionClient, companyId: bigint, sourceInvoiceId: bigint, amount: Prisma.Decimal, currentId?: bigint) {
    const source = await tx.purchaseInvoice.findFirst({ where: { id: sourceInvoiceId, companyId }, include: { accountingDocument: true, payableItem: true } });
    if (!source || source.accountingDocument.documentType !== "PURCHASE_INVOICE" || source.accountingDocument.status !== "POSTED") throw new PurchaseInvoiceError("INVALID_SOURCE_INVOICE");
    if (!source.payableItem) throw new PurchaseInvoiceError("INVALID_SOURCE_INVOICE");
    const reserved = await tx.purchaseInvoice.aggregate({ where: { companyId, sourceInvoiceId, ...(currentId ? { id: { not: currentId } } : {}), accountingDocument: { documentType: "PURCHASE_DEBIT_NOTE", status: "DRAFT" } }, _sum: { total: true } });
    if (decimal(reserved._sum.total ?? 0).add(amount).gt(source.payableItem.outstandingAmount)) throw new PurchaseInvoiceError("DEBIT_EXCEEDS_INVOICE");
  }

  private async validateDebitItemQuantities(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    sourceInvoiceId: bigint,
    lines: PurchaseInvoiceLineInput[],
    currentId?: bigint,
  ) {
    const requested = this.inventoryQuantities(lines);
    if (requested.size === 0) return;
    const source = await tx.purchaseInvoice.findFirst({
      where: {
        id: sourceInvoiceId,
        companyId,
        accountingDocument: { documentType: "PURCHASE_INVOICE", status: "POSTED" },
      },
      select: { lines: { select: { inventoryItemId: true, quantity: true } } },
    });
    if (!source) throw new PurchaseInvoiceError("INVALID_SOURCE_INVOICE");
    const available = this.inventoryQuantities(source.lines);
    const debitNotes = await tx.purchaseInvoice.findMany({
      where: {
        companyId,
        sourceInvoiceId,
        ...(currentId ? { id: { not: currentId } } : {}),
        accountingDocument: {
          documentType: "PURCHASE_DEBIT_NOTE",
          status: { in: ["DRAFT", "POSTED"] },
        },
      },
      select: { lines: { select: { inventoryItemId: true, quantity: true } } },
    });
    const alreadyDebited = this.inventoryQuantities(debitNotes.flatMap((note) => note.lines));
    for (const [itemId, quantity] of requested) {
      const sourceQuantity = available.get(itemId);
      if (!sourceQuantity || quantity.add(alreadyDebited.get(itemId) ?? 0).gt(sourceQuantity)) {
        throw new PurchaseInvoiceError("INVALID_SOURCE_INVOICE");
      }
    }
  }

  private inventoryQuantities(
    lines: Array<{ inventoryItemId?: bigint | null; quantity: Prisma.Decimal.Value }>,
  ) {
    const result = new Map<string, Prisma.Decimal>();
    for (const line of lines) {
      if (!line.inventoryItemId) continue;
      const key = line.inventoryItemId.toString();
      result.set(key, (result.get(key) ?? decimal(0)).add(line.quantity));
    }
    return result;
  }

  private async validAccount(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    const account = await tx.account.findFirst({ where: { id, companyId }, include: { accountType: true, _count: { select: { children: true } } } });
    if (!account || !account.isActive || !account.allowsPosting || account._count.children) throw new PurchaseInvoiceError("INVALID_ACCOUNT");
    return account;
  }

  private async lockDebitAccounts(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    debitAccountIds: readonly bigint[],
  ) {
    const accountIds = this.sortedUniqueAccountIds(debitAccountIds);
    for (const accountId of accountIds) {
      const locked = await this.accountReferences.lockPostingAccount(tx, companyId, accountId);
      if (!locked.eligible) throw new PurchaseInvoiceError("INVALID_ACCOUNT");
    }
    return accountIds;
  }

  private sortedUniqueAccountIds(accountIds: readonly bigint[]) {
    return [...new Set(accountIds.map(String))]
      .map(BigInt)
      .sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
  }

  private async replaceInventoryDebitAccount(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    purchaseInvoiceId: bigint,
    inventoryAccountId: bigint,
  ) {
    await tx.purchaseInvoiceLine.updateMany({
      where: {
        companyId,
        purchaseInvoiceId,
        inventoryItemId: { not: null },
      },
      data: { debitAccountId: inventoryAccountId },
    });
  }

  private replaceInventoryPostingAccount(
    inventoryAccountId: bigint,
    postingLines: PostingLinePlan[],
  ) {
    if (postingLines.every((line) => line.accountId === inventoryAccountId)) return false;
    for (const line of postingLines) line.accountId = inventoryAccountId;
    return true;
  }

  private async openPeriod(companyId: bigint, id: bigint) {
    const period = await this.prisma.fiscalPeriod.findFirst({ where: { id, companyId } });
    if (!period) throw new PurchaseInvoiceError("NOT_FOUND");
    if (period.status === "CLOSED") throw new PurchaseInvoiceError("PERIOD_CLOSED");
    return period;
  }

  private validDate(period: { startDate: Date; endDate: Date }, value: string) {
    const date = asDate(value);
    if (date < period.startDate || date > period.endDate) throw new PurchaseInvoiceError("DATE_OUTSIDE_PERIOD");
  }

  private async reserveInTransaction(tx: Prisma.TransactionClient, companyId: bigint, fiscalYearId: bigint, baseDocumentType: string, branchId: bigint) {
    const year = await tx.fiscalYear.findFirst({ where: { id: fiscalYearId, companyId } });
    if (!year) throw new PurchaseInvoiceError("NOT_FOUND");
    const code = baseDocumentType === "PURCHASE_DEBIT_NOTE" ? "PDN" : "PI";
    const { documentType, prefix } = await branchDocumentSequence(tx, companyId, branchId, baseDocumentType, `${code}-${year.startDate.getUTCFullYear()}-`);
    const sequence = await tx.documentSequence.upsert({ where: { fiscalYearId_documentType: { fiscalYearId, documentType } }, update: {}, create: { companyId, fiscalYearId, documentType, prefix } });
    await tx.$executeRaw`UPDATE document_sequences SET next_number=LAST_INSERT_ID(next_number + 1), updated_at=CURRENT_TIMESTAMP(3) WHERE id=${sequence.id}`;
    const rows = await tx.$queryRaw<Array<{ value: bigint }>>`SELECT LAST_INSERT_ID() AS value`;
    return `${prefix}${(rows[0]!.value - 1n).toString().padStart(sequence.padding, "0")}`;
  }

  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, id: bigint, details?: Prisma.InputJsonValue, entityType = "PURCHASE_INVOICE") {
    return appendAudit(tx, { data: { companyId: context.companyId, actorUserId: context.userId, action, entityType, entityId: id.toString(), ...(details ? { details } : {}) } });
  }

  private async applyStockMovement(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    invoice: PurchaseInvoiceStockSnapshot,
    sourceEvent: "POST" | "REVERSE",
    stockDate: string,
  ) {
    const inventoryLines = invoice.lines.flatMap((line) => line.inventoryItemId
      ? [{
          inventoryItemId: line.inventoryItemId,
          quantity: line.quantity.toFixed(6),
          baseNetAmount: money(line.netAmount.mul(invoice.exchangeRate)).toFixed(4),
        }]
      : []);
    if (inventoryLines.length === 0) return null;
    if (!invoice.warehouseId) throw new PurchaseInvoiceError("WAREHOUSE_REQUIRED");
    try {
      return await this.stock.applyInvoiceStockMovement(tx, {
        companyId: context.companyId,
        actorUserId: context.userId,
        invoiceId: invoice.id,
        sourceInvoiceId: invoice.sourceInvoiceId,
        documentType: invoice.accountingDocument.documentType as "PURCHASE_INVOICE" | "PURCHASE_DEBIT_NOTE",
        sourceEvent,
        documentNumber: invoice.accountingDocument.documentNumber,
        movementDate: stockDate,
        warehouseId: invoice.warehouseId,
        lines: inventoryLines,
      });
    } catch (error) {
      if (!(error instanceof InventoryMovementError)) throw error;
      if (error.reason === "INSUFFICIENT_STOCK") {
        throw new PurchaseInvoiceError("INSUFFICIENT_STOCK");
      }
      if (error.reason === "INVENTORY_VALUATION_REQUIRED") {
        throw new PurchaseInvoiceError("INVENTORY_VALUATION_REQUIRED");
      }
      if (["INSUFFICIENT_INVENTORY_VALUE", "INVENTORY_VALUE_MISMATCH"].includes(error.reason)) {
        throw new PurchaseInvoiceError("INVENTORY_VALUE_MISMATCH");
      }
      if (error.reason === "INVENTORY_ACCOUNTING_NOT_CONFIGURED") {
        throw new PurchaseInvoiceError("INVENTORY_ACCOUNTING_NOT_CONFIGURED");
      }
      if (["INVALID_WAREHOUSE", "WAREHOUSE_INACTIVE"].includes(error.reason)) {
        throw new PurchaseInvoiceError("INVALID_WAREHOUSE");
      }
      if (["INVALID_INVENTORY_ITEM", "ITEM_INACTIVE"].includes(error.reason)) {
        throw new PurchaseInvoiceError("INVALID_INVENTORY_ITEM");
      }
      if (error.reason === "INVALID_QUANTITY_PRECISION") {
        throw new PurchaseInvoiceError("INVALID_QUANTITY_PRECISION");
      }
      throw new PurchaseInvoiceError("INVALID_LINE");
    }
  }

  private async command(context: ActorContext, id: bigint, operation: string, key: string, fingerprint: string, execute: (tx: Prisma.TransactionClient, invoice: PurchaseInvoiceCommandRecord) => Promise<{ document: AccountingDocument; ids: string[] }>) {
    return this.commands.execute({
      context,
      operation,
      key,
      fingerprint,
      errors: {
        mismatch: () => new PurchaseInvoiceError("IDEMPOTENCY_MISMATCH"),
        inProgress: () => new PurchaseInvoiceError("IDEMPOTENCY_IN_PROGRESS"),
      },
    }, async (tx) => {
        const invoice = await tx.purchaseInvoice.findFirst({ where: { id, companyId: context.companyId, accountingDocument: await documentBranchScope(tx, context) }, include: purchaseInvoiceCommandInclude });
        if (!invoice) throw new PurchaseInvoiceError("NOT_FOUND");
        const result = await execute(tx, invoice);
        await this.audit(tx, context, operation, id);
        return { document: documentJson(result.document), generatedJournalEntryIds: result.ids, requestId: randomUUID() };
    });
  }

  private postingError(reason: PostingFailureReason) {
    if (reason === "UNBALANCED") return new PurchaseInvoiceError("INVALID_TOTAL");
    return new PurchaseInvoiceError(reason);
  }
}
