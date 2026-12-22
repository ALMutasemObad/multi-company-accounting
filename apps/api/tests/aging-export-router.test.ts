import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createPurchaseInvoiceRouter } from "../src/purchases/purchase-invoice-router.js";
import { createSalesInvoiceRouter } from "../src/sales/sales-invoice-router.js";

const buckets = { current: "10.0000", days1To30: "20.0000", days31To60: "30.0000", days61To90: "40.0000", daysOver90: "50.0000", total: "150.0000" };

describe("aging report export routes", () => {
  function fixture() {
    const authorize = vi.fn().mockResolvedValue({ userId: 1n, companyId: 2n });
    const receivablesAging = vi.fn().mockResolvedValue({
      asOf: "2026-12-31", baseCurrency: { id: "1", code: "SAR", nameAr: "ريال سعودي", decimals: 2 },
      data: [{ customerId: "9", customerCode: "CUS-1", customerName: "عميل الاختبار", ...buckets, invoices: [{ id: "1", documentNumber: "SI-1" }] }],
      totals: buckets,
    });
    const payablesAging = vi.fn().mockResolvedValue({
      asOf: "2026-12-31", baseCurrency: { id: "1", code: "SAR", nameAr: "ريال سعودي", decimals: 2 },
      data: [{ supplierId: "8", supplierCode: "SUP-1", supplierName: "مورد الاختبار", ...buckets, invoices: [{ id: "2", documentNumber: "PI-1" }] }],
      totals: buckets,
    });
    const recordExport = vi.fn().mockResolvedValue(undefined);
    const companyName = vi.fn().mockResolvedValue("شركة الاختبار");
    const app = express();
    app.use(express.json());
    app.use("/api/v1", createSalesInvoiceRouter({ authorize } as any, { receivablesAging } as any, { recordExport, companyName }));
    app.use("/api/v1", createPurchaseInvoiceRouter({ authorize } as any, { payablesAging } as any, { recordExport, companyName }));
    return { app, authorize, receivablesAging, payablesAging, recordExport };
  }

  it("exports receivables aging in every format with the screen filters and audit", async () => {
    const { app, authorize, receivablesAging, recordExport } = fixture();
    for (const format of ["csv", "xlsx", "pdf"]) {
      const exported = await request(app).get(`/api/v1/reports/receivables-aging/export/${format}?asOf=2026-12-31&customerId=9`).expect(200);
      expect(exported.headers["content-disposition"]).toContain(`receivables-aging-2026-12-31.${format}`);
      if (format === "csv") expect(exported.text).toContain("أعمار الذمم المدينة");
    }
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.financial_statements.export", requireCsrf: false }));
    expect(receivablesAging).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, { asOf: "2026-12-31", customerId: 9n });
    expect(recordExport).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, "RECEIVABLES_AGING", "CSV", { asOf: "2026-12-31", customerId: 9n });
  });

  it("exports payables aging in every format with the screen filters and audit", async () => {
    const { app, authorize, payablesAging, recordExport } = fixture();
    for (const format of ["csv", "xlsx", "pdf"]) {
      const exported = await request(app).get(`/api/v1/reports/payables-aging/export/${format}?asOf=2026-12-31&supplierId=8`).expect(200);
      expect(exported.headers["content-disposition"]).toContain(`payables-aging-2026-12-31.${format}`);
      if (format === "csv") expect(exported.text).toContain("أعمار الذمم الدائنة");
    }
    await request(app).get("/api/v1/reports/payables-aging/export/docx?asOf=2026-12-31").expect(400);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.financial_statements.export", requireCsrf: false }));
    expect(payablesAging).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, { asOf: "2026-12-31", supplierId: 8n });
    expect(recordExport).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, "PAYABLES_AGING", "PDF", { asOf: "2026-12-31", supplierId: 8n });
  });
});
