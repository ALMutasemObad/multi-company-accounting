import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createCollectionFollowUpRouter } from "../src/sales/collection-follow-up-router.js";
import { createChequeRouter } from "../src/treasury/cheque-router.js";

describe("collections and cheques export routes", () => {
  function fixture() {
    const authorize = vi.fn().mockResolvedValue({ userId: 1n, companyId: 2n });
    const exportOverview = vi.fn().mockImplementation(async (_context: unknown, _input: unknown, format: string) => ({
      content: Buffer.from(`overview-${format}`),
      filename: `collections-overview-2026-12-31.${format}`,
    }));
    const exportRegister = vi.fn().mockImplementation(async (_context: unknown, _input: unknown, format: string) => ({
      content: Buffer.from(`cheques-${format}`),
      filename: `cheques.${format}`,
      rowCount: 1,
    }));
    const app = express();
    app.use(express.json());
    app.use("/api/v1", createCollectionFollowUpRouter({ authorize } as any, { exportOverview } as any));
    app.use("/api/v1", createChequeRouter({ authorize } as any, { exportRegister } as any));
    return { app, authorize, exportOverview, exportRegister };
  }

  it("exports the collections overview with the view permission and screen date", async () => {
    const { app, authorize, exportOverview } = fixture();
    for (const format of ["csv", "xlsx", "pdf"]) {
      const exported = await request(app).get(`/api/v1/collections/overview/export/${format}?asOf=2026-12-31`).expect(200);
      expect(exported.headers["content-disposition"]).toContain(`collections-overview-2026-12-31.${format}`);
    }
    await request(app).get("/api/v1/collections/overview/export/docx?asOf=2026-12-31").expect(400);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "collections.view", requireCsrf: false }));
    expect(exportOverview).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, { asOf: "2026-12-31" }, "csv");
  });

  it("exports the cheque register with the view permission and screen filters, not the page", async () => {
    const { app, authorize, exportRegister } = fixture();
    for (const format of ["csv", "xlsx", "pdf"]) {
      const exported = await request(app).get(`/api/v1/cheques/export/${format}?direction=INCOMING&status=PENDING&page=3&pageSize=10`).expect(200);
      expect(exported.headers["content-disposition"]).toContain(`cheques.${format}`);
    }
    await request(app).get("/api/v1/cheques/export/docx").expect(400);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "cheques.view", requireCsrf: false }));
    expect(exportRegister).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, { direction: "INCOMING", status: "PENDING" }, "csv");
  });
});
