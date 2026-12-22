import { useState } from "react";
import { api, ApiError } from "../api";
import { activeIntlLocale, localizedCopyFor, useI18n } from "../i18n";
import { fixedAssetImportCopy, fixedAssetImportExample } from "../i18n/locales/fixed-asset-import";
import { inventoryRequestKey } from "../inventory-compliance-mvp/inventory-client-id";
import type { FixedAssetCategory } from "../types";
import { Button, Modal } from "../ui";

// ADR-040: the opening asset register from an Excel or CSV file, previewed
// first, then committed as the same file.

type Copy = (typeof fixedAssetImportCopy)["ar"];
type RowError = { row: number; column: string; code: string };
export type FixedAssetImportPreview = {
  previewHash: string;
  rowCount: number;
  createCount: number;
  skipCount: number;
  createCost: string;
  createOpeningDepreciation: string;
  errors: RowError[];
  rows: { row: number; sourceKey: string; nameAr: string; status: "CREATE" | "SKIP" | "ERROR" }[];
};

export const FIXED_ASSET_IMPORT_COLUMNS = [
  "source_key", "name_ar", "name_en", "description", "category_code", "branch_code",
  "serial_number", "acquisition_date", "acquisition_cost", "location", "custodian_name", "status",
  "depreciation_start_date", "useful_life_months", "residual_value", "opening_accumulated_depreciation",
] as const;

/** XLSX or CSV by file name; anything else is refused before upload. */
export function fixedAssetImportFormat(fileName: string) {
  const name = fileName.toLowerCase();
  return name.endsWith(".xlsx") ? "XLSX" as const : name.endsWith(".csv") ? "CSV" as const : null;
}

const csvCell = (value: string) => /[",\r\n]/u.test(value) ? `"${value.replaceAll("\"", "\"\"")}"` : value;

/** A UTF-8 CSV template with every column and one example row on the given category. */
export function fixedAssetImportTemplate(categoryCode: string, sample: { nameAr: string; location: string } = fixedAssetImportExample) {
  const example = ["PC-001", sample.nameAr, "Laptop", "", categoryCode, "", "SN-12345", "2024-01-15", "3500.00", sample.location, "", "IN_USE", "2024-02-01", "60", "500.00", "1200.00"];
  return `\uFEFF${FIXED_ASSET_IMPORT_COLUMNS.join(",")}\r\n${example.map(csvCell).join(",")}\r\n`;
}

/** One readable line per row problem; unknown codes fall back to the code itself. */
export function describeImportError(copy: Copy, error: RowError) {
  const message = (copy.codes as Record<string, string>)[error.code] ?? error.code;
  return copy.errorLine
    .replace("{row}", String(error.row))
    .replace("{column}", error.column === "*" ? "—" : error.column)
    .replace("{message}", message);
}

function base64Bytes(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

function failure(copy: Copy, cause: unknown, fallback: string) {
  const reason = cause instanceof ApiError ? cause.reason : cause instanceof Error ? cause.message : undefined;
  const known = reason ? (copy.reasons as Record<string, string>)[reason] : undefined;
  return known ?? (cause instanceof Error && cause.message ? cause.message : fallback);
}

const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [key, value]) => text.replace(`{${key}}`, String(value)), template);

export function FixedAssetImportModal({ categories, onClose, onImported }: {
  categories: FixedAssetCategory[];
  onClose: () => void;
  onImported: (message: string) => void;
}) {
  const { locale } = useI18n();
  const copy = localizedCopyFor(fixedAssetImportCopy, locale, "ar") as Copy;
  const [file, setFile] = useState<File | null>(null);
  const [contentBase64, setContentBase64] = useState("");
  const [preview, setPreview] = useState<FixedAssetImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const money = (value: string) => Number(value).toLocaleString(activeIntlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 });

  function downloadTemplate() {
    const categoryCode = categories.find((category) => category.isActive)?.code ?? "";
    const url = URL.createObjectURL(new Blob([fixedAssetImportTemplate(categoryCode)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "fixed-assets-opening.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  async function previewFile() {
    if (!file || busy) return;
    setBusy(true); setError(""); setPreview(null);
    try {
      const sourceFormat = fixedAssetImportFormat(file.name);
      if (!sourceFormat) throw new Error("INVALID_FORMAT");
      if (file.size > 512 * 1024) throw new Error("FILE_TOO_LARGE");
      const encoded = base64Bytes(new Uint8Array(await file.arrayBuffer()));
      const result = await api<FixedAssetImportPreview>("/fixed-assets/opening-import/preview", {
        method: "POST", body: JSON.stringify({ contentBase64: encoded, sourceFormat }),
      });
      setContentBase64(encoded); setPreview(result);
    } catch (cause) {
      setError(failure(copy, cause, copy.previewError));
    } finally {
      setBusy(false);
    }
  }

  async function commit() {
    if (!file || !preview || preview.errors.length || !preview.createCount || busy) return;
    setBusy(true); setError("");
    try {
      const result = await api<{ created: number; skipped: number; createCost: string }>("/fixed-assets/opening-import/commit", {
        method: "POST", idempotencyKey: inventoryRequestKey("fixed-asset-import"),
        body: JSON.stringify({ contentBase64, sourceFormat: fixedAssetImportFormat(file.name), previewHash: preview.previewHash }),
      });
      onImported(fill(copy.completed, { created: result.created, skipped: result.skipped }));
    } catch (cause) {
      setError(failure(copy, cause, copy.commitError));
      setPreview(null);
    } finally {
      setBusy(false);
    }
  }

  return <Modal title={copy.title} description={copy.description} onClose={onClose} wide>
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="form-grid">
      <label><span>{copy.file}</span><input type="file" accept=".xlsx,.csv" onChange={(event) => { setFile(event.target.files?.[0] ?? null); setPreview(null); setContentBase64(""); setError(""); }} /></label>
    </div>
    <p>{copy.columns}</p>
    <p>{copy.replayHint}</p>
    {preview && <div className="surface-card">
      <strong>{fill(copy.summary, { total: preview.rowCount, create: preview.createCount, skip: preview.skipCount, errors: preview.errors.length })}</strong>
      {preview.createCount > 0 && <p><span>{fill(copy.createCost, { amount: money(preview.createCost) })}</span> <small>{copy.costHint}</small></p>}
      {Number(preview.createOpeningDepreciation) > 0 && <p><span>{fill(copy.openingDepreciation, { amount: money(preview.createOpeningDepreciation) })}</span> <small>{copy.openingDepreciationHint}</small></p>}
      {preview.errors.length > 0 && <div className="form-error" role="alert">
        <strong>{copy.errorsTitle}</strong>
        <ul>{preview.errors.slice(0, 20).map((issue) => <li key={`${issue.row}-${issue.column}-${issue.code}`}>{describeImportError(copy, issue)}</li>)}</ul>
        {preview.errors.length > 20 && <small>{fill(copy.moreErrors, { count: preview.errors.length - 20 })}</small>}
      </div>}
      <div className="data-table-wrap" role="region" tabIndex={0} aria-label={copy.title}>
        <table className="data-table">
          <thead><tr><th>{copy.row}</th><th>{copy.name}</th><th>{copy.status}</th></tr></thead>
          <tbody>{preview.rows.slice(0, 50).map((row) => <tr key={`${row.row}-${row.sourceKey}`}><td>{row.row}</td><td>{row.nameAr}</td><td>{copy[row.status]}</td></tr>)}</tbody>
        </table>
      </div>
    </div>}
    <div className="form-actions">
      <Button type="button" variant="ghost" onClick={onClose}>{copy.cancel}</Button>
      <Button type="button" variant="secondary" icon="arrowDown" onClick={downloadTemplate}>{copy.template}</Button>
      <Button type="button" disabled={!file || busy} onClick={() => void previewFile()}>{busy ? copy.working : copy.preview}</Button>
      <Button type="button" disabled={!preview || Boolean(preview.errors.length) || !preview.createCount || busy} onClick={() => void commit()}>{copy.commit}</Button>
    </div>
  </Modal>;
}
