import type { PrismaClient } from "@prisma/client";
import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { AuthService } from "../src/auth/auth-service.js";
import { createFixedAssetImportRouter } from "../src/fixed-assets/fixed-asset-import-router.js";
import {
  FixedAssetImportError,
  FixedAssetImportService,
  importAmount,
  parseFixedAssetImportFile,
} from "../src/fixed-assets/fixed-asset-import-service.js";

const context = { companyId: 7n, userId: 3n };
const csv = (value: string) => ({
  sourceFormat: "CSV" as const,
  contentBase64: Buffer.from(value, "utf8").toString("base64"),
});
const header = "source_key,name_ar,category_code,branch_code,serial_number,acquisition_date,acquisition_cost";

type Options = {
  existingKeys?: string[];
  takenSerials?: string[];
  scope?: bigint[];
  headOffice?: { id: bigint; isActive: boolean } | null;
};

function harness(options: Options = {}) {
  const state = { existingKeys: options.existingKeys ?? [], takenSerials: options.takenSerials ?? [] };
  const tx = {
    fixedAsset: {
      findMany: vi.fn(async ({ where }: { where: { importSourceKey?: { in: string[] }; serialNumber?: { in: string[] } } }) => {
        if (where.importSourceKey) {
          return state.existingKeys.filter((key) => where.importSourceKey!.in.includes(key)).map((importSourceKey) => ({ importSourceKey }));
        }
        return state.takenSerials.filter((serial) => where.serialNumber!.in.includes(serial)).map((serialNumber) => ({ serialNumber }));
      }),
      create: vi.fn().mockResolvedValue({ id: 90n }),
    },
    fixedAssetCategory: {
      findMany: vi.fn().mockResolvedValue([
        { id: 5n, code: "FAC-001", isActive: true },
        { id: 6n, code: "FAC-OLD", isActive: false },
      ]),
    },
    branch: {
      findMany: vi.fn().mockResolvedValue([
        { id: 11n, code: "BR-001", isActive: true },
        { id: 12n, code: "BR-002", isActive: true },
        { id: 13n, code: "BR-CLOSED", isActive: false },
      ]),
      findFirst: vi.fn().mockResolvedValue(options.headOffice === undefined ? { id: 10n, isActive: true } : options.headOffice),
      create: vi.fn().mockResolvedValue({ id: 10n }),
    },
    userBranchAccess: {
      findMany: vi.fn().mockResolvedValue((options.scope ?? []).map((branchId) => ({ branchId }))),
    },
    auditLog: { create: vi.fn().mockResolvedValue({ id: 1n }) },
    $executeRaw: vi.fn().mockResolvedValue(1),
    $queryRaw: vi.fn().mockResolvedValue([{ prefix: "FA-", padding: 6, nextNumber: 2n }]),
  };
  const prisma = {
    ...tx,
    $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  };
  return { tx, prisma, state, service: new FixedAssetImportService(prisma as unknown as PrismaClient) };
}

describe("opening fixed-asset import file", () => {
  it("normalises amounts to four decimals and refuses separators and signs", () => {
    expect(importAmount("1500")).toBe("1500.0000");
    expect(importAmount("1500.5")).toBe("1500.5000");
    expect(importAmount("0.1234")).toBe("0.1234");
    for (const bad of ["1,500", "-5", "1.23456", "01", "1e3", ""]) expect(importAmount(bad)).toBeNull();
  });

  it("refuses unknown columns and names missing required ones", async () => {
    await expect(parseFixedAssetImportFile(csv("source_key,name_ar,accumulated_depreciation\na,حاسب,10\n")))
      .rejects.toMatchObject({
        reason: "INVALID_HEADERS",
        errors: expect.arrayContaining([
          { row: 1, column: "category_code", code: "MISSING_HEADER" },
          { row: 1, column: "acquisition_date", code: "MISSING_HEADER" },
          { row: 1, column: "acquisition_cost", code: "MISSING_HEADER" },
          { row: 1, column: "accumulated_depreciation", code: "UNKNOWN_HEADER" },
        ]),
      });
  });

  it("reports row problems with spreadsheet row numbers", async () => {
    const parsed = await parseFixedAssetImportFile(csv([
      `${header},status`,
      "a,حاسب,FAC-001,,SN-1,2024-02-30,1500,IN_USE",
      "a,طابعة,FAC-001,,SN-1,2999-01-01,1.23456,LOST",
      "c,,FAC-001,,,2024-01-01,,",
    ].join("\n")));
    expect(parsed.errors).toEqual(expect.arrayContaining([
      { row: 2, column: "acquisition_date", code: "INVALID_DATE" },
      { row: 3, column: "source_key", code: "DUPLICATE_SOURCE_KEY" },
      { row: 3, column: "serial_number", code: "DUPLICATE_SERIAL" },
      { row: 3, column: "acquisition_date", code: "INVALID_DATE" },
      { row: 3, column: "acquisition_cost", code: "INVALID_AMOUNT" },
      { row: 3, column: "status", code: "INVALID_STATUS" },
      { row: 4, column: "name_ar", code: "REQUIRED" },
      { row: 4, column: "acquisition_cost", code: "REQUIRED" },
    ]));
    expect(parsed.errors).not.toContainEqual(expect.objectContaining({ row: 2, column: "acquisition_cost" }));
  });

  it("reads the depreciation columns and refuses values the card itself would refuse", async () => {
    const columns = `${header},depreciation_start_date,useful_life_months,residual_value,opening_accumulated_depreciation`;
    const parsed = await parseFixedAssetImportFile(csv([
      columns,
      "a,حاسب,FAC-001,,,2024-01-15,1000,2024-02-01,60,100,900",
      "b,حاسب,FAC-001,,,2024-01-15,1000,,,,",
      "c,حاسب,FAC-001,,,2024-01-15,1000,2024-02-30,0,1000.01,",
      "d,حاسب,FAC-001,,,2024-01-15,1000,,1201,100,900.0001",
      "e,حاسب,FAC-001,,,2024-01-15,1000,,1.5,-1,\"1,0\"",
    ].join("\n")));
    expect(parsed.rows[0]).toMatchObject({
      depreciationStartDate: "2024-02-01", usefulLifeMonths: 60, residualValue: "100.0000", openingAccumulatedDepreciation: "900.0000",
    });
    expect(parsed.rows[1]).toMatchObject({
      depreciationStartDate: null, usefulLifeMonths: null, residualValue: "0.0000", openingAccumulatedDepreciation: "0.0000",
    });
    expect(parsed.errors).toEqual([
      { row: 4, column: "depreciation_start_date", code: "INVALID_START_DATE" },
      { row: 4, column: "useful_life_months", code: "INVALID_USEFUL_LIFE" },
      { row: 4, column: "residual_value", code: "RESIDUAL_EXCEEDS_COST" },
      { row: 5, column: "useful_life_months", code: "INVALID_USEFUL_LIFE" },
      { row: 5, column: "opening_accumulated_depreciation", code: "OPENING_EXCEEDS_DEPRECIABLE" },
      { row: 6, column: "useful_life_months", code: "INVALID_USEFUL_LIFE" },
      { row: 6, column: "residual_value", code: "INVALID_AMOUNT" },
      { row: 6, column: "opening_accumulated_depreciation", code: "INVALID_AMOUNT" },
    ]);
  });

  it("limits the file to 500 assets", async () => {
    const lines = Array.from({ length: 501 }, (_, index) => `k${index},أصل,FAC-001,,,2024-01-01,1`);
    await expect(parseFixedAssetImportFile(csv(`${header}\n${lines.join("\n")}\n`)))
      .rejects.toMatchObject({ reason: "ROW_LIMIT_EXCEEDED" });
  });

  it("maps file problems onto the import's own error", async () => {
    await expect(parseFixedAssetImportFile({ sourceFormat: "CSV", contentBase64: "not base64!" }))
      .rejects.toBeInstanceOf(FixedAssetImportError);
    await expect(parseFixedAssetImportFile({ sourceFormat: "XLSX", contentBase64: Buffer.from("plain text").toString("base64") }))
      .rejects.toMatchObject({ reason: "INVALID_XLSX" });
  });
});

describe("opening fixed-asset import service", () => {
  it("checks categories, branches, branch access and serials without writing", async () => {
    const { service, tx, prisma } = harness({ scope: [10n, 11n], takenSerials: ["SN-TAKEN"] });
    const preview = await service.preview(context, csv([
      header,
      "a,حاسب,FAC-404,,,2024-01-01,100",
      "b,حاسب,FAC-OLD,,,2024-01-01,100",
      "c,حاسب,FAC-001,BR-404,,2024-01-01,100",
      "d,حاسب,FAC-001,BR-CLOSED,,2024-01-01,100",
      "e,حاسب,FAC-001,BR-002,,2024-01-01,100",
      "f,حاسب,FAC-001,BR-001,SN-TAKEN,2024-01-01,100",
      "g,حاسب,FAC-001,BR-001,SN-NEW,2024-01-01,2500.75",
      "h,حاسب,FAC-001,,,2024-01-01,99.25",
    ].join("\n")));
    expect(preview.errors).toEqual([
      { row: 2, column: "category_code", code: "CATEGORY_NOT_FOUND" },
      { row: 3, column: "category_code", code: "CATEGORY_INACTIVE" },
      { row: 4, column: "branch_code", code: "BRANCH_NOT_FOUND" },
      { row: 5, column: "branch_code", code: "BRANCH_INACTIVE" },
      { row: 6, column: "branch_code", code: "BRANCH_ACCESS_DENIED" },
      { row: 7, column: "serial_number", code: "SERIAL_TAKEN" },
    ]);
    expect(preview).toMatchObject({ rowCount: 8, createCount: 2, skipCount: 0, createCost: "2600.0000" });
    expect(preview.rows.map((row) => row.status)).toEqual(["ERROR", "ERROR", "ERROR", "ERROR", "ERROR", "ERROR", "CREATE", "CREATE"]);
    expect(tx.fixedAsset.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("refuses head-office rows for a user limited to other branches", async () => {
    const { service } = harness({ scope: [11n] });
    const preview = await service.preview(context, csv(`${header}\na,حاسب,FAC-001,,,2024-01-01,100\n`));
    expect(preview.errors).toEqual([{ row: 2, column: "branch_code", code: "BRANCH_ACCESS_DENIED" }]);
  });

  it("imports the previewed file once, on the head office when no branch is given, and skips it on replay", async () => {
    const { service, tx, state } = harness();
    const input = csv([
      `${header},location,custodian_name,status`,
      "a,حاسب محمول,FAC-001,,SN-1,2023-05-01,4200.5,المكتب 3,سارة,IN_STORAGE",
      "b,طابعة,FAC-001,BR-001,,2022-01-10,800,,,",
    ].join("\n"));
    const preview = await service.preview(context, input);
    expect(preview).toMatchObject({ createCount: 2, createCost: "5000.5000", errors: [] });
    await expect(service.commit(context, input, preview.previewHash))
      .resolves.toEqual({ created: 2, skipped: 0, createCost: "5000.5000" });
    expect(tx.fixedAsset.create).toHaveBeenNthCalledWith(1, {
      data: expect.objectContaining({
        companyId: 7n, branchId: 10n, categoryId: 5n, importSourceKey: "a", nameAr: "حاسب محمول",
        serialNumber: "SN-1", location: "المكتب 3", custodianName: "سارة", status: "IN_STORAGE",
        acquisitionDate: new Date("2023-05-01T00:00:00.000Z"),
      }),
      select: { id: true },
    });
    expect(String(tx.fixedAsset.create.mock.calls[0]![0].data.acquisitionCost)).toBe("4200.5");
    expect(tx.fixedAsset.create).toHaveBeenNthCalledWith(2, {
      data: expect.objectContaining({ branchId: 11n, importSourceKey: "b", status: "IN_USE", location: null }),
      select: { id: true },
    });
    expect(tx.auditLog.create).toHaveBeenCalledTimes(3);
    expect(tx.auditLog.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({
      action: "FIXED_ASSETS_IMPORTED", entityType: "FIXED_ASSET_IMPORT", entityId: preview.previewHash,
    }) });

    state.existingKeys = ["a", "b"];
    await expect(service.commit(context, input, preview.previewHash))
      .resolves.toEqual({ created: 0, skipped: 2, createCost: "0.0000" });
    expect(tx.fixedAsset.create).toHaveBeenCalledTimes(2);
  });

  it("writes the depreciation fields on the card and totals the opening depreciation", async () => {
    const { service, tx } = harness();
    const input = csv([
      `${header},depreciation_start_date,useful_life_months,residual_value,opening_accumulated_depreciation`,
      "a,حاسب,FAC-001,,,2023-05-01,4200,2023-06-01,48,200,1500.25",
      "b,طابعة,FAC-001,,,2022-01-10,800,,,,",
    ].join("\n"));
    const preview = await service.preview(context, input);
    expect(preview).toMatchObject({ createCost: "5000.0000", createOpeningDepreciation: "1500.2500", errors: [] });
    await service.commit(context, input, preview.previewHash);
    const first = tx.fixedAsset.create.mock.calls[0]![0].data;
    expect(first).toMatchObject({ depreciationStartDate: new Date("2023-06-01T00:00:00.000Z"), usefulLifeMonths: 48 });
    expect(String(first.residualValue)).toBe("200");
    expect(String(first.openingAccumulatedDepreciation)).toBe("1500.25");
    expect(tx.fixedAsset.create.mock.calls[1]![0].data).toMatchObject({ depreciationStartDate: null, usefulLifeMonths: null });
  });

  it("creates the head office when the company has none yet", async () => {
    const { service, tx } = harness({ headOffice: null });
    const input = csv(`${header}\na,حاسب,FAC-001,,,2024-01-01,100\n`);
    const preview = await service.preview(context, input);
    expect(preview.errors).toEqual([]);
    tx.branch.findFirst.mockResolvedValue(null);
    const reserve = [{ prefix: "FA-", padding: 6, nextNumber: 2n }];
    tx.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) =>
      strings.join("").includes("is_head_office") ? [] : reserve);
    await service.commit(context, input, preview.previewHash);
    expect(tx.branch.create).toHaveBeenCalled();
    expect(tx.fixedAsset.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ branchId: 10n }),
    }));
  });

  it("refuses a changed file and writes nothing when a row fails the recheck", async () => {
    const { service, tx, state } = harness();
    const input = csv(`${header}\na,حاسب,FAC-001,,SN-1,2024-01-01,100\n`);
    const preview = await service.preview(context, input);
    await expect(service.commit(context, csv(`${header}\nb,حاسب,FAC-001,,,2024-01-01,100\n`), preview.previewHash))
      .rejects.toMatchObject({ reason: "PREVIEW_MISMATCH" });
    state.takenSerials = ["SN-1"];
    await expect(service.commit(context, input, preview.previewHash)).rejects.toMatchObject({
      reason: "ROW_VALIDATION_FAILED",
      errors: [{ row: 2, column: "serial_number", code: "SERIAL_TAKEN" }],
    });
    expect(tx.fixedAsset.create).not.toHaveBeenCalled();
  });
});

describe("opening fixed-asset import router", () => {
  function app(service: object) {
    const authorize = vi.fn().mockResolvedValue(context);
    const server = express();
    server.use(express.json({ limit: "1mb" }));
    server.use(createFixedAssetImportRouter({ authorize } as unknown as AuthService, service as never));
    return { server, authorize };
  }
  const body = { contentBase64: Buffer.from(`${header}\na,حاسب,FAC-001,,,2024-01-01,100\n`).toString("base64"), sourceFormat: "CSV" };

  it("needs asset management with CSRF and passes the previewed hash to commit", async () => {
    const preview = vi.fn().mockResolvedValue({
      previewHash: "a".repeat(64), rowCount: 1, createCount: 1, skipCount: 0, createCost: "100.0000", createOpeningDepreciation: "0.0000", errors: [],
      rows: [{ row: 2, sourceKey: "a", nameAr: "حاسب", status: "CREATE" }],
    });
    const commit = vi.fn().mockResolvedValue({ created: 1, skipped: 0, createCost: "100.0000" });
    const { server, authorize } = app({ preview, commit });
    await request(server).post("/fixed-assets/opening-import/preview")
      .set("Cookie", "sid=login").set("X-CSRF-Token", "csrf").send(body).expect(200);
    expect(authorize).toHaveBeenCalledWith({ sid: "login", csrfToken: "csrf", permission: "fixed_assets.manage", requireCsrf: true });
    expect(preview).toHaveBeenCalledWith(context, body);
    await request(server).post("/fixed-assets/opening-import/commit")
      .send({ ...body, previewHash: "a".repeat(64) }).expect(200, { created: 1, skipped: 0, createCost: "100.0000" });
    expect(commit).toHaveBeenCalledWith(context, body, "a".repeat(64));
    await request(server).post("/fixed-assets/opening-import/commit").send({ ...body, previewHash: "bad" }).expect(400);
  });

  it("answers import problems with their own status and reason", async () => {
    const failing = (reason: string, errors: { row: number; column: string; code: string }[] = []) => ({
      preview: vi.fn().mockRejectedValue(new FixedAssetImportError(reason, errors)),
    });
    await request(app(failing("FILE_TOO_LARGE")).server).post("/fixed-assets/opening-import/preview").send(body)
      .expect(413, { status: 413, code: "BUSINESS_RULE_VIOLATION", reason: "FILE_TOO_LARGE" });
    await request(app(failing("CONCURRENT_IMPORT_CONFLICT")).server).post("/fixed-assets/opening-import/preview").send(body)
      .expect(409, { status: 409, code: "CONFLICT", reason: "CONCURRENT_IMPORT_CONFLICT" });
    const errors = [{ row: 1, column: "x", code: "UNKNOWN_HEADER" }];
    await request(app(failing("INVALID_HEADERS", errors)).server).post("/fixed-assets/opening-import/preview").send(body)
      .expect(422, { status: 422, code: "BUSINESS_RULE_VIOLATION", reason: "INVALID_HEADERS", errors });
  });
});
