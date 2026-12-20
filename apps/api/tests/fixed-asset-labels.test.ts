import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { AuthService } from "../src/auth/auth-service.js";
import { createFixedAssetLabelRouter } from "../src/fixed-assets/fixed-asset-label-router.js";
import {
  FixedAssetLabelError,
  FixedAssetLabelService,
  labelDetail,
  MAX_FIXED_ASSET_LABELS,
} from "../src/fixed-assets/fixed-asset-label-service.js";
import { defaultBarcodeLabelSettings, type BarcodeLabelSettings } from "../src/printing/barcode-label-settings.js";
import { BwipJsBarcodeLabelRenderer } from "../src/printing/bwip-js-barcode-label-renderer.js";
import { labelTextRuns, renderFixedAssetLabelsPdf } from "../src/printing/fixed-asset-label-pdf.js";

const context = { companyId: 7n, userId: 3n };
const renderer = new BwipJsBarcodeLabelRenderer();
const pages = (pdf: Buffer) => pdf.toString("latin1").match(/\/Type \/Page\b/gu)?.length ?? 0;

function asset(id: bigint, overrides: Record<string, unknown> = {}) {
  return { id, code: `FA-${String(id).padStart(6, "0")}`, nameAr: `جهاز ${id}`, location: "مكتب 12", branch: { nameAr: "الرئيسي" }, ...overrides };
}

function setup(options: { assets?: ReturnType<typeof asset>[]; scope?: bigint[]; settings?: Partial<BarcodeLabelSettings> } = {}) {
  const audit = vi.fn().mockResolvedValue({ id: 1n });
  const tx = {
    userBranchAccess: { findMany: vi.fn().mockResolvedValue((options.scope ?? []).map((branchId) => ({ branchId }))) },
    fixedAsset: { findMany: vi.fn().mockResolvedValue(options.assets ?? [asset(1n), asset(2n)]) },
    auditLog: { create: audit },
    organizationAuditLog: { create: vi.fn() },
  };
  const prisma = { $transaction: vi.fn(async (work: (client: typeof tx) => unknown) => work(tx)) };
  const settings = { get: vi.fn().mockResolvedValue({ ...defaultBarcodeLabelSettings, ...options.settings }), save: vi.fn() };
  const service = new FixedAssetLabelService(prisma as never, renderer, settings);
  return { service, tx, audit };
}

describe("fixed-asset label text (ADR-039)", () => {
  it("keeps a Latin name as one left-to-right run", () => {
    expect(labelTextRuns("  Dell   Latitude 5420 ")).toEqual([{ text: "Dell Latitude 5420", arabic: false }]);
  });

  it("lays out Arabic and Latin runs right to left with standalone boundary spaces", () => {
    expect(labelTextRuns("طابعة HP-2 مكتب 3")).toEqual([
      { text: "مكتب ٣", arabic: true },
      { text: " ", arabic: false },
      { text: "HP-2", arabic: false },
      { text: " ", arabic: false },
      { text: "طابعة", arabic: true },
    ]);
  });

  it("draws punctuation in Arabic text with the Latin font", () => {
    expect(labelTextRuns("الدور 3 - غرفة 12").map((run) => run.text))
      .toEqual(["غرفة ٢١", " ", "-", " ", "الدور ٣"]);
  });

  it("names the location, or the branch when the card has none", () => {
    expect(labelDetail({ location: " مخزن ", branch: { nameAr: "جدة" } })).toBe("مخزن");
    expect(labelDetail({ location: null, branch: { nameAr: "جدة" } })).toBe("جدة");
  });
});

describe("fixed-asset label PDF", () => {
  it("prints one vector label per page on either label size", async () => {
    for (const labelSize of ["50x25", "75x50"] as const) {
      const profile = labelSize === "75x50" ? "compact-75x50" : "compact-50x25";
      const pdf = await renderFixedAssetLabelsPdf({
        labelSize,
        labels: [
          { svg: renderer.renderSvg({ symbology: "CODE_128", value: "FA-000001", profile }), name: "طابعة ليزر HP LaserJet مكتب المدير", detail: "الدور 3 - غرفة 12" },
          { svg: renderer.renderSvg({ symbology: "CODE_128", value: "FA-000002", profile }), name: "Dell Latitude 5420", detail: null },
          { svg: renderer.renderSvg({ symbology: "CODE_128", value: "FA-000003", profile }), name: "اسم طويل جدا ".repeat(12), detail: "مكان ".repeat(20) },
        ],
      });
      expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
      expect(pages(pdf)).toBe(3);
      expect(pdf.toString("latin1")).not.toContain("/Subtype /Image");
    }
  });

  it("refuses an empty run", async () => {
    await expect(renderFixedAssetLabelsPdf({ labelSize: "50x25", labels: [] })).rejects.toThrow("NO_LABELS");
  });
});

describe("FixedAssetLabelService", () => {
  it("prints the filtered cards, skips voided ones, and audits the run", async () => {
    const { service, tx, audit } = setup({ scope: [1n, 2n] });
    const result = await service.download(context, { branchId: 2n, status: "IN_USE", search: "طابعة", assetIds: [1n, 2n] });

    const query = tx.fixedAsset.findMany.mock.calls[0]![0];
    expect(query.where).toMatchObject({
      companyId: 7n,
      branchId: { in: [2n] },
      status: "IN_USE",
      AND: [{ status: { notIn: ["VOIDED", "DISPOSED"] } }, { id: { in: [1n, 2n] } }],
    });
    expect(query.take).toBe(MAX_FIXED_ASSET_LABELS + 1);
    expect(pages(result.buffer)).toBe(2);
    expect(result.count).toBe(2);
    expect(result.filename).toMatch(/^fixed-asset-labels-2-50x25-[0-9a-f]{12}\.pdf$/u);
    expect(audit).toHaveBeenCalledWith({
      data: expect.objectContaining({
        companyId: 7n,
        actorUserId: 3n,
        action: "FIXED_ASSET_LABELS_PRINTED",
        details: { count: 2, labelSize: "50x25", assetIds: ["1", "2"] },
      }),
    });
  });

  it("uses the company's label size", async () => {
    const { service } = setup({ settings: { labelSize: "75x50" } });
    expect((await service.download(context, {})).filename).toContain("-75x50-");
  });

  it("refuses an empty or oversized run before rendering", async () => {
    await expect(setup({ assets: [] }).service.download(context, {}))
      .rejects.toEqual(new FixedAssetLabelError("NO_LABELS"));
    const many = Array.from({ length: MAX_FIXED_ASSET_LABELS + 1 }, (_, index) => asset(BigInt(index + 1)));
    const { service, audit } = setup({ assets: many });
    await expect(service.download(context, {})).rejects.toEqual(new FixedAssetLabelError("TOO_MANY_LABELS"));
    expect(audit).not.toHaveBeenCalled();
  });
});

describe("fixed-asset label router", () => {
  function fixture(download = vi.fn().mockResolvedValue({ buffer: Buffer.from("%PDF-1.3"), count: 2, filename: "fixed-asset-labels-2-50x25-abc.pdf" })) {
    const authorize = vi.fn().mockResolvedValue(context);
    const app = express();
    app.use(createFixedAssetLabelRouter({ authorize } as unknown as AuthService, { download } as unknown as FixedAssetLabelService));
    app.use(((error, _request, response, _next) => {
      response.status(500).json({ code: "TEST_ERROR", error: String(error) });
    }) satisfies ErrorRequestHandler);
    return { app, authorize, download };
  }

  it("downloads a PDF with the print permission and parsed filters", async () => {
    const { app, authorize, download } = fixture();
    const response = await request(app)
      .get("/fixed-asset-labels.pdf?assetIds=4,9,4&branchId=2&status=IN_STORAGE&search=%20chair%20")
      .expect(200);
    expect(response.headers["content-type"]).toBe("application/pdf");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["content-disposition"]).toBe('attachment; filename="fixed-asset-labels-2-50x25-abc.pdf"');
    expect(authorize).toHaveBeenCalledWith({ sid: undefined, permission: "fixed_assets.print", requireCsrf: false });
    expect(download).toHaveBeenCalledWith(context, { assetIds: [4n, 9n], branchId: 2n, status: "IN_STORAGE", search: "chair" });
  });

  it("rejects bad filters and maps label errors to 422", async () => {
    const { app } = fixture();
    await request(app).get("/fixed-asset-labels.pdf?assetIds=1,x").expect(400);
    await request(app).get("/fixed-asset-labels.pdf?status=VOIDED").expect(400);
    const tooMany = Array.from({ length: MAX_FIXED_ASSET_LABELS + 1 }, (_, index) => index + 1).join(",");
    await request(app).get(`/fixed-asset-labels.pdf?assetIds=${tooMany}`).expect(400);
    for (const reason of ["NO_LABELS", "TOO_MANY_LABELS", "LABEL_TOO_WIDE"] as const) {
      const failing = fixture(vi.fn().mockRejectedValue(new FixedAssetLabelError(reason)));
      await request(failing.app).get("/fixed-asset-labels.pdf").expect(422, { status: 422, code: reason });
    }
    const broken = fixture(vi.fn().mockRejectedValue(new FixedAssetLabelError("RENDER_FAILED")));
    await request(broken.app).get("/fixed-asset-labels.pdf").expect(500);
  });
});
