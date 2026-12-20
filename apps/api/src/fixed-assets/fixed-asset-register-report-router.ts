import { Router, type ErrorRequestHandler, type Request } from "express";
import { z } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { fixedAssetErrors } from "./fixed-asset-router.js";
import {
  FixedAssetRegisterReportService,
  FixedAssetRegisterReportTooLargeError,
  fixedAssetRegisterReportXlsx,
  isRegisterReportDate,
} from "./fixed-asset-register-report-service.js";

export type { FixedAssetRegisterReportService };

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const filters = {
  asOf: z.string().refine(isRegisterReportDate, { message: "asOf must be a real YYYY-MM-DD date" }),
  branchId: id.optional(),
  categoryId: id.optional(),
  status: z.enum(["IN_USE", "IN_STORAGE", "UNDER_MAINTENANCE"]).optional(),
};
const reportQuery = z.object({
  ...filters,
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const exportQuery = z.object(filters);

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

// ADR-049: the fixed-asset register as of a date, and its Excel export.
export function createFixedAssetRegisterReportRouter(auth: AuthService, service: FixedAssetRegisterReportService) {
  const router = Router();
  const authorize = (request: Request) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission: "fixed_assets.view",
      requireCsrf: false,
    });

  router.get("/fixed-asset-register-report", async (request, response) => {
    const context = await authorize(request);
    const query = reportQuery.parse(request.query);
    const report = await service.report(context, query);
    const total = report.rows.length;
    response.json({
      asOf: report.asOf,
      generatedAt: report.generatedAt,
      data: report.rows.slice((query.page - 1) * query.pageSize, query.page * query.pageSize),
      totals: report.totals,
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.ceil(total / query.pageSize),
      },
    });
  });

  router.get("/fixed-asset-register-report.xlsx", async (request, response) => {
    const context = await authorize(request);
    const query = exportQuery.parse(request.query);
    const report = await service.report(context, query);
    response.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename=fixed-asset-register-${query.asOf}.xlsx`,
    );
    response.send(fixedAssetRegisterReportXlsx(report));
  });

  const tooLarge: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof FixedAssetRegisterReportTooLargeError) {
      response.status(422).json({
        status: 422,
        code: "BUSINESS_RULE_VIOLATION",
        reason: "FIXED_ASSET_REGISTER_REPORT_TOO_LARGE",
      });
      return;
    }
    next(error);
  };
  router.use(tooLarge);
  router.use(fixedAssetErrors);
  return router;
}
