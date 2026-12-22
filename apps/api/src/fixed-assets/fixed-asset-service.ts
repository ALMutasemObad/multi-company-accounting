import { Prisma, type FixedAssetStatus, type PrismaClient } from "@prisma/client";
import type { AccountingAccountQueryPort } from "../accounts/account-query-port.js";
import type { AccountReferenceLockPort } from "../accounts/account-reference-lock-port.js";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import {
  assertBranchAccess,
  BranchReferenceError,
  resolveActiveBranch,
  userBranchScope,
} from "../branches/branch-reference.js";
import type { ActorContext } from "../platform/actor-context.js";
import { reserveMasterDataCode } from "../platform/master-data-code-service.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";

// ADR-037: the light fixed-asset register. Categories map assets to ledger
// accounts; asset cards say what the company owns, in which branch, where and
// with whom. This module never writes the ledger: depreciation (ADR-046) and
// disposal (ADR-047) post through the PostingEngine, and a card made from a
// posted purchase invoice line (ADR-048) needs no journal of its own.

export type FixedAssetErrorReason =
  | "NOT_FOUND"
  | "CODE_EXISTS"
  | "VERSION_CONFLICT"
  | "DUPLICATE_SERIAL"
  | "INVALID_ACCOUNT"
  | "CATEGORY_NOT_FOUND"
  | "CATEGORY_INACTIVE"
  | "CATEGORY_IN_USE"
  | "BRANCH_NOT_FOUND"
  | "BRANCH_INACTIVE"
  | "BRANCH_ACCESS_DENIED"
  | "ASSET_VOIDED"
  | "INVALID_ACQUISITION_DATE"
  // ADR-046: depreciation.
  | "INVALID_DEPRECIATION_VALUES"
  | "DEPRECIATION_POSTED"
  | "DEPRECIATION_MONTH_ACTIVE"
  | "DEPRECIATION_MONTH_ORDER"
  | "DEPRECIATION_NOT_LATEST"
  | "NOTHING_TO_DEPRECIATE"
  | "INVALID_STATE"
  | "PERIOD_CLOSED"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS"
  // ADR-047: disposal and sale.
  | "ASSET_DISPOSED"
  | "INVALID_DISPOSAL"
  | "DISPOSAL_ACTIVE"
  | "DISPOSAL_NOT_APPROVED"
  | "DISPOSAL_CHANGED"
  | "DISPOSAL_IN_DEPRECIATION_DRAFT"
  // ADR-048: acquisition from a posted purchase invoice line.
  | "PURCHASE_LINE_NOT_FOUND"
  | "PURCHASE_LINE_NOT_POSTED"
  | "PURCHASE_LINE_IS_STOCK"
  | "CATEGORY_ACCOUNT_MISMATCH"
  | "LINE_ALREADY_CAPITALIZED"
  | "INVALID_SPLIT"
  // ADR-064: fixed-asset movements.
  | "INVALID_MOVEMENT"
  | "INVALID_MOVEMENT_DATE"
  // ADR-065: fixed-asset maintenance.
  | "MAINTENANCE_ALREADY_OPEN"
  | "MAINTENANCE_NOT_OPEN"
  | "MAINTENANCE_OPEN"
  | "INVALID_MAINTENANCE_DATE"
  // ADR-038: fixed-asset counts.
  | "COUNT_NOT_OPEN"
  | "COUNT_ALREADY_OPEN"
  | "ASSET_NOT_FOUND"
  | "SERIAL_REGISTERED"
  | "LINE_NOT_FOUND";

export class FixedAssetError extends Error {
  constructor(public readonly reason: FixedAssetErrorReason) {
    super(reason);
  }
}

export type FixedAssetCategoryInput = {
  nameAr: string;
  nameEn?: string | null | undefined;
  assetAccountId: bigint;
  accumulatedDepreciationAccountId?: bigint | null | undefined;
  depreciationExpenseAccountId?: bigint | null | undefined;
  usefulLifeMonths?: number | null | undefined;
};

export type FixedAssetCategoryUpdate = {
  version: number;
  nameAr?: string | undefined;
  nameEn?: string | null | undefined;
  assetAccountId?: bigint | undefined;
  accumulatedDepreciationAccountId?: bigint | null | undefined;
  depreciationExpenseAccountId?: bigint | null | undefined;
  usefulLifeMonths?: number | null | undefined;
  isActive?: boolean | undefined;
};

export type FixedAssetInput = {
  categoryId: bigint;
  branchId?: bigint | null | undefined;
  nameAr: string;
  nameEn?: string | null | undefined;
  description?: string | null | undefined;
  serialNumber?: string | null | undefined;
  acquisitionDate: string;
  acquisitionCost: string;
  location?: string | null | undefined;
  custodianName?: string | null | undefined;
  status?: ActiveFixedAssetStatus | undefined;
} & FixedAssetDepreciationFields & FixedAssetCoverFields;

/** ADR-103: warranty and insurance cover on the card; every field is optional. */
export type FixedAssetCoverFields = {
  warrantyEndDate?: string | null | undefined;
  insurerName?: string | null | undefined;
  insurancePolicyNumber?: string | null | undefined;
  insuranceEndDate?: string | null | undefined;
};

/** ADR-046: the asset's own depreciation figures; each falls back to a default. */
export type FixedAssetDepreciationFields = {
  depreciationStartDate?: string | null | undefined;
  usefulLifeMonths?: number | null | undefined;
  residualValue?: string | undefined;
  openingAccumulatedDepreciation?: string | undefined;
};

// ADR-064: branch, location and custodian change only through a recorded
// movement, so the card update does not carry them.
export type FixedAssetUpdate = {
  version: number;
  categoryId?: bigint | undefined;
  nameAr?: string | undefined;
  nameEn?: string | null | undefined;
  description?: string | null | undefined;
  serialNumber?: string | null | undefined;
  acquisitionDate?: string | undefined;
  acquisitionCost?: string | undefined;
  status?: ActiveFixedAssetStatus | undefined;
} & FixedAssetDepreciationFields & FixedAssetCoverFields;

export type ActiveFixedAssetStatus = Exclude<FixedAssetStatus, "VOIDED" | "DISPOSED">;

type AccountRole = "ASSET" | "ACCUMULATED_DEPRECIATION" | "DEPRECIATION_EXPENSE";

const requiredClass: Record<AccountRole, string> = {
  ASSET: "ASSET",
  ACCUMULATED_DEPRECIATION: "ASSET",
  DEPRECIATION_EXPENSE: "EXPENSE",
};

const accountSummary = { select: { id: true, code: true, nameAr: true, nameEn: true } } as const;
const categoryInclude = {
  assetAccount: accountSummary,
  accumulatedDepreciationAccount: accountSummary,
  depreciationExpenseAccount: accountSummary,
} satisfies Prisma.FixedAssetCategoryInclude;

export const assetInclude = {
  branch: { select: { id: true, code: true, nameAr: true, nameEn: true } },
  category: { select: { id: true, code: true, nameAr: true, nameEn: true } },
  purchaseInvoiceLine: {
    select: {
      id: true,
      lineNumber: true,
      purchaseInvoice: { select: { id: true, accountingDocument: { select: { documentNumber: true } } } },
    },
  },
} satisfies Prisma.FixedAssetInclude;

type CategoryRow = Prisma.FixedAssetCategoryGetPayload<{ include: typeof categoryInclude }>;
type AssetRow = Prisma.FixedAssetGetPayload<{ include: typeof assetInclude }>;

export const nullableTrimmed = (value: string | null | undefined) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return value.trim() || null;
};

const isUniqueConflict = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

const mentionsSerial = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError
  && JSON.stringify(error.meta ?? {}).includes("serial");

const dateOnly = (value: Date) => value.toISOString().slice(0, 10);

/**
 * An acquisition date may not be later than today anywhere in the world: the
 * register is filled from what the company already owns. Fourteen hours ahead
 * of UTC covers every company time zone without reading it.
 */
export function acquisitionDateIsAllowed(value: string, now = new Date()) {
  const latest = dateOnly(new Date(now.getTime() + 14 * 60 * 60 * 1000));
  return value >= "1900-01-01" && value <= latest;
}

export function toDate(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}

export class FixedAssetService {
  private readonly transactions: TransactionExecutor;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly accountLocks: AccountReferenceLockPort,
    private readonly accounts: AccountingAccountQueryPort,
  ) {
    this.transactions = new TransactionExecutor(prisma);
  }

  // ---------------------------------------------------------------- categories

  listCategories(
    context: ActorContext,
    input: { page: number; pageSize: number; search?: string | undefined; active?: boolean | undefined },
  ) {
    const where: Prisma.FixedAssetCategoryWhereInput = {
      companyId: context.companyId,
      ...(input.active === undefined ? {} : { isActive: input.active }),
      ...(input.search
        ? {
            OR: [
              { code: { contains: input.search } },
              { nameAr: { contains: input.search } },
              { nameEn: { contains: input.search } },
            ],
          }
        : {}),
    };
    return this.prisma.$transaction(async (tx) => ({
      data: await tx.fixedAssetCategory.findMany({
        where,
        include: categoryInclude,
        orderBy: { code: "asc" },
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      total: await tx.fixedAssetCategory.count({ where }),
    }));
  }

  async getCategory(context: ActorContext, id: bigint) {
    const value = await this.prisma.fixedAssetCategory.findFirst({
      where: { id, companyId: context.companyId },
      include: categoryInclude,
    });
    if (!value) throw new FixedAssetError("NOT_FOUND");
    return value;
  }

  async createCategory(context: ActorContext, input: FixedAssetCategoryInput) {
    const accounts = {
      assetAccountId: input.assetAccountId,
      accumulatedDepreciationAccountId: input.accumulatedDepreciationAccountId ?? null,
      depreciationExpenseAccountId: input.depreciationExpenseAccountId ?? null,
    };
    try {
      return await this.transactions.execute(
        { operation: "CREATE_FIXED_ASSET_CATEGORY", companyId: context.companyId },
        async (tx) => {
          await this.lockAccounts(tx, context.companyId, accounts);
          const code = await reserveMasterDataCode(tx, context.companyId, "FIXED_ASSET_CATEGORY");
          const value = await tx.fixedAssetCategory.create({
            data: {
              companyId: context.companyId,
              code,
              nameAr: input.nameAr.trim(),
              nameEn: nullableTrimmed(input.nameEn) ?? null,
              ...accounts,
              usefulLifeMonths: input.usefulLifeMonths ?? null,
            },
            include: categoryInclude,
          });
          await this.audit(tx, context, "FIXED_ASSET_CATEGORY_CREATED", "FIXED_ASSET_CATEGORY", value.id);
          return value;
        },
      );
    } catch (error) {
      if (isUniqueConflict(error)) throw new FixedAssetError("CODE_EXISTS");
      throw error;
    }
  }

  updateCategory(context: ActorContext, id: bigint, input: FixedAssetCategoryUpdate) {
    return this.transactions.execute(
      { operation: "UPDATE_FIXED_ASSET_CATEGORY", companyId: context.companyId },
      async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM fixed_asset_categories
          WHERE id = ${id} AND company_id = ${context.companyId}
          FOR UPDATE
        `;
        const current = await tx.fixedAssetCategory.findFirst({ where: { id, companyId: context.companyId } });
        if (!current) throw new FixedAssetError("NOT_FOUND");
        if (current.version !== input.version) throw new FixedAssetError("VERSION_CONFLICT");

        const accounts = {
          assetAccountId: input.assetAccountId ?? current.assetAccountId,
          accumulatedDepreciationAccountId: input.accumulatedDepreciationAccountId === undefined
            ? current.accumulatedDepreciationAccountId
            : input.accumulatedDepreciationAccountId,
          depreciationExpenseAccountId: input.depreciationExpenseAccountId === undefined
            ? current.depreciationExpenseAccountId
            : input.depreciationExpenseAccountId,
        };
        const accountsChanged = accounts.assetAccountId !== current.assetAccountId
          || accounts.accumulatedDepreciationAccountId !== current.accumulatedDepreciationAccountId
          || accounts.depreciationExpenseAccountId !== current.depreciationExpenseAccountId;
        if (accounts.assetAccountId !== current.assetAccountId) {
          // The register and the ledger are reconciled per asset account, so a
          // category that already holds assets keeps its asset account.
          const holdsAssets = await tx.fixedAsset.findFirst({
            where: { companyId: context.companyId, categoryId: id },
            select: { id: true },
          });
          if (holdsAssets) throw new FixedAssetError("CATEGORY_IN_USE");
        }
        if (accountsChanged) await this.lockAccounts(tx, context.companyId, accounts);

        const changed = await tx.fixedAssetCategory.updateMany({
          where: { id, companyId: context.companyId, version: input.version },
          data: {
            ...(input.nameAr === undefined ? {} : { nameAr: input.nameAr.trim() }),
            ...(input.nameEn === undefined ? {} : { nameEn: nullableTrimmed(input.nameEn) ?? null }),
            ...(accountsChanged ? accounts : {}),
            ...(input.usefulLifeMonths === undefined ? {} : { usefulLifeMonths: input.usefulLifeMonths }),
            ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
            version: { increment: 1 },
          },
        });
        if (changed.count !== 1) throw new FixedAssetError("VERSION_CONFLICT");
        const value = await tx.fixedAssetCategory.findFirstOrThrow({
          where: { id, companyId: context.companyId },
          include: categoryInclude,
        });
        await this.audit(tx, context, "FIXED_ASSET_CATEGORY_UPDATED", "FIXED_ASSET_CATEGORY", id, {
          fromVersion: input.version,
          toVersion: value.version,
          changes: changesBetween(categoryFacts(current), categoryFacts(value)),
        });
        return value;
      },
    );
  }

  // -------------------------------------------------------------------- assets

  async list(
    context: ActorContext,
    input: {
      page: number;
      pageSize: number;
      search?: string | undefined;
      branchId?: bigint | undefined;
      categoryId?: bigint | undefined;
      status?: FixedAssetStatus | undefined;
    },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const where = assetListWhere(
        context.companyId,
        await userBranchScope(tx, context.companyId, context.userId),
        input,
      );
      return {
        data: await tx.fixedAsset.findMany({
          where,
          include: assetInclude,
          orderBy: { code: "asc" },
          skip: (input.page - 1) * input.pageSize,
          take: input.pageSize,
        }),
        total: await tx.fixedAsset.count({ where }),
      };
    });
  }

  async get(context: ActorContext, id: bigint) {
    return this.prisma.$transaction(async (tx) => {
      const value = await tx.fixedAsset.findFirst({
        where: { id, companyId: context.companyId },
        include: assetInclude,
      });
      if (!value) throw new FixedAssetError("NOT_FOUND");
      await branchAccess(tx, context, value.branchId);
      return value;
    });
  }

  async create(context: ActorContext, input: FixedAssetInput) {
    if (!acquisitionDateIsAllowed(input.acquisitionDate)) throw new FixedAssetError("INVALID_ACQUISITION_DATE");
    const depreciation = depreciationData(input);
    assertDepreciationValues({
      acquisitionCost: new Prisma.Decimal(input.acquisitionCost),
      residualValue: depreciation.residualValue ?? new Prisma.Decimal(0),
      openingAccumulatedDepreciation: depreciation.openingAccumulatedDepreciation ?? new Prisma.Decimal(0),
    });
    const serialNumber = nullableTrimmed(input.serialNumber) ?? null;
    try {
      return await this.transactions.execute(
        { operation: "CREATE_FIXED_ASSET", companyId: context.companyId },
        async (tx) => {
          const branchId = await assetBranch(tx, context, input.branchId);
          await this.activeCategory(tx, context.companyId, input.categoryId);
          if (serialNumber) await this.assertSerialFree(tx, context.companyId, serialNumber, null);
          const code = await reserveMasterDataCode(tx, context.companyId, "FIXED_ASSET");
          const value = await tx.fixedAsset.create({
            data: {
              companyId: context.companyId,
              branchId,
              categoryId: input.categoryId,
              code,
              nameAr: input.nameAr.trim(),
              nameEn: nullableTrimmed(input.nameEn) ?? null,
              description: nullableTrimmed(input.description) ?? null,
              serialNumber,
              acquisitionDate: toDate(input.acquisitionDate),
              acquisitionCost: new Prisma.Decimal(input.acquisitionCost),
              ...depreciation,
              location: nullableTrimmed(input.location) ?? null,
              custodianName: nullableTrimmed(input.custodianName) ?? null,
              ...coverData(input),
              status: input.status ?? "IN_USE",
            },
            include: assetInclude,
          });
          await this.audit(tx, context, "FIXED_ASSET_CREATED", "FIXED_ASSET", value.id, {
            branchId: branchId.toString(),
            categoryId: input.categoryId.toString(),
            acquisitionCost: value.acquisitionCost.toFixed(4),
          });
          return value;
        },
      );
    } catch (error) {
      if (isUniqueConflict(error)) throw new FixedAssetError(mentionsSerial(error) ? "DUPLICATE_SERIAL" : "CODE_EXISTS");
      throw error;
    }
  }

  async update(context: ActorContext, id: bigint, input: FixedAssetUpdate) {
    if (input.acquisitionDate !== undefined && !acquisitionDateIsAllowed(input.acquisitionDate)) {
      throw new FixedAssetError("INVALID_ACQUISITION_DATE");
    }
    const depreciation = depreciationData(input);
    try {
      return await this.transactions.execute(
        { operation: "UPDATE_FIXED_ASSET", companyId: context.companyId },
        async (tx) => {
          const current = await this.lockedAsset(tx, context, id, input.version);
          // ADR-065: while a maintenance record is open the status belongs
          // to it; returning or cancelling restores the previous status.
          if (input.status !== undefined && input.status !== current.status) {
            await assertNoOpenMaintenance(tx, context.companyId, id);
          }
          const categoryId = input.categoryId ?? current.categoryId;
          if (categoryId !== current.categoryId) await this.activeCategory(tx, context.companyId, categoryId);
          const serialNumber = nullableTrimmed(input.serialNumber);
          if (serialNumber) await this.assertSerialFree(tx, context.companyId, serialNumber, id);
          assertDepreciationValues({
            acquisitionCost: input.acquisitionCost === undefined ? current.acquisitionCost : new Prisma.Decimal(input.acquisitionCost),
            residualValue: depreciation.residualValue ?? current.residualValue,
            openingAccumulatedDepreciation: depreciation.openingAccumulatedDepreciation ?? current.openingAccumulatedDepreciation,
          });

          const changed = await tx.fixedAsset.updateMany({
            where: { id, companyId: context.companyId, version: input.version, status: { notIn: ["VOIDED", "DISPOSED"] } },
            data: {
              categoryId,
              ...(input.nameAr === undefined ? {} : { nameAr: input.nameAr.trim() }),
              ...(input.nameEn === undefined ? {} : { nameEn: nullableTrimmed(input.nameEn) ?? null }),
              ...(input.description === undefined ? {} : { description: nullableTrimmed(input.description) ?? null }),
              ...(serialNumber === undefined ? {} : { serialNumber }),
              ...(input.acquisitionDate === undefined ? {} : { acquisitionDate: toDate(input.acquisitionDate) }),
              ...(input.acquisitionCost === undefined ? {} : { acquisitionCost: new Prisma.Decimal(input.acquisitionCost) }),
              ...depreciation,

              ...coverData(input),
              ...(input.status === undefined ? {} : { status: input.status }),
              version: { increment: 1 },
            },
          });
          if (changed.count !== 1) throw new FixedAssetError("VERSION_CONFLICT");
          const value = await tx.fixedAsset.findFirstOrThrow({
            where: { id, companyId: context.companyId },
            include: assetInclude,
          });
          // ADR-064: a change of branch, location or custodian is a recorded
          // movement, never a card edit.
          await this.audit(tx, context, "FIXED_ASSET_UPDATED", "FIXED_ASSET", id, {
            fromVersion: input.version,
            toVersion: value.version,
            changes: changesBetween(assetFacts(current), assetFacts(value)),
          });
          return value;
        },
      );
    } catch (error) {
      if (isUniqueConflict(error) && mentionsSerial(error)) throw new FixedAssetError("DUPLICATE_SERIAL");
      throw error;
    }
  }

  /** Takes a card entered by mistake out of the register; it stays for the audit trail. */
  void(context: ActorContext, id: bigint, input: { version: number; reason: string }) {
    return this.transactions.execute(
      { operation: "VOID_FIXED_ASSET", companyId: context.companyId },
      async (tx) => {
        await this.lockedAsset(tx, context, id, input.version);
        // ADR-065: a card out for maintenance is returned or cancelled first.
        await assertNoOpenMaintenance(tx, context.companyId, id);
        // ADR-046: a card with live depreciation is disposed of, not voided.
        const live = await tx.fixedAssetDepreciationLine.count({
          where: {
            companyId: context.companyId,
            fixedAssetId: id,
            run: { accountingDocument: { status: { in: ["DRAFT", "POSTED"] } } },
          },
        });
        if (live > 0) throw new FixedAssetError("DEPRECIATION_POSTED");
        const changed = await tx.fixedAsset.updateMany({
          where: { id, companyId: context.companyId, version: input.version, status: { notIn: ["VOIDED", "DISPOSED"] } },
          // ADR-048: a voided card frees its purchase line unit to be carded again.
          data: { status: "VOIDED", voidReason: input.reason.trim(), activePurchaseInvoiceLineId: null, version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new FixedAssetError("VERSION_CONFLICT");
        const value = await tx.fixedAsset.findFirstOrThrow({
          where: { id, companyId: context.companyId },
          include: assetInclude,
        });
        await this.audit(tx, context, "FIXED_ASSET_VOIDED", "FIXED_ASSET", id, {
          reason: input.reason.trim(),
          fromVersion: input.version,
          toVersion: value.version,
        });
        return value;
      },
    );
  }

  static categoryJson(value: CategoryRow) {
    const account = (row: CategoryRow["assetAccount"] | null) => row
      ? { id: row.id.toString(), code: row.code, nameAr: row.nameAr, nameEn: row.nameEn }
      : null;
    return {
      id: value.id.toString(),
      code: value.code,
      nameAr: value.nameAr,
      nameEn: value.nameEn,
      assetAccount: account(value.assetAccount),
      accumulatedDepreciationAccount: account(value.accumulatedDepreciationAccount),
      depreciationExpenseAccount: account(value.depreciationExpenseAccount),
      usefulLifeMonths: value.usefulLifeMonths,
      isActive: value.isActive,
      version: value.version,
    };
  }

  static json(value: AssetRow) {
    const reference = (row: { id: bigint; code: string; nameAr: string; nameEn: string | null }) => ({
      id: row.id.toString(),
      code: row.code,
      nameAr: row.nameAr,
      nameEn: row.nameEn,
    });
    return {
      id: value.id.toString(),
      code: value.code,
      branch: reference(value.branch),
      category: reference(value.category),
      nameAr: value.nameAr,
      nameEn: value.nameEn,
      description: value.description,
      serialNumber: value.serialNumber,
      acquisitionDate: dateOnly(value.acquisitionDate),
      acquisitionCost: value.acquisitionCost.toFixed(4),
      depreciationStartDate: value.depreciationStartDate ? dateOnly(value.depreciationStartDate) : null,
      usefulLifeMonths: value.usefulLifeMonths,
      residualValue: value.residualValue.toFixed(4),
      openingAccumulatedDepreciation: value.openingAccumulatedDepreciation.toFixed(4),
      location: value.location,
      custodianName: value.custodianName,
      warrantyEndDate: value.warrantyEndDate ? dateOnly(value.warrantyEndDate) : null,
      insurerName: value.insurerName,
      insurancePolicyNumber: value.insurancePolicyNumber,
      insuranceEndDate: value.insuranceEndDate ? dateOnly(value.insuranceEndDate) : null,
      status: value.status,
      voidReason: value.voidReason,
      acquisitionSource: value.purchaseInvoiceLine
        ? {
            purchaseInvoiceId: value.purchaseInvoiceLine.purchaseInvoice.id.toString(),
            documentNumber: value.purchaseInvoiceLine.purchaseInvoice.accountingDocument.documentNumber,
            purchaseInvoiceLineId: value.purchaseInvoiceLine.id.toString(),
            lineNumber: value.purchaseInvoiceLine.lineNumber,
            unitNumber: value.acquisitionUnitNumber ?? 1,
            unitCount: value.acquisitionUnitCount ?? 1,
          }
        : null,
      version: value.version,
    };
  }

  // ------------------------------------------------------------------- helpers

  private async lockedAsset(tx: Prisma.TransactionClient, context: ActorContext, id: bigint, version: number) {
    await tx.$queryRaw`
      SELECT id FROM fixed_assets
      WHERE id = ${id} AND company_id = ${context.companyId}
      FOR UPDATE
    `;
    const current = await tx.fixedAsset.findFirst({ where: { id, companyId: context.companyId } });
    if (!current) throw new FixedAssetError("NOT_FOUND");
    await branchAccess(tx, context, current.branchId);
    if (current.status === "VOIDED") throw new FixedAssetError("ASSET_VOIDED");
    // ADR-047: a disposed asset's card no longer changes; reversing the disposal reopens it.
    if (current.status === "DISPOSED") throw new FixedAssetError("ASSET_DISPOSED");
    if (current.version !== version) throw new FixedAssetError("VERSION_CONFLICT");
    return current;
  }

  private async activeCategory(tx: Prisma.TransactionClient, companyId: bigint, categoryId: bigint) {
    const category = await tx.fixedAssetCategory.findFirst({
      where: { id: categoryId, companyId },
      select: { id: true, isActive: true },
    });
    if (!category) throw new FixedAssetError("CATEGORY_NOT_FOUND");
    if (!category.isActive) throw new FixedAssetError("CATEGORY_INACTIVE");
  }

  /** ADR-037: one manufacturer serial per company, so a duplicate card is caught at entry. */
  private async assertSerialFree(tx: Prisma.TransactionClient, companyId: bigint, serialNumber: string, exceptId: bigint | null) {
    const taken = await tx.fixedAsset.findFirst({
      where: { companyId, serialNumber, ...(exceptId === null ? {} : { id: { not: exceptId } }) },
      select: { id: true },
    });
    if (taken) throw new FixedAssetError("DUPLICATE_SERIAL");
  }

  /**
   * Locks each account in id order (the fixed lock order), then checks it can
   * take postings and has the class its role needs.
   */
  private async lockAccounts(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    accounts: {
      assetAccountId: bigint;
      accumulatedDepreciationAccountId: bigint | null;
      depreciationExpenseAccountId: bigint | null;
    },
  ) {
    const roles: Array<[AccountRole, bigint]> = [["ASSET", accounts.assetAccountId]];
    if (accounts.accumulatedDepreciationAccountId !== null) {
      if (accounts.accumulatedDepreciationAccountId === accounts.assetAccountId) throw new FixedAssetError("INVALID_ACCOUNT");
      roles.push(["ACCUMULATED_DEPRECIATION", accounts.accumulatedDepreciationAccountId]);
    }
    if (accounts.depreciationExpenseAccountId !== null) {
      roles.push(["DEPRECIATION_EXPENSE", accounts.depreciationExpenseAccountId]);
    }
    const ids = [...new Set(roles.map(([, id]) => id))].sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
    for (const id of ids) {
      const locked = await this.accountLocks.lockPostingAccount(tx, companyId, id);
      if (!locked.eligible) throw new FixedAssetError("INVALID_ACCOUNT");
    }
    for (const [role, id] of roles) {
      const account = await this.accounts.findById(tx, companyId, id);
      if (!account || account.accountClass !== requiredClass[role]) throw new FixedAssetError("INVALID_ACCOUNT");
    }
  }

  private audit(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    action: string,
    entityType: "FIXED_ASSET" | "FIXED_ASSET_CATEGORY",
    id: bigint,
    details?: Prisma.InputJsonValue,
  ) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType,
        entityId: id.toString(),
        ...(details ? { details } : {}),
      },
    });
  }
}

export type FixedAssetListFilter = {
  search?: string | undefined;
  branchId?: bigint | undefined;
  categoryId?: bigint | undefined;
  status?: FixedAssetStatus | undefined;
};

/** The asset list's filter within the user's branch scope (null = all branches). Labels reuse it. */
export function assetListWhere(
  companyId: bigint,
  scope: bigint[] | null,
  input: FixedAssetListFilter,
): Prisma.FixedAssetWhereInput {
  const branchFilter = scope === null
    ? (input.branchId === undefined ? {} : { branchId: input.branchId })
    : { branchId: { in: input.branchId === undefined ? scope : scope.filter((id) => id === input.branchId) } };
  return {
    companyId,
    ...branchFilter,
    ...(input.categoryId === undefined ? {} : { categoryId: input.categoryId }),
    ...(input.status === undefined ? {} : { status: input.status }),
    ...(input.search
      ? {
          OR: [
            { code: { contains: input.search } },
            { nameAr: { contains: input.search } },
            { nameEn: { contains: input.search } },
            { serialNumber: { contains: input.search } },
            { location: { contains: input.search } },
            { custodianName: { contains: input.search } },
          ],
        }
      : {}),
  };
}

// ADR-035: branch problems surface as fixed-asset business-rule violations.
export async function assetBranch(tx: Prisma.TransactionClient, context: ActorContext, branchId: bigint | null | undefined) {
  try {
    const resolved = await resolveActiveBranch(tx, context.companyId, branchId);
    await assertBranchAccess(tx, context.companyId, context.userId, resolved);
    return resolved;
  } catch (error) {
    if (error instanceof BranchReferenceError) throw new FixedAssetError(error.reason);
    throw error;
  }
}

export async function branchAccess(tx: Prisma.TransactionClient, context: ActorContext, branchId: bigint) {
  try {
    await assertBranchAccess(tx, context.companyId, context.userId, branchId);
  } catch (error) {
    if (error instanceof BranchReferenceError) throw new FixedAssetError(error.reason);
    throw error;
  }
}

/**
 * ADR-065: the status hook; one open maintenance record owns the card's
 * status, so a status change, a void and a disposal (ADR-047) all wait for
 * the return or the cancellation.
 */
export async function assertNoOpenMaintenance(tx: Prisma.TransactionClient, companyId: bigint, assetId: bigint) {
  const open = await tx.fixedAssetMaintenanceRecord.count({
    where: { companyId, activeFixedAssetId: assetId },
  });
  if (open > 0) throw new FixedAssetError("MAINTENANCE_OPEN");
}

type Facts = Record<string, string | number | boolean | null>;

function categoryFacts(value: {
  nameAr: string;
  nameEn: string | null;
  assetAccountId: bigint;
  accumulatedDepreciationAccountId: bigint | null;
  depreciationExpenseAccountId: bigint | null;
  usefulLifeMonths: number | null;
  isActive: boolean;
}): Facts {
  return {
    nameAr: value.nameAr,
    nameEn: value.nameEn,
    assetAccountId: value.assetAccountId.toString(),
    accumulatedDepreciationAccountId: value.accumulatedDepreciationAccountId?.toString() ?? null,
    depreciationExpenseAccountId: value.depreciationExpenseAccountId?.toString() ?? null,
    usefulLifeMonths: value.usefulLifeMonths,
    isActive: value.isActive,
  };
}

function assetFacts(value: {
  branchId: bigint;
  categoryId: bigint;
  nameAr: string;
  nameEn: string | null;
  description: string | null;
  serialNumber: string | null;
  acquisitionDate: Date;
  acquisitionCost: Prisma.Decimal;
  depreciationStartDate: Date | null;
  usefulLifeMonths: number | null;
  residualValue: Prisma.Decimal;
  openingAccumulatedDepreciation: Prisma.Decimal;
  location: string | null;
  custodianName: string | null;
  warrantyEndDate: Date | null;
  insurerName: string | null;
  insurancePolicyNumber: string | null;
  insuranceEndDate: Date | null;
  status: FixedAssetStatus;
}): Facts {
  return {
    branchId: value.branchId.toString(),
    categoryId: value.categoryId.toString(),
    nameAr: value.nameAr,
    nameEn: value.nameEn,
    description: value.description,
    serialNumber: value.serialNumber,
    acquisitionDate: dateOnly(value.acquisitionDate),
    acquisitionCost: value.acquisitionCost.toFixed(4),
    depreciationStartDate: value.depreciationStartDate ? dateOnly(value.depreciationStartDate) : null,
    usefulLifeMonths: value.usefulLifeMonths,
    residualValue: value.residualValue.toFixed(4),
    openingAccumulatedDepreciation: value.openingAccumulatedDepreciation.toFixed(4),
    location: value.location,
    custodianName: value.custodianName,
    warrantyEndDate: value.warrantyEndDate ? dateOnly(value.warrantyEndDate) : null,
    insurerName: value.insurerName,
    insurancePolicyNumber: value.insurancePolicyNumber,
    insuranceEndDate: value.insuranceEndDate ? dateOnly(value.insuranceEndDate) : null,
    status: value.status,
  };
}

/** ADR-103: the cover fields a create or update writes; undefined keeps the stored value. */
export function coverData(input: FixedAssetCoverFields) {
  return {
    ...(input.warrantyEndDate === undefined
      ? {}
      : { warrantyEndDate: input.warrantyEndDate === null ? null : toDate(input.warrantyEndDate) }),
    ...(input.insurerName === undefined ? {} : { insurerName: nullableTrimmed(input.insurerName) ?? null }),
    ...(input.insurancePolicyNumber === undefined
      ? {}
      : { insurancePolicyNumber: nullableTrimmed(input.insurancePolicyNumber) ?? null }),
    ...(input.insuranceEndDate === undefined
      ? {}
      : { insuranceEndDate: input.insuranceEndDate === null ? null : toDate(input.insuranceEndDate) }),
  };
}

/** ADR-046: the depreciation figures a create or update writes; undefined keeps the stored value. */
export function depreciationData(input: FixedAssetDepreciationFields) {
  // The asset may go into use after it is bought, so a later start is allowed.
  if (input.depreciationStartDate != null && input.depreciationStartDate < "1900-01-01") {
    throw new FixedAssetError("INVALID_DEPRECIATION_VALUES");
  }
  if (input.usefulLifeMonths != null && (!Number.isInteger(input.usefulLifeMonths) || input.usefulLifeMonths <= 0)) {
    throw new FixedAssetError("INVALID_DEPRECIATION_VALUES");
  }
  return {
    ...(input.depreciationStartDate === undefined
      ? {}
      : { depreciationStartDate: input.depreciationStartDate === null ? null : toDate(input.depreciationStartDate) }),
    ...(input.usefulLifeMonths === undefined ? {} : { usefulLifeMonths: input.usefulLifeMonths }),
    ...(input.residualValue === undefined ? {} : { residualValue: new Prisma.Decimal(input.residualValue) }),
    ...(input.openingAccumulatedDepreciation === undefined
      ? {}
      : { openingAccumulatedDepreciation: new Prisma.Decimal(input.openingAccumulatedDepreciation) }),
  };
}

export function assertDepreciationValues(value: {
  acquisitionCost: Prisma.Decimal;
  residualValue: Prisma.Decimal;
  openingAccumulatedDepreciation: Prisma.Decimal;
}) {
  if (
    value.residualValue.lt(0)
    || value.openingAccumulatedDepreciation.lt(0)
    || value.residualValue.gt(value.acquisitionCost)
    || value.openingAccumulatedDepreciation.gt(value.acquisitionCost.minus(value.residualValue))
  ) {
    throw new FixedAssetError("INVALID_DEPRECIATION_VALUES");
  }
}

/** The fields that changed, with their old and new values, for the audit trail. */
export function changesBetween(before: Facts, after: Facts) {
  const changes: Record<string, { from: string | number | boolean | null; to: string | number | boolean | null }> = {};
  for (const key of Object.keys(after)) {
    if (before[key] !== after[key]) changes[key] = { from: before[key] ?? null, to: after[key] ?? null };
  }
  return changes;
}
