import { describe, expect, it } from "vitest";
import { fixedAssetImportCopy } from "../i18n/locales/fixed-asset-import";
import {
  describeImportError,
  FIXED_ASSET_IMPORT_COLUMNS,
  fixedAssetImportFormat,
  fixedAssetImportTemplate,
} from "./FixedAssetImportModal";

// ADR-040: the opening asset register import screen.
describe("opening fixed-asset import screen", () => {
  it("accepts only Excel and CSV files by name", () => {
    expect(fixedAssetImportFormat("Assets.XLSX")).toBe("XLSX");
    expect(fixedAssetImportFormat("assets.csv")).toBe("CSV");
    expect(fixedAssetImportFormat("assets.xls")).toBeNull();
    expect(fixedAssetImportFormat("assets.pdf")).toBeNull();
  });

  it("offers a UTF-8 template with every server column and an example row", () => {
    const template = fixedAssetImportTemplate("FAC-000001");
    expect(template.startsWith("\uFEFF")).toBe(true);
    const [header, example] = template.slice(1).split("\r\n");
    expect(header!.split(",")).toEqual([...FIXED_ASSET_IMPORT_COLUMNS]);
    const cells = example!.split(",");
    expect(cells).toHaveLength(FIXED_ASSET_IMPORT_COLUMNS.length);
    expect(cells[FIXED_ASSET_IMPORT_COLUMNS.indexOf("category_code")]).toBe("FAC-000001");
    expect(cells[FIXED_ASSET_IMPORT_COLUMNS.indexOf("acquisition_date")]).toBe("2024-01-15");
  });

  it("explains each row problem in words with its row and column", () => {
    const ar = fixedAssetImportCopy.ar;
    expect(describeImportError(ar, { row: 7, column: "branch_code", code: "BRANCH_ACCESS_DENIED" }))
      .toBe("الصف 7، العمود branch_code: ليست لك صلاحية على هذا الفرع");
    expect(describeImportError(ar, { row: 3, column: "*", code: "SOMETHING_NEW" })).toBe("الصف 3، العمود —: SOMETHING_NEW");
  });

  it("has the same messages in every language", () => {
    const keys = (value: object) => Object.keys(value).sort();
    for (const locale of ["en", "ur", "hi"] as const) {
      expect(keys(fixedAssetImportCopy[locale])).toEqual(keys(fixedAssetImportCopy.ar));
      expect(keys(fixedAssetImportCopy[locale].codes)).toEqual(keys(fixedAssetImportCopy.ar.codes));
      expect(keys(fixedAssetImportCopy[locale].reasons)).toEqual(keys(fixedAssetImportCopy.ar.reasons));
    }
  });
});
