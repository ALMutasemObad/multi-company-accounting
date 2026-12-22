import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createReportRouter } from "../src/reports/report-router.js";

describe("report routes", () => {
  function fixture() {
    const authorize = vi.fn().mockResolvedValue({ userId: 1n, companyId: 2n });
    const dashboard = vi.fn().mockResolvedValue({ metrics: {} });
    const trialBalance = vi.fn().mockResolvedValue({ range: { dateFrom: "2026-01-01", dateTo: "2026-12-31" }, data: [{ accountId: "1", code: "1100", nameAr: "الصندوق", accountClass: "ASSET", debit: "100.0000", credit: "0.0000", balance: "100.0000" }], totals: { debit: "100.0000", credit: "100.0000" } });
    const companyName = vi.fn().mockResolvedValue("شركة الاختبار");
    const financialPosition = vi.fn().mockResolvedValue({ totals: {}, sections: {} });
    const incomeStatement = vi.fn().mockResolvedValue({ totals: {}, sections: {} });
    const ledger = vi.fn().mockResolvedValue({ data: [] });
    const ledgerExport = vi.fn().mockResolvedValue({
      company: { name: "شركة الاختبار" },
      baseCurrency: { id: "1", code: "SAR", nameAr: "ريال سعودي", decimals: 2 },
      subject: { id: "12", code: "CUS-000012", nameAr: "عميل الاختبار", nameEn: null, type: "CUSTOMER" },
      costCenter: null,
      range: { dateFrom: "2026-01-01", dateTo: "2026-08-11" },
      openingDebit: "0.0000", openingCredit: "0.0000", data: [],
      meta: { page: 1, pageSize: 10_000, total: 0, totalPages: 0 },
      closingDebit: "0.0000", closingCredit: "0.0000", truncated: false,
    });
    const journalReport = vi.fn().mockResolvedValue({ data: [], meta: { page: 1, pageSize: 25, total: 0, totalPages: 0 }, totals: { debit: "0.0000", credit: "0.0000" } });
    const journalReportExport = vi.fn().mockResolvedValue({ data: [], total: 0, truncated: false });
    const recordExport = vi.fn().mockResolvedValue(undefined);
    const cashFlow = vi.fn().mockResolvedValue({ range: { dateFrom: "2026-01-01", dateTo: "2026-12-31" }, company: { name: "شركة الاختبار" }, baseCurrency: { id: "1", code: "SAR", nameAr: "ريال سعودي", decimals: 2 }, sections: { operating: { netIncome: "0.0000", adjustments: [], adjustmentsTotal: "0.0000", workingCapital: [], workingCapitalTotal: "0.0000", total: "0.0000" }, investing: { rows: [], total: "0.0000" }, financing: { rows: [], total: "0.0000" } }, cash: { opening: "0.0000", netChange: "0.0000", closing: "0.0000", calculatedNetChange: "0.0000", calculatedClosing: "0.0000", difference: "0.0000", reconciled: false }, mapping: { complete: false, cashAccountCount: 0, unmappedAccounts: [] } });
    const listMappings = vi.fn().mockResolvedValue({ data: [] });
    const updateMapping = vi.fn().mockResolvedValue({ accountId: "12", code: "1210", nameAr: "معدات", nameEn: null, accountClass: "ASSET", normalBalance: "DEBIT", classification: "INVESTING", source: "EXPLICIT", version: 1, editable: true });
    const summary = vi.fn().mockResolvedValue({
      range: { dateFrom: "2026-01-01", dateTo: "2026-12-31" }, filter: { status: null, basis: "LEDGER" },
      company: { name: "شركة الاختبار" }, baseCurrency: { id: "1", code: "SAR", nameAr: "ريال سعودي", decimals: 2 },
      totals: { outputTaxable: "100.0000", outputTax: "15.0000", inputTaxable: "40.0000", inputTax: "6.0000", netTaxDue: "9.0000", documentCount: 2 }, rows: [],
    });
    const activity = vi.fn().mockResolvedValue({
      range: { dateFrom: "2026-01-01", dateTo: "2026-12-31" }, filter: { costCenterId: null, basis: "POSTED_LEDGER" },
      company: { name: "شركة الاختبار" }, baseCurrency: { id: "1", code: "SAR", nameAr: "ريال سعودي", decimals: 2 },
      data: [{ costCenter: { id: "31", parentId: null, code: "CC-001", nameAr: "مشروع الاختبار", nameEn: null }, accounts: [{ accountId: "12", code: "5100", nameAr: "مصروف", nameEn: null, movementLineCount: 1, debit: "10.0000", credit: "0.0000", net: "10.0000" }], totals: { movementLineCount: 1, debit: "10.0000", credit: "0.0000", net: "10.0000" } }],
      totals: { costCenterCount: 1, accountCount: 1, movementLineCount: 1, debit: "10.0000", credit: "0.0000", net: "10.0000" },
    });
    const app = express();
    app.use(express.json());
    app.use("/api/v1", createReportRouter({ authorize } as any, { dashboard, trialBalance, companyName, financialPosition, incomeStatement, ledger, ledgerExport, journalReport, journalReportExport, recordExport } as any, { cashFlow, listMappings, updateMapping } as any, { summary } as any, { activity } as any));
    return { app, authorize, dashboard, trialBalance, financialPosition, incomeStatement, ledger, ledgerExport, journalReport, journalReportExport, recordExport, cashFlow, listMappings, updateMapping, summary, activity };
  }

  it("requires the dedicated dashboard permission and forwards the company context", async () => {
    const { app, authorize, dashboard } = fixture();
    await request(app).get("/api/v1/reports/dashboard?dateFrom=2026-01-01&dateTo=2026-12-31").set("Cookie", "sid=test-session").expect(200);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ sid: "test-session", permission: "dashboard.view" }));
    expect(dashboard).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, { dateFrom: "2026-01-01", dateTo: "2026-12-31" });
  });

  it("serves indirect cash flow and protects mapping changes with dedicated permissions and CSRF", async () => {
    const { app, authorize, cashFlow, listMappings, updateMapping } = fixture();
    await request(app).get("/api/v1/reports/cash-flow?dateFrom=2026-01-01&dateTo=2026-12-31").expect(200);
    await request(app).get("/api/v1/reports/cash-flow/mappings").expect(200);
    await request(app).put("/api/v1/reports/cash-flow/mappings/12").set("X-CSRF-Token", "csrf").send({ classification: "INVESTING", version: 0 }).expect(200);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.cash_flow.view", requireCsrf: false }));
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.cash_flow.manage", requireCsrf: true, csrfToken: "csrf" }));
    expect(cashFlow).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, { dateFrom: "2026-01-01", dateTo: "2026-12-31" });
    expect(listMappings).toHaveBeenCalled();
    expect(updateMapping).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, 12n, { classification: "INVESTING", version: 0 });
  });

  it("serves and exports the tax summary with dedicated permissions", async () => {
    const { app, authorize, summary, recordExport } = fixture();
    await request(app).get("/api/v1/reports/tax-summary?dateFrom=2026-01-01&dateTo=2026-12-31&status=POSTED").expect(200);
    const exported = await request(app).get("/api/v1/reports/tax-summary/export/csv?dateFrom=2026-01-01&dateTo=2026-12-31").expect(200);
    expect(exported.headers["content-type"]).toContain("text/csv");
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.tax_summary.view", requireCsrf: false }));
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.financial_statements.export", requireCsrf: false }));
    expect(summary).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, { dateFrom: "2026-01-01", dateTo: "2026-12-31", status: "POSTED" });
    expect(recordExport).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, "TAX_SUMMARY", "CSV", { dateFrom: "2026-01-01", dateTo: "2026-12-31" });
  });

  it("serves and audits cost-center activity exports with dedicated permissions", async () => {
    const { app, authorize, activity, recordExport } = fixture();
    await request(app).get("/api/v1/reports/cost-centers?dateFrom=2026-01-01&dateTo=2026-12-31&costCenterId=31").expect(200);
    const exported = await request(app).get("/api/v1/reports/cost-centers/export/csv?dateFrom=2026-01-01&dateTo=2026-12-31&costCenterId=31").expect(200);
    expect(exported.headers["content-type"]).toContain("text/csv");
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.cost_centers.view", requireCsrf: false }));
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.cost_centers.export", requireCsrf: false }));
    expect(activity).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, { dateFrom: "2026-01-01", dateTo: "2026-12-31", costCenterId: 31n });
    expect(recordExport).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, "COST_CENTER_ACTIVITY", "CSV", { dateFrom: "2026-01-01", dateTo: "2026-12-31", costCenterId: 31n });
  });

  it("rejects report ranges longer than 366 days", async () => {
    const { app, trialBalance } = fixture();
    await request(app).get("/api/v1/reports/trial-balance?dateFrom=2025-01-01&dateTo=2026-12-31").expect(400);
    expect(trialBalance).not.toHaveBeenCalled();
  });

  it("protects the financial statements and ledger with dedicated permissions", async () => {
    const { app, authorize, financialPosition, incomeStatement, ledger } = fixture();
    await request(app).get("/api/v1/reports/financial-position?asOf=2026-08-11").expect(200);
    await request(app).get("/api/v1/reports/income-statement?dateFrom=2026-01-01&dateTo=2026-08-11").expect(200);
    await request(app).get("/api/v1/reports/ledger?accountId=1&dateFrom=2026-01-01&dateTo=2026-08-11").expect(200);
    await request(app).get("/api/v1/reports/ledger?accountId=1&costCenterId=31&dateFrom=2026-01-01&dateTo=2026-08-11").expect(200);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.financial_position.view" }));
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.income_statement.view" }));
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.ledger.view" }));
    expect(financialPosition).toHaveBeenCalled(); expect(incomeStatement).toHaveBeenCalled(); expect(ledger).toHaveBeenCalled();
  });

  it("requires both comparison dates and exactly one ledger subject", async () => {
    const { app, incomeStatement, ledger } = fixture();
    await request(app).get("/api/v1/reports/income-statement?dateFrom=2026-01-01&dateTo=2026-08-11&compareDateFrom=2025-01-01").expect(400);
    await request(app).get("/api/v1/reports/ledger?accountId=1&customerId=2&dateFrom=2026-01-01&dateTo=2026-08-11").expect(400);
    await request(app).get("/api/v1/reports/ledger?customerId=2&costCenterId=31&dateFrom=2026-01-01&dateTo=2026-08-11").expect(400);
    expect(incomeStatement).not.toHaveBeenCalled(); expect(ledger).not.toHaveBeenCalled();
  });

  it("filters and paginates the journal report with its dedicated permission", async () => {
    const { app, authorize, journalReport } = fixture();
    await request(app).get("/api/v1/reports/journal?dateFrom=2026-01-01&dateTo=2026-08-11&documentType=INVENTORY_ADJUSTMENT&status=POSTED&accountId=12&search=صيانة&page=2&pageSize=10").expect(200);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.journal.view" }));
    expect(journalReport).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, expect.objectContaining({ documentType: "INVENTORY_ADJUSTMENT", status: "POSTED", accountId: 12n, search: "صيانة", page: 2, pageSize: 10 }));
    await request(app).get("/api/v1/reports/journal?dateFrom=2026-01-01&dateTo=2026-08-11&documentType=PURCHASE_DEBIT_NOTE").expect(200);
  });

  it("exports a UTF-8 journal CSV and records the export", async () => {
    const { app, authorize, journalReportExport, recordExport } = fixture();
    journalReportExport.mockResolvedValueOnce({ data: [{ documentNumber: "JV-1", documentType: "MANUAL_JOURNAL", documentDate: "2026-01-01", status: "POSTED", entryNumber: 1, entryDate: "2026-01-01", description: "قيد افتتاحي", debitTotal: "100.0000", creditTotal: "100.0000", balanced: true }], total: 1, truncated: false });
    const response = await request(app).get("/api/v1/reports/journal/csv?dateFrom=2026-01-01&dateTo=2026-08-11").expect(200);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.journal.export" }));
    expect(response.headers["content-type"]).toContain("text/csv");
    expect(response.headers["x-total-count"]).toBe("1");
    expect(journalReportExport).toHaveBeenCalled();
    expect(recordExport).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, "JOURNAL_REPORT", "CSV", expect.any(Object));
  });

  it("exports an audited account statement with a dedicated permission", async () => {
    const { app, authorize, ledgerExport, recordExport } = fixture();
    const response = await request(app).get("/api/v1/reports/ledger/csv?customerId=12&dateFrom=2026-01-01&dateTo=2026-08-11").expect(200);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.ledger.export" }));
    expect(response.headers["content-type"]).toContain("text/csv");
    expect(response.headers["x-total-count"]).toBe("0");
    expect(response.headers["x-result-truncated"]).toBe("false");
    expect(ledgerExport).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, expect.objectContaining({ customerId: 12n }));
    expect(recordExport).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, "LEDGER_ACCOUNT_STATEMENT", "CSV", expect.any(Object));
  });

  it("exports the trial balance in every format with the export permission and audit", async () => {
    const { app, authorize, trialBalance, recordExport } = fixture();
    for (const format of ["csv", "xlsx", "pdf"]) {
      const exported = await request(app).get(`/api/v1/reports/trial-balance/export/${format}?dateFrom=2026-01-01&dateTo=2026-12-31&branchId=7`).expect(200);
      expect(exported.headers["content-disposition"]).toContain(`trial-balance-2026-01-01-2026-12-31.${format}`);
      if (format === "csv") expect(exported.text).toContain("ميزان المراجعة");
    }
    await request(app).get("/api/v1/reports/trial-balance/export/docx?dateFrom=2026-01-01&dateTo=2026-12-31").expect(400);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permission: "reports.financial_statements.export", requireCsrf: false }));
    expect(trialBalance).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, { dateFrom: "2026-01-01", dateTo: "2026-12-31", branchId: 7n });
    expect(recordExport).toHaveBeenCalledWith({ userId: 1n, companyId: 2n }, "TRIAL_BALANCE", "CSV", { dateFrom: "2026-01-01", dateTo: "2026-12-31", branchId: 7n });
    expect(recordExport).toHaveBeenCalledTimes(3);
  });
});
