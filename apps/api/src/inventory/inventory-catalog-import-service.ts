import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { reserveMasterDataCode } from "../platform/master-data-code-service.js";
import { decodeTabularImportFile, readTabularImportMatrix, TabularImportFileError } from "../platform/tabular-import-file.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { encodeBarcode } from "./barcode-codec.js";

export type CatalogImportInput = {
  contentBase64: string;
  sourceFormat: "CSV" | "XLSX";
  unitOfMeasureId: bigint;
};

export type CatalogImportRowError = { row: number; column: string; code: string };
type CatalogRow = {
  row: number;
  sourceKey: string;
  nameAr: string;
  author: string | null;
  publicationIdentifier: string | null;
  publicationYear: number | null;
  issueNumber: string | null;
  periodicalYear: string | null;
  publisher: string | null;
  edition: string | null;
};

const MAX_ROWS = 500;
const HEADERS = ["source_key", "name_ar", "author", "publication_identifier", "publication_year", "issue_number", "periodical_year", "publisher", "edition"] as const;
const LIMITS: Record<string, number> = {
  source_key: 120, name_ar: 200, author: 200, publication_identifier: 40,
  issue_number: 40, periodical_year: 40, publisher: 200, edition: 120,
};

export class InventoryCatalogImportError extends Error {
  constructor(public readonly reason: string, public readonly errors: CatalogImportRowError[] = []) {
    super(reason);
  }
}

async function readCatalogFile(input: CatalogImportInput) {
  try {
    const file = decodeTabularImportFile(input.contentBase64);
    return { file, matrix: await readTabularImportMatrix(file, input.sourceFormat) };
  } catch (error) {
    if (error instanceof TabularImportFileError) throw new InventoryCatalogImportError(error.reason);
    throw error;
  }
}

export async function parseCatalogImportFile(input: CatalogImportInput) {
  const { file, matrix: raw } = await readCatalogFile(input);
  const matrix = raw.filter((cells) => cells.some((cell) => cell.trim()));
  if (matrix.length < 2) throw new InventoryCatalogImportError("EMPTY_IMPORT_FILE");
  const headers = matrix[0]!.map((value) => value.trim().toLowerCase());
  const errors: CatalogImportRowError[] = [];
  if (headers.some((value) => !value) || new Set(headers).size !== headers.length) {
    throw new InventoryCatalogImportError("INVALID_HEADERS");
  }
  for (const header of ["source_key", "name_ar"]) if (!headers.includes(header)) errors.push({ row: 1, column: header, code: "MISSING_HEADER" });
  for (const header of headers) if (!HEADERS.includes(header as typeof HEADERS[number])) errors.push({ row: 1, column: header, code: "UNKNOWN_HEADER" });
  if (errors.length) throw new InventoryCatalogImportError("INVALID_HEADERS", errors);
  if (matrix.length - 1 > MAX_ROWS) throw new InventoryCatalogImportError("ROW_LIMIT_EXCEEDED");
  const seen = new Set<string>();
  const rows: CatalogRow[] = matrix.slice(1).map((cells, index) => {
    const row = index + 2;
    const values = Object.fromEntries(headers.map((key, column) => [key, (cells[column] ?? "").trim()]));
    if (cells.length > headers.length && cells.slice(headers.length).some((cell) => cell.trim())) errors.push({ row, column: "*", code: "EXTRA_COLUMN" });
    for (const [column, length] of Object.entries(LIMITS)) {
      if ((values[column] ?? "").length > length) errors.push({ row, column, code: "TOO_LONG" });
    }
    for (const column of ["source_key", "name_ar"]) if (!values[column]) errors.push({ row, column, code: "REQUIRED" });
    const sourceKey = values.source_key ?? "";
    if (sourceKey) {
      if (seen.has(sourceKey)) errors.push({ row, column: "source_key", code: "DUPLICATE_SOURCE_KEY" });
      seen.add(sourceKey);
    }
    const year = values.publication_year ?? "";
    if (year && (!/^[1-9][0-9]{0,3}$/u.test(year) || Number(year) > 9999)) errors.push({ row, column: "publication_year", code: "INVALID_YEAR" });
    const optional = (column: string) => values[column] || null;
    return {
      row, sourceKey, nameAr: values.name_ar ?? "", author: optional("author"),
      publicationIdentifier: optional("publication_identifier"), publicationYear: /^[1-9][0-9]{0,3}$/u.test(year) ? Number(year) : null,
      issueNumber: optional("issue_number"), periodicalYear: optional("periodical_year"), publisher: optional("publisher"), edition: optional("edition"),
    };
  });
  return { file, rows, errors };
}

export class InventoryCatalogImportService {
  private readonly transactions: TransactionExecutor;
  constructor(private readonly prisma: PrismaClient) { this.transactions = new TransactionExecutor(prisma); }

  private previewHash(context: ActorContext, input: CatalogImportInput, file: Buffer) {
    return createHash("sha256").update(context.companyId.toString()).update(":")
      .update(input.unitOfMeasureId.toString()).update(":").update(input.sourceFormat).update(":").update(file).digest("hex");
  }

  private async requireUnit(client: PrismaClient | Prisma.TransactionClient, context: ActorContext, unitOfMeasureId: bigint) {
    const unit = await client.unitOfMeasure.findFirst({ where: { id: unitOfMeasureId, companyId: context.companyId, isActive: true }, select: { id: true } });
    if (!unit) throw new InventoryCatalogImportError("INVALID_UNIT_OF_MEASURE");
  }

  async preview(context: ActorContext, input: CatalogImportInput) {
    const parsed = await parseCatalogImportFile(input);
    await this.requireUnit(this.prisma, context, input.unitOfMeasureId);
    const existing = await this.prisma.inventoryItem.findMany({
      where: { companyId: context.companyId, importSourceKey: { in: parsed.rows.map((row) => row.sourceKey).filter(Boolean) } },
      select: { importSourceKey: true },
    });
    const keys = new Set(existing.map((item) => item.importSourceKey));
    const badRows = new Set(parsed.errors.map((error) => error.row));
    const rows = parsed.rows.map((row) => ({
      row: row.row, sourceKey: row.sourceKey, nameAr: row.nameAr,
      status: badRows.has(row.row) ? "ERROR" as const : keys.has(row.sourceKey) ? "SKIP" as const : "CREATE" as const,
    }));
    return {
      previewHash: this.previewHash(context, input, parsed.file), rowCount: rows.length,
      createCount: rows.filter((row) => row.status === "CREATE").length,
      skipCount: rows.filter((row) => row.status === "SKIP").length,
      errors: parsed.errors, rows,
    };
  }

  async commit(context: ActorContext, input: CatalogImportInput, previewHash: string) {
    const parsed = await parseCatalogImportFile(input);
    if (this.previewHash(context, input, parsed.file) !== previewHash) throw new InventoryCatalogImportError("PREVIEW_MISMATCH");
    if (parsed.errors.length) throw new InventoryCatalogImportError("ROW_VALIDATION_FAILED", parsed.errors);
    try {
      // Each row reserves a code and writes an item, primary barcode, and audit event.
      // A full 500-row import therefore needs a longer transaction window.
      return await this.transactions.execute({
        operation: "IMPORT_INVENTORY_CATALOG", companyId: context.companyId,
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        deadlineMs: 120_000, timeoutMs: 120_000,
      }, async (tx) => {
        await this.requireUnit(tx, context, input.unitOfMeasureId);
        const existing = await tx.inventoryItem.findMany({
          where: { companyId: context.companyId, importSourceKey: { in: parsed.rows.map((row) => row.sourceKey) } },
          select: { importSourceKey: true },
        });
        const existingKeys = new Set(existing.map((item) => item.importSourceKey));
        let created = 0;
        let skipped = 0;
        for (const row of parsed.rows) {
          if (existingKeys.has(row.sourceKey)) { skipped += 1; continue; }
          let code: string | undefined;
          let barcode: string | undefined;
          for (let attempt = 0; attempt < 100; attempt += 1) {
            const candidate = await reserveMasterDataCode(tx, context.companyId, "INVENTORY_ITEM");
            const value = `BK-${candidate.slice(4)}`;
            const [itemTaken, barcodeTaken] = await Promise.all([
              tx.inventoryItem.findFirst({ where: { companyId: context.companyId, code: candidate }, select: { id: true } }),
              tx.inventoryItemBarcode.findFirst({ where: { companyId: context.companyId, normalizedValue: value }, select: { id: true } }),
            ]);
            if (!itemTaken && !barcodeTaken) { code = candidate; barcode = value; break; }
          }
          if (!code || !barcode) throw new InventoryCatalogImportError("ITEM_CODE_EXHAUSTED");
          const item = await tx.inventoryItem.create({ data: {
            companyId: context.companyId, unitOfMeasureId: input.unitOfMeasureId, code,
            importSourceKey: row.sourceKey, nameAr: row.nameAr, author: row.author,
            publicationIdentifier: row.publicationIdentifier, publicationYear: row.publicationYear,
            issueNumber: row.issueNumber, periodicalYear: row.periodicalYear, publisher: row.publisher, edition: row.edition,
          } });
          const encoded = encodeBarcode("CODE_128", barcode);
          await tx.inventoryItemBarcode.create({ data: {
            companyId: context.companyId, inventoryItemId: item.id, symbology: encoded.symbology,
            value: encoded.value, normalizedValue: encoded.normalizedValue,
            isPrimary: true, primaryInventoryItemId: item.id,
          } });
          await appendAudit(tx, { data: {
            companyId: context.companyId, actorUserId: context.userId, action: "INVENTORY_ITEM_IMPORTED",
            entityType: "INVENTORY_ITEM", entityId: String(item.id),
            details: { sourceKey: row.sourceKey, row: row.row, code },
          } });
          created += 1;
        }
        await appendAudit(tx, { data: {
          companyId: context.companyId, actorUserId: context.userId, action: "INVENTORY_CATALOG_IMPORTED",
          entityType: "INVENTORY_CATALOG", entityId: previewHash,
          details: { rowCount: parsed.rows.length, created, skipped },
        } });
        return { created, skipped };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new InventoryCatalogImportError("CONCURRENT_IMPORT_CONFLICT");
      }
      throw error;
    }
  }
}
