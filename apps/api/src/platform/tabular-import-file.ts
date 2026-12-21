import { TextDecoder } from "node:util";
import { parse as parseCsv } from "csv-parse/sync";
import { unzipSync } from "fflate";
import { readSheet, type CellValue } from "read-excel-file/node";

// Shared reading of a small CSV or XLSX upload for preview-then-commit imports
// (the book catalog, the opening fixed-asset register). Callers map the reason
// codes below onto their own error class so their API answers stay the same.

export type TabularImportFormat = "CSV" | "XLSX";

export const MAX_TABULAR_IMPORT_BYTES = 512 * 1024;

export class TabularImportFileError extends Error {
  constructor(public readonly reason:
    | "INVALID_FILE_ENCODING"
    | "FILE_TOO_LARGE"
    | "INVALID_UTF8"
    | "INVALID_CSV"
    | "INVALID_XLSX"
    | "UNSAFE_XLSX_ARCHIVE"
    | "UNSAFE_XLSX_CONTENT") {
    super(reason);
  }
}

/** Strict base64 of at most 512 KB; anything re-encoding differently is refused. */
export function decodeTabularImportFile(contentBase64: string) {
  if (!contentBase64 || contentBase64.length > Math.ceil(MAX_TABULAR_IMPORT_BYTES / 3) * 4
    || !/^[A-Za-z0-9+/]+={0,2}$/u.test(contentBase64) || contentBase64.length % 4 !== 0) {
    throw new TabularImportFileError("INVALID_FILE_ENCODING");
  }
  const file = Buffer.from(contentBase64, "base64");
  if (!file.length || file.length > MAX_TABULAR_IMPORT_BYTES || file.toString("base64") !== contentBase64) {
    throw new TabularImportFileError(file.length > MAX_TABULAR_IMPORT_BYTES ? "FILE_TOO_LARGE" : "INVALID_FILE_ENCODING");
  }
  return file;
}

/** Refuses encrypted, oversized or path-escaping archives, formulas and hidden rows. */
export function assertSafeXlsx(file: Buffer) {
  if (file.length < 22 || file.readUInt32LE(0) !== 0x04034b50) throw new TabularImportFileError("INVALID_XLSX");
  let end = -1;
  for (let offset = file.length - 22; offset >= Math.max(0, file.length - 65_557); offset -= 1) {
    if (file.readUInt32LE(offset) === 0x06054b50) { end = offset; break; }
  }
  if (end < 0) throw new TabularImportFileError("INVALID_XLSX");
  const count = file.readUInt16LE(end + 10);
  const centralSize = file.readUInt32LE(end + 12);
  let offset = file.readUInt32LE(end + 16);
  if (count < 1 || count > 128 || offset + centralSize > end) throw new TabularImportFileError("UNSAFE_XLSX_ARCHIVE");
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > end || file.readUInt32LE(offset) !== 0x02014b50) throw new TabularImportFileError("INVALID_XLSX");
    const flags = file.readUInt16LE(offset + 8);
    const method = file.readUInt16LE(offset + 10);
    const size = file.readUInt32LE(offset + 24);
    const nameLength = file.readUInt16LE(offset + 28);
    const extraLength = file.readUInt16LE(offset + 30);
    const commentLength = file.readUInt16LE(offset + 32);
    const name = file.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    if ((flags & 1) !== 0 || ![0, 8].includes(method) || name.includes("..") || name.startsWith("/") || size > 4 * 1024 * 1024) {
      throw new TabularImportFileError("UNSAFE_XLSX_ARCHIVE");
    }
    total += size;
    if (total > 8 * 1024 * 1024) throw new TabularImportFileError("UNSAFE_XLSX_ARCHIVE");
    offset += 46 + nameLength + extraLength + commentLength;
  }
  let entries: Record<string, Uint8Array>;
  try { entries = unzipSync(new Uint8Array(file)); }
  catch { throw new TabularImportFileError("INVALID_XLSX"); }
  for (const [name, data] of Object.entries(entries)) {
    if (!/^xl\/worksheets\/[^/]+\.xml$/iu.test(name)) continue;
    const xml = Buffer.from(data).toString("utf8");
    if (/<f(?:\s|>)/iu.test(xml) || /<row\b[^>]*\bhidden\s*=\s*["'](?:1|true)["']/iu.test(xml)) {
      throw new TabularImportFileError("UNSAFE_XLSX_CONTENT");
    }
  }
}

function cellText(value: CellValue<number> | null) {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).trim();
}

/** The first sheet (or the CSV) as text cells; XLSX dates become YYYY-MM-DD. */
export async function readTabularImportMatrix(file: Buffer, format: TabularImportFormat): Promise<string[][]> {
  if (format === "CSV") {
    let decoded: string;
    try { decoded = new TextDecoder("utf-8", { fatal: true }).decode(file); }
    catch { throw new TabularImportFileError("INVALID_UTF8"); }
    try {
      return parseCsv(decoded.replace(/^\uFEFF/u, ""), { bom: true, relax_quotes: false, skip_empty_lines: true }) as string[][];
    } catch { throw new TabularImportFileError("INVALID_CSV"); }
  }
  assertSafeXlsx(file);
  try { return (await readSheet(file, 1)).map((row) => row.map(cellText)); }
  catch { throw new TabularImportFileError("INVALID_XLSX"); }
}
