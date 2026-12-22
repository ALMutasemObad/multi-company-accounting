import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { ensureHeadOfficeBranch, userBranchScope } from "../branches/branch-reference.js";
import type { ActorContext } from "../platform/actor-context.js";
import { reserveMasterDataCode } from "../platform/master-data-code-service.js";
import {
  decodeTabularImportFile,
  readTabularImportMatrix,
  TabularImportFileError,
  type TabularImportFormat,
} from "../platform/tabular-import-file.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { acquisitionDateIsAllowed, assertDepreciationValues, type ActiveFixedAssetStatus } from "./fixed-asset-service.js";

// ADR-040: the opening fixed-asset register from a file. The user previews the
// file, sees every row's problem with its spreadsheet row number, and commits
// the exact file they previewed. Cards only: like the rest of the register
// (ADR-037) the import never writes the ledger, so opening balances stay with
// the opening journal entry. The four depreciation columns are the card fields
// of ADR-046; opening accumulated depreciation is recorded, never posted.

export type FixedAssetImportInput = {
  contentBase64: string;
  sourceFormat: TabularImportFormat;
};

export type FixedAssetImportRowError = { row: number; column: string; code: string };

export class FixedAssetImportError extends Error {
  constructor(public readonly reason: string, public readonly errors: FixedAssetImportRowError[] = []) {
    super(reason);
  }
}

export const MAX_FIXED_ASSET_IMPORT_ROWS = 500;

export const FIXED_ASSET_IMPORT_HEADERS = [
  "source_key",
  "name_ar",
  "name_en",
  "description",
  "category_code",
  "branch_code",
  "serial_number",
  "acquisition_date",
  "acquisition_cost",
  "location",
  "custodian_name",
  "status",
  "depreciation_start_date",
  "useful_life_months",
  "residual_value",
  "opening_accumulated_depreciation",
] as const;

const REQUIRED = ["source_key", "name_ar", "category_code", "acquisition_date", "acquisition_cost"] as const;

const LIMITS: Record<string, number> = {
  source_key: 120,
  name_ar: 200,
  name_en: 200,
  description: 500,
  category_code: 40,
  branch_code: 40,
  serial_number: 120,
  location: 200,
  custodian_name: 160,
};

const STATUSES: readonly ActiveFixedAssetStatus[] = ["IN_USE", "IN_STORAGE", "UNDER_MAINTENANCE"];

type ImportRow = {
  row: number;
  sourceKey: string;
  nameAr: string;
  nameEn: string | null;
  description: string | null;
  categoryCode: string;
  branchCode: string | null;
  serialNumber: string | null;
  acquisitionDate: string;
  acquisitionCost: string;
  location: string | null;
  custodianName: string | null;
  status: ActiveFixedAssetStatus;
  depreciationStartDate: string | null;
  usefulLifeMonths: number | null;
  residualValue: string;
  openingAccumulatedDepreciation: string;
};

/** The life limit of the card itself (ADR-046). */
const MAX_USEFUL_LIFE_MONTHS = 1200;

/** A calendar date written YYYY-MM-DD; "2026-02-30" is refused. */
function isCalendarDate(value: string) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** A non-negative amount with up to four decimals, returned as DECIMAL(19,4) text. */
export function importAmount(value: string) {
  const match = /^(0|[1-9][0-9]{0,14})(?:\.([0-9]{1,4}))?$/u.exec(value);
  if (!match) return null;
  return `${match[1]}.${(match[2] ?? "").padEnd(4, "0")}`;
}

async function readFile(input: FixedAssetImportInput) {
  try {
    const file = decodeTabularImportFile(input.contentBase64);
    return { file, matrix: await readTabularImportMatrix(file, input.sourceFormat) };
  } catch (error) {
    if (error instanceof TabularImportFileError) throw new FixedAssetImportError(error.reason);
    throw error;
  }
}

/** Reads and checks the file on its own; register facts are checked by the service. */
export async function parseFixedAssetImportFile(input: FixedAssetImportInput) {
  const { file, matrix: raw } = await readFile(input);
  const matrix = raw.filter((cells) => cells.some((cell) => cell.trim()));
  if (matrix.length < 2) throw new FixedAssetImportError("EMPTY_IMPORT_FILE");
  const headers = matrix[0]!.map((value) => value.trim().toLowerCase());
  if (headers.some((value) => !value) || new Set(headers).size !== headers.length) {
    throw new FixedAssetImportError("INVALID_HEADERS");
  }
  const errors: FixedAssetImportRowError[] = [];
  for (const header of REQUIRED) if (!headers.includes(header)) errors.push({ row: 1, column: header, code: "MISSING_HEADER" });
  for (const header of headers) {
    if (!FIXED_ASSET_IMPORT_HEADERS.includes(header as typeof FIXED_ASSET_IMPORT_HEADERS[number])) {
      errors.push({ row: 1, column: header, code: "UNKNOWN_HEADER" });
    }
  }
  if (errors.length) throw new FixedAssetImportError("INVALID_HEADERS", errors);
  if (matrix.length - 1 > MAX_FIXED_ASSET_IMPORT_ROWS) throw new FixedAssetImportError("ROW_LIMIT_EXCEEDED");

  const keys = new Set<string>();
  const serials = new Set<string>();
  const rows: ImportRow[] = matrix.slice(1).map((cells, index) => {
    const row = index + 2;
    const values = Object.fromEntries(headers.map((key, column) => [key, (cells[column] ?? "").trim()]));
    const value = (column: string) => values[column] ?? "";
    const optional = (column: string) => value(column) || null;
    if (cells.length > headers.length && cells.slice(headers.length).some((cell) => cell.trim())) {
      errors.push({ row, column: "*", code: "EXTRA_COLUMN" });
    }
    for (const [column, length] of Object.entries(LIMITS)) {
      if (value(column).length > length) errors.push({ row, column, code: "TOO_LONG" });
    }
    for (const column of REQUIRED) if (!value(column)) errors.push({ row, column, code: "REQUIRED" });

    const sourceKey = value("source_key");
    if (sourceKey) {
      if (keys.has(sourceKey)) errors.push({ row, column: "source_key", code: "DUPLICATE_SOURCE_KEY" });
      keys.add(sourceKey);
    }
    const serialNumber = optional("serial_number");
    if (serialNumber) {
      if (serials.has(serialNumber)) errors.push({ row, column: "serial_number", code: "DUPLICATE_SERIAL" });
      serials.add(serialNumber);
    }
    const acquisitionDate = value("acquisition_date");
    if (acquisitionDate && (!isCalendarDate(acquisitionDate) || !acquisitionDateIsAllowed(acquisitionDate))) {
      errors.push({ row, column: "acquisition_date", code: "INVALID_DATE" });
    }
    const rawCost = value("acquisition_cost");
    const acquisitionCost = rawCost ? importAmount(rawCost) : null;
    if (rawCost && !acquisitionCost) errors.push({ row, column: "acquisition_cost", code: "INVALID_AMOUNT" });
    const rawStatus = value("status").toUpperCase();
    if (rawStatus && !STATUSES.includes(rawStatus as ActiveFixedAssetStatus)) {
      errors.push({ row, column: "status", code: "INVALID_STATUS" });
    }
    // The asset may go into use after today, so a later start is allowed.
    const depreciationStartDate = optional("depreciation_start_date");
    if (depreciationStartDate && (!isCalendarDate(depreciationStartDate) || depreciationStartDate < "1900-01-01")) {
      errors.push({ row, column: "depreciation_start_date", code: "INVALID_START_DATE" });
    }
    const rawLife = value("useful_life_months");
    const usefulLifeMonths = /^[1-9][0-9]{0,3}$/u.test(rawLife) && Number(rawLife) <= MAX_USEFUL_LIFE_MONTHS ? Number(rawLife) : null;
    if (rawLife && usefulLifeMonths === null) errors.push({ row, column: "useful_life_months", code: "INVALID_USEFUL_LIFE" });
    const rawResidual = value("residual_value");
    const residualValue = rawResidual ? importAmount(rawResidual) : "0.0000";
    if (residualValue === null) errors.push({ row, column: "residual_value", code: "INVALID_AMOUNT" });
    const rawOpening = value("opening_accumulated_depreciation");
    const openingAccumulatedDepreciation = rawOpening ? importAmount(rawOpening) : "0.0000";
    if (openingAccumulatedDepreciation === null) {
      errors.push({ row, column: "opening_accumulated_depreciation", code: "INVALID_AMOUNT" });
    }
    if (acquisitionCost && residualValue && openingAccumulatedDepreciation) {
      const cost = new Prisma.Decimal(acquisitionCost);
      const residual = new Prisma.Decimal(residualValue);
      const opening = new Prisma.Decimal(openingAccumulatedDepreciation);
      if (residual.gt(cost)) errors.push({ row, column: "residual_value", code: "RESIDUAL_EXCEEDS_COST" });
      else if (opening.gt(cost.minus(residual))) {
        errors.push({ row, column: "opening_accumulated_depreciation", code: "OPENING_EXCEEDS_DEPRECIABLE" });
      }
    }
    return {
      row,
      sourceKey,
      nameAr: value("name_ar"),
      nameEn: optional("name_en"),
      description: optional("description"),
      categoryCode: value("category_code"),
      branchCode: optional("branch_code"),
      serialNumber,
      acquisitionDate,
      acquisitionCost: acquisitionCost ?? "0.0000",
      location: optional("location"),
      custodianName: optional("custodian_name"),
      status: STATUSES.includes(rawStatus as ActiveFixedAssetStatus) ? rawStatus as ActiveFixedAssetStatus : "IN_USE",
      depreciationStartDate,
      usefulLifeMonths,
      residualValue: residualValue ?? "0.0000",
      openingAccumulatedDepreciation: openingAccumulatedDepreciation ?? "0.0000",
    };
  });
  return { file, rows, errors };
}

type Client = PrismaClient | Prisma.TransactionClient;

type CheckedRows = {
  errors: FixedAssetImportRowError[];
  existingKeys: Set<string>;
  categoryIds: Map<string, bigint>;
  branchIds: Map<string, bigint>;
  /** Head office id, or null when the company has none yet and the import may create it. */
  headOfficeId: bigint | null;
};

/**
 * Checks the rows against the register: category and branch codes, the user's
 * branches and serial numbers already in use. Rows whose source key already
 * exists are skipped, so they are not checked again.
 */
async function checkRows(client: Client, context: ActorContext, rows: ImportRow[]): Promise<CheckedRows> {
  const { companyId } = context;
  const existing = await client.fixedAsset.findMany({
    where: { companyId, importSourceKey: { in: rows.map((row) => row.sourceKey).filter(Boolean) } },
    select: { importSourceKey: true },
  });
  const existingKeys = new Set(existing.map((asset) => asset.importSourceKey ?? ""));
  const pending = rows.filter((row) => !existingKeys.has(row.sourceKey));

  const categoryCodes = [...new Set(pending.map((row) => row.categoryCode).filter(Boolean))];
  const branchCodes = [...new Set(pending.flatMap((row) => row.branchCode ? [row.branchCode] : []))];
  const serialNumbers = [...new Set(pending.flatMap((row) => row.serialNumber ? [row.serialNumber] : []))];
  const [categories, branches, headOffice, takenSerials, scope] = await Promise.all([
    categoryCodes.length
      ? client.fixedAssetCategory.findMany({ where: { companyId, code: { in: categoryCodes } }, select: { id: true, code: true, isActive: true } })
      : Promise.resolve([]),
    branchCodes.length
      ? client.branch.findMany({ where: { companyId, code: { in: branchCodes } }, select: { id: true, code: true, isActive: true } })
      : Promise.resolve([]),
    pending.some((row) => !row.branchCode)
      ? client.branch.findFirst({ where: { companyId, isHeadOffice: true }, select: { id: true, isActive: true } })
      : Promise.resolve(null),
    serialNumbers.length
      ? client.fixedAsset.findMany({ where: { companyId, serialNumber: { in: serialNumbers } }, select: { serialNumber: true } })
      : Promise.resolve([]),
    userBranchScope(client as Prisma.TransactionClient, companyId, context.userId),
  ]);
  const categoryByCode = new Map(categories.map((category) => [category.code, category]));
  const branchByCode = new Map(branches.map((branch) => [branch.code, branch]));
  const taken = new Set(takenSerials.map((asset) => asset.serialNumber));

  const errors: FixedAssetImportRowError[] = [];
  for (const row of pending) {
    const category = row.categoryCode ? categoryByCode.get(row.categoryCode) : undefined;
    if (row.categoryCode && !category) errors.push({ row: row.row, column: "category_code", code: "CATEGORY_NOT_FOUND" });
    else if (category && !category.isActive) errors.push({ row: row.row, column: "category_code", code: "CATEGORY_INACTIVE" });

    if (row.branchCode) {
      const branch = branchByCode.get(row.branchCode);
      if (!branch) errors.push({ row: row.row, column: "branch_code", code: "BRANCH_NOT_FOUND" });
      else if (!branch.isActive) errors.push({ row: row.row, column: "branch_code", code: "BRANCH_INACTIVE" });
      else if (scope !== null && !scope.includes(branch.id)) errors.push({ row: row.row, column: "branch_code", code: "BRANCH_ACCESS_DENIED" });
    } else if (headOffice && !headOffice.isActive) {
      errors.push({ row: row.row, column: "branch_code", code: "BRANCH_INACTIVE" });
    } else if (scope !== null && (!headOffice || !scope.includes(headOffice.id))) {
      errors.push({ row: row.row, column: "branch_code", code: "BRANCH_ACCESS_DENIED" });
    }

    if (row.serialNumber && taken.has(row.serialNumber)) {
      errors.push({ row: row.row, column: "serial_number", code: "SERIAL_TAKEN" });
    }
  }
  return {
    errors,
    existingKeys,
    categoryIds: new Map(categories.map((category) => [category.code, category.id])),
    branchIds: new Map(branches.map((branch) => [branch.code, branch.id])),
    headOfficeId: headOffice?.id ?? null,
  };
}

const byRow = (left: FixedAssetImportRowError, right: FixedAssetImportRowError) => left.row - right.row;

export class FixedAssetImportService {
  private readonly transactions: TransactionExecutor;

  constructor(private readonly prisma: PrismaClient) {
    this.transactions = new TransactionExecutor(prisma);
  }

  private previewHash(context: ActorContext, input: FixedAssetImportInput, file: Buffer) {
    return createHash("sha256")
      .update(context.companyId.toString()).update(":")
      .update("FIXED_ASSET_OPENING").update(":")
      .update(input.sourceFormat).update(":")
      .update(file)
      .digest("hex");
  }

  async preview(context: ActorContext, input: FixedAssetImportInput) {
    const parsed = await parseFixedAssetImportFile(input);
    const checked = await checkRows(this.prisma, context, parsed.rows);
    const errors = [...parsed.errors, ...checked.errors].sort(byRow);
    const badRows = new Set(errors.map((error) => error.row));
    const rows = parsed.rows.map((row) => ({
      row: row.row,
      sourceKey: row.sourceKey,
      nameAr: row.nameAr,
      status: badRows.has(row.row) ? "ERROR" as const
        : checked.existingKeys.has(row.sourceKey) ? "SKIP" as const
          : "CREATE" as const,
    }));
    const created = parsed.rows.filter((_, index) => rows[index]!.status === "CREATE");
    return {
      previewHash: this.previewHash(context, input, parsed.file),
      rowCount: rows.length,
      createCount: created.length,
      skipCount: rows.filter((row) => row.status === "SKIP").length,
      createCost: created
        .reduce((total, row) => total.plus(row.acquisitionCost), new Prisma.Decimal(0))
        .toFixed(4),
      createOpeningDepreciation: created
        .reduce((total, row) => total.plus(row.openingAccumulatedDepreciation), new Prisma.Decimal(0))
        .toFixed(4),
      errors,
      rows,
    };
  }

  async commit(context: ActorContext, input: FixedAssetImportInput, previewHash: string) {
    const parsed = await parseFixedAssetImportFile(input);
    if (this.previewHash(context, input, parsed.file) !== previewHash) throw new FixedAssetImportError("PREVIEW_MISMATCH");
    if (parsed.errors.length) throw new FixedAssetImportError("ROW_VALIDATION_FAILED", parsed.errors);
    try {
      // Up to 500 cards, each with a reserved code and an audit entry.
      return await this.transactions.execute({
        operation: "IMPORT_FIXED_ASSETS",
        companyId: context.companyId,
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        deadlineMs: 120_000,
        timeoutMs: 120_000,
      }, async (tx) => {
        const checked = await checkRows(tx, context, parsed.rows);
        if (checked.errors.length) throw new FixedAssetImportError("ROW_VALIDATION_FAILED", checked.errors.sort(byRow));
        let headOfficeId = checked.headOfficeId;
        let created = 0;
        let skipped = 0;
        let cost = new Prisma.Decimal(0);
        let openingDepreciation = new Prisma.Decimal(0);
        for (const row of parsed.rows) {
          if (checked.existingKeys.has(row.sourceKey)) { skipped += 1; continue; }
          let branchId = row.branchCode ? checked.branchIds.get(row.branchCode) : undefined;
          if (!branchId) {
            headOfficeId ??= await ensureHeadOfficeBranch(tx, context.companyId);
            branchId = headOfficeId;
          }
          const categoryId = checked.categoryIds.get(row.categoryCode)!;
          const depreciation = {
            residualValue: new Prisma.Decimal(row.residualValue),
            openingAccumulatedDepreciation: new Prisma.Decimal(row.openingAccumulatedDepreciation),
          };
          assertDepreciationValues({ acquisitionCost: new Prisma.Decimal(row.acquisitionCost), ...depreciation });
          const code = await reserveMasterDataCode(tx, context.companyId, "FIXED_ASSET");
          const asset = await tx.fixedAsset.create({
            data: {
              companyId: context.companyId,
              branchId,
              categoryId,
              code,
              importSourceKey: row.sourceKey,
              nameAr: row.nameAr,
              nameEn: row.nameEn,
              description: row.description,
              serialNumber: row.serialNumber,
              acquisitionDate: new Date(`${row.acquisitionDate}T00:00:00.000Z`),
              acquisitionCost: new Prisma.Decimal(row.acquisitionCost),
              ...depreciation,
              depreciationStartDate: row.depreciationStartDate ? new Date(`${row.depreciationStartDate}T00:00:00.000Z`) : null,
              usefulLifeMonths: row.usefulLifeMonths,
              location: row.location,
              custodianName: row.custodianName,
              status: row.status,
            },
            select: { id: true },
          });
          await appendAudit(tx, { data: {
            companyId: context.companyId,
            actorUserId: context.userId,
            action: "FIXED_ASSET_IMPORTED",
            entityType: "FIXED_ASSET",
            entityId: String(asset.id),
            details: {
              sourceKey: row.sourceKey,
              row: row.row,
              code,
              branchId: branchId.toString(),
              categoryId: categoryId.toString(),
              acquisitionCost: row.acquisitionCost,
              depreciationStartDate: row.depreciationStartDate,
              usefulLifeMonths: row.usefulLifeMonths,
              residualValue: row.residualValue,
              openingAccumulatedDepreciation: row.openingAccumulatedDepreciation,
            },
          } });
          created += 1;
          cost = cost.plus(row.acquisitionCost);
          openingDepreciation = openingDepreciation.plus(row.openingAccumulatedDepreciation);
        }
        await appendAudit(tx, { data: {
          companyId: context.companyId,
          actorUserId: context.userId,
          action: "FIXED_ASSETS_IMPORTED",
          entityType: "FIXED_ASSET_IMPORT",
          entityId: previewHash,
          details: { rowCount: parsed.rows.length, created, skipped, createCost: cost.toFixed(4), createOpeningDepreciation: openingDepreciation.toFixed(4) },
        } });
        return { created, skipped, createCost: cost.toFixed(4) };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new FixedAssetImportError("CONCURRENT_IMPORT_CONFLICT");
      }
      throw error;
    }
  }
}
