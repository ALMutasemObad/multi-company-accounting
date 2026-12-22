import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { InventoryCountError, type InventoryCountService } from "../inventory/inventory-count/inventory-count-service.js";
import { openApiRequestBodySchemas as bodies } from "../generated/openapi-request-guards.js";
import { CashFlowError, type CashFlowService } from "./cash-flow-service.js";
import { CostCenterActivityError, type CostCenterActivityService } from "./cost-center-activity-service.js";
import { TaxSummaryError, type TaxSummaryService } from "./tax-summary-service.js";
import { ReportError, ReportService } from "./report-service.js";
import { inventoryCountReportPdf } from "./inventory-count-report-pdf.js";
import { costCenterActivityTable, financialPositionTable, incomeStatementTable, indirectCashFlowTable, journalReportToCsv, ledgerReportTable, reportExportContent, reportExportContentType, tableToCsv, tableToPdf, tableToXlsx, taxSummaryTable, trialBalanceTable } from "./financial-statement-exporter.js";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().regex(/^[1-9]\d*$/).transform(BigInt);
const queryBoolean = z.preprocess((value) => value === "true" ? true : value === "false" ? false : value, z.boolean()).optional();
const query = z.object({ dateFrom: isoDate, dateTo: isoDate })
  .refine((value) => value.dateFrom <= value.dateTo, { message: "dateFrom must be before or equal to dateTo" })
  .refine((value) => (Date.parse(`${value.dateTo}T00:00:00Z`) - Date.parse(`${value.dateFrom}T00:00:00Z`)) / 86_400_000 <= 365, { message: "Report range cannot exceed 366 days" });
const taxSummaryQuery = query.and(z.object({ status: z.enum(["POSTED", "REVERSED", "DRAFT", "CANCELLED"]).optional() }));
const financialPositionQuery = z.object({ asOf: isoDate, compareAsOf: isoDate.optional(), includeZeroBalances: queryBoolean });
const incomeStatementQuery = z.object({ dateFrom: isoDate, dateTo: isoDate, compareDateFrom: isoDate.optional(), compareDateTo: isoDate.optional(), includeZeroBalances: queryBoolean, branchId: id.optional() })
  .refine((value) => value.dateFrom <= value.dateTo, { message: "dateFrom must be before or equal to dateTo" })
  .refine((value) => (value.compareDateFrom == null) === (value.compareDateTo == null), { message: "Both comparison dates are required" })
  .refine((value) => !value.compareDateFrom || value.compareDateFrom <= value.compareDateTo!, { message: "compareDateFrom must be before or equal to compareDateTo" })
  .refine((value) => (Date.parse(`${value.dateTo}T00:00:00Z`) - Date.parse(`${value.dateFrom}T00:00:00Z`)) / 86_400_000 <= 365, { message: "Report range cannot exceed 366 days" })
  .refine((value) => !value.compareDateFrom || (Date.parse(`${value.compareDateTo}T00:00:00Z`) - Date.parse(`${value.compareDateFrom}T00:00:00Z`)) / 86_400_000 <= 365, { message: "Comparison range cannot exceed 366 days" });
const branchQuery = query.and(z.object({ branchId: id.optional() }));
const costCenterActivityQuery = query.and(z.object({ costCenterId: id.optional() }));
const ledgerQuery = query.and(z.object({ accountId: id.optional(), customerId: id.optional(), supplierId: id.optional(), costCenterId: id.optional(), branchId: id.optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50) }))
  .refine((value) => [value.accountId, value.customerId, value.supplierId].filter((item) => item != null).length === 1, { message: "Exactly one report subject is required" })
  .refine((value) => value.costCenterId == null || value.accountId != null, { message: "costCenterId is only available for ledger accounts" });
const journalQuery = query.and(z.object({
  documentType: z.enum(["MANUAL_JOURNAL", "INVENTORY_ADJUSTMENT", "RECEIPT", "PAYMENT", "SALES_INVOICE", "SALES_CREDIT_NOTE", "PURCHASE_INVOICE", "PURCHASE_DEBIT_NOTE", "PERIOD_CLOSE"]).optional(),
  status: z.enum(["POSTED", "REVERSED"]).optional(),
  accountId: id.optional(), branchId: id.optional(), search: z.string().trim().min(1).max(200).optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25),
}));
const inventoryCountListQuery = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) });
function sid(request: Request) {
  return Object.fromEntries((request.headers.cookie ?? "").split(";").map((value) => value.trim().split("=", 2)).filter(([key, value]) => key && value)).sid;
}
export function createReportRouter(auth: AuthService, service: ReportService, cashFlow?: CashFlowService, taxSummary?: TaxSummaryService, costCenterActivity?: CostCenterActivityService, inventoryCount?: InventoryCountService) {
  const router = Router();
  const authorize = (request: Request, permission: string, requireCsrf = false) => auth.authorize({ sid: sid(request), csrfToken: request.header("X-CSRF-Token") ?? undefined, permission, requireCsrf });
  if (inventoryCount) {
    router.get("/reports/inventory-counts", async (request, response) => {
      const context = await authorize(request, "inventory_counts.manage");
      const parameters = inventoryCountListQuery.parse(request.query);
      const result = await inventoryCount.listSessions(context, parameters);
      response.json({ data: result.data, meta: { ...parameters, total: result.total, totalPages: Math.ceil(result.total / parameters.pageSize) } });
    });
    router.get("/reports/inventory-counts/:sessionId/pdf", async (request, response) => {
      const context = await authorize(request, "inventory_counts.manage");
      const sessionId = id.parse(request.params.sessionId);
      const report = await inventoryCount.report(context, sessionId);
      const content = await inventoryCountReportPdf(report, await service.companyName(context));
      await service.recordInventoryCountExport(context, report.session.id, report.rows.length);
      response.setHeader("Content-Type", "application/pdf");
      response.setHeader("Content-Disposition", `inline; filename="inventory-count-${report.session.id}.pdf"`);
      response.setHeader("X-Report-Row-Count", String(report.rows.length));
      response.send(content);
    });
  }
  router.get("/reports/dashboard", async (request, response) => {
    const context = await authorize(request, "dashboard.view");
    response.json(await service.dashboard(context, query.parse(request.query)));
  });
  router.get("/reports/trial-balance", async (request, response) => {
    const context = await authorize(request, "reports.trial_balance.view");
    response.json(await service.trialBalance(context, branchQuery.parse(request.query)));
  });
  router.get("/reports/trial-balance/export/:format", async (request, response) => {
    const context = await authorize(request, "reports.financial_statements.export");
    const format = z.enum(["csv", "xlsx", "pdf"]).parse(request.params.format);
    const parameters = branchQuery.parse(request.query);
    const report = await service.trialBalance(context, parameters);
    const companyName = await service.companyName(context);
    const content = await reportExportContent(trialBalanceTable(report, companyName), format, "ميزان المراجعة", `ميزان المراجعة من ${report.range.dateFrom} إلى ${report.range.dateTo}`, companyName);
    await service.recordExport(context, "TRIAL_BALANCE", format.toUpperCase(), parameters);
    response.setHeader("Content-Type", reportExportContentType(format));
    response.setHeader("Content-Disposition", `attachment; filename="trial-balance-${report.range.dateFrom}-${report.range.dateTo}.${format}"`);
    response.send(content);
  });
  if (cashFlow) {
    router.get("/reports/cash-flow", async (request, response) => {
      const context = await authorize(request, "reports.cash_flow.view");
      response.json(await cashFlow.cashFlow(context, query.parse(request.query)));
    });
    router.get("/reports/cash-flow/mappings", async (request, response) => {
      const context = await authorize(request, "reports.cash_flow.view");
      response.json(await cashFlow.listMappings(context));
    });
    router.put("/reports/cash-flow/mappings/:accountId", async (request, response) => {
      const context = await authorize(request, "reports.cash_flow.manage", true);
      response.json(await cashFlow.updateMapping(context, id.parse(request.params.accountId), bodies.updateCashFlowMapping.parse(request.body)));
    });
    router.get("/reports/cash-flow/export/:format", async (request, response) => {
      const context = await authorize(request, "reports.financial_statements.export");
      const format = z.enum(["csv", "xlsx", "pdf"]).parse(request.params.format);
      const parameters = query.parse(request.query);
      const report = await cashFlow.cashFlow(context, parameters);
      const table = indirectCashFlowTable(report);
      const content = format === "csv" ? tableToCsv(table) : format === "xlsx" ? tableToXlsx(table, "التدفق النقدي") : await tableToPdf(table, `قائمة التدفق النقدي من ${report.range.dateFrom} إلى ${report.range.dateTo}`, report.company.name);
      await service.recordExport(context, "INDIRECT_CASH_FLOW", format.toUpperCase(), parameters);
      response.setHeader("Content-Type", format === "csv" ? "text/csv; charset=utf-8" : format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf");
      response.setHeader("Content-Disposition", `attachment; filename="cash-flow-${report.range.dateFrom}-${report.range.dateTo}.${format}"`);
      response.send(content);
    });
  }
  if (taxSummary) {
    router.get("/reports/tax-summary", async (request, response) => {
      const context = await authorize(request, "reports.tax_summary.view");
      response.json(await taxSummary.summary(context, taxSummaryQuery.parse(request.query)));
    });
    router.get("/reports/tax-summary/export/:format", async (request, response) => {
      const context = await authorize(request, "reports.financial_statements.export");
      const format = z.enum(["csv", "xlsx", "pdf"]).parse(request.params.format);
      const parameters = taxSummaryQuery.parse(request.query);
      const report = await taxSummary.summary(context, parameters);
      const table = taxSummaryTable(report);
      const content = format === "csv" ? tableToCsv(table) : format === "xlsx" ? tableToXlsx(table, "ملخص الضريبة") : await tableToPdf(table, `ملخص الضريبة من ${report.range.dateFrom} إلى ${report.range.dateTo}`, report.company.name);
      await service.recordExport(context, "TAX_SUMMARY", format.toUpperCase(), parameters);
      response.setHeader("Content-Type", format === "csv" ? "text/csv; charset=utf-8" : format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf");
      response.setHeader("Content-Disposition", `attachment; filename="tax-summary-${report.range.dateFrom}-${report.range.dateTo}.${format}"`);
      response.send(content);
    });
  }
  if (costCenterActivity) {
    router.get("/reports/cost-centers", async (request, response) => {
      const context = await authorize(request, "reports.cost_centers.view");
      response.json(await costCenterActivity.activity(context, costCenterActivityQuery.parse(request.query)));
    });
    router.get("/reports/cost-centers/export/:format", async (request, response) => {
      const context = await authorize(request, "reports.cost_centers.export");
      const format = z.enum(["csv", "xlsx", "pdf"]).parse(request.params.format);
      const parameters = costCenterActivityQuery.parse(request.query);
      const report = await costCenterActivity.activity(context, parameters);
      const table = costCenterActivityTable(report);
      const content = format === "csv" ? tableToCsv(table) : format === "xlsx" ? tableToXlsx(table, "حركة مراكز التكلفة") : await tableToPdf(table, `حركة مراكز التكلفة من ${report.range.dateFrom} إلى ${report.range.dateTo}`, report.company.name);
      await service.recordExport(context, "COST_CENTER_ACTIVITY", format.toUpperCase(), parameters);
      response.setHeader("Content-Type", format === "csv" ? "text/csv; charset=utf-8" : format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf");
      response.setHeader("Content-Disposition", `attachment; filename="cost-center-activity-${report.range.dateFrom}-${report.range.dateTo}.${format}"`);
      response.send(content);
    });
  }
  router.get("/reports/journal", async (request, response) => {
    const context = await authorize(request, "reports.journal.view");
    response.json(await service.journalReport(context, journalQuery.parse(request.query)));
  });
  router.get("/reports/journal/csv", async (request, response) => {
    const context = await authorize(request, "reports.journal.export");
    const parsed = journalQuery.parse({ ...request.query, page: 1, pageSize: 25 });
    const { page: _page, pageSize: _pageSize, ...parameters } = parsed;
    const report = await service.journalReportExport(context, parameters);
    await service.recordExport(context, "JOURNAL_REPORT", "CSV", parameters);
    response.setHeader("Content-Type", "text/csv; charset=utf-8");
    response.setHeader("Content-Disposition", `attachment; filename="journal-report-${parameters.dateFrom}-${parameters.dateTo}.csv"`);
    response.setHeader("X-Total-Count", report.total.toString());
    response.setHeader("X-Result-Truncated", String(report.truncated));
    response.send(journalReportToCsv(report.data));
  });
  router.get("/reports/financial-position", async (request, response) => {
    const context = await authorize(request, "reports.financial_position.view");
    response.json(await service.financialPosition(context, financialPositionQuery.parse(request.query)));
  });
  router.get("/reports/income-statement", async (request, response) => {
    const context = await authorize(request, "reports.income_statement.view");
    response.json(await service.incomeStatement(context, incomeStatementQuery.parse(request.query)));
  });
  router.get("/reports/ledger", async (request, response) => {
    const context = await authorize(request, "reports.ledger.view");
    response.json(await service.ledger(context, ledgerQuery.parse(request.query)));
  });
  router.get("/reports/ledger/:format", async (request, response) => {
    const context = await authorize(request, "reports.ledger.export");
    const format = z.enum(["csv", "xlsx", "pdf"]).parse(request.params.format);
    const parsed = ledgerQuery.parse({ ...request.query, page: 1, pageSize: 100 });
    const { page: _page, pageSize: _pageSize, ...parameters } = parsed;
    const report = await service.ledgerExport(context, parameters);
    const table = ledgerReportTable(report);
    const title = `كشف حساب ${report.subject.code} من ${report.range.dateFrom} إلى ${report.range.dateTo}`;
    const content = format === "csv" ? tableToCsv(table) : format === "xlsx" ? tableToXlsx(table, "كشف الحساب") : await tableToPdf(table, title, report.company.name);
    await service.recordExport(context, "LEDGER_ACCOUNT_STATEMENT", format.toUpperCase(), parameters);
    response.setHeader("Content-Type", format === "csv" ? "text/csv; charset=utf-8" : format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf");
    response.setHeader("Content-Disposition", `attachment; filename="account-statement-${report.range.dateFrom}-${report.range.dateTo}.${format}"`);
    response.setHeader("X-Total-Count", report.meta.total.toString());
    response.setHeader("X-Result-Truncated", String(report.truncated));
    response.send(content);
  });
  router.get("/reports/financial-position/:format", async (request, response) => {
    const context = await authorize(request, "reports.financial_statements.export");
    const format = z.enum(["csv", "xlsx", "pdf"]).parse(request.params.format);
    const parameters = financialPositionQuery.parse(request.query);
    const report = await service.financialPosition(context, parameters);
    const table = financialPositionTable(report);
    const content = format === "csv" ? tableToCsv(table) : format === "xlsx" ? tableToXlsx(table, "المركز المالي") : await tableToPdf(table, `المركز المالي كما في ${report.asOf}`, report.company.name);
    await service.recordExport(context, "FINANCIAL_POSITION", format.toUpperCase(), parameters);
    response.setHeader("Content-Type", format === "csv" ? "text/csv; charset=utf-8" : format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf");
    response.setHeader("Content-Disposition", `attachment; filename="financial-position-${report.asOf}.${format}"`);
    response.send(content);
  });
  router.get("/reports/income-statement/:format", async (request, response) => {
    const context = await authorize(request, "reports.financial_statements.export");
    const format = z.enum(["csv", "xlsx", "pdf"]).parse(request.params.format);
    const parameters = incomeStatementQuery.parse(request.query);
    const report = await service.incomeStatement(context, parameters);
    const table = incomeStatementTable(report);
    const content = format === "csv" ? tableToCsv(table) : format === "xlsx" ? tableToXlsx(table, "قائمة الدخل") : await tableToPdf(table, `قائمة الدخل من ${report.range.dateFrom} إلى ${report.range.dateTo}`, report.company.name);
    await service.recordExport(context, "INCOME_STATEMENT", format.toUpperCase(), parameters);
    response.setHeader("Content-Type", format === "csv" ? "text/csv; charset=utf-8" : format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf");
    response.setHeader("Content-Disposition", `attachment; filename="income-statement-${report.range.dateFrom}-${report.range.dateTo}.${format}"`);
    response.send(content);
  });
  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof ReportError) {
      const status = error.reason === "BRANCH_ACCESS_DENIED" ? 403 : 404;
      response.status(status).json({ status, code: status === 403 ? "FORBIDDEN" : error.reason, ...(status === 403 ? { reason: error.reason } : {}) });
      return;
    }
    if (error instanceof InventoryCountError) {
      const status = error.reason === "NOT_FOUND" ? 404 : 422;
      response.status(status).json({ status, code: "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    if (error instanceof CashFlowError) {
      const status = error.reason === "NOT_FOUND" ? 404 : error.reason === "VERSION_CONFLICT" ? 409 : 422;
      response.status(status).json({ status, code: "BUSINESS_RULE_VIOLATION", reason: error.reason });
      return;
    }
    if (error instanceof TaxSummaryError) {
      response.status(404).json({ status: 404, code: error.reason });
      return;
    }
    if (error instanceof CostCenterActivityError) {
      response.status(404).json({ status: 404, code: error.reason });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
