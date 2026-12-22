import { Router, type ErrorRequestHandler, type Request } from "express";
import { z } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { fixedAssetErrors } from "./fixed-asset-router.js";
import {
  FixedAssetExpiriesReportTooLargeError,
  FixedAssetExpiriesService,
  fixedAssetExpiriesXlsx,
} from "./fixed-asset-expiries-service.js";

export type { FixedAssetExpiriesService };

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const filters = {
  withinDays: z.coerce.number().int().min(0).max(365).default(60),
  includeExpired: z.enum(["true", "false"]).transform((value) => value === "true").default(false),
  branchId: id.optional(),
  categoryId: id.optional(),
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

// ADR-103: warranties and insurance policies ending soon, and the Excel export.
export function createFixedAssetExpiriesRouter(auth: AuthService, service: FixedAssetExpiriesService) {
  const router = Router();
  const authorize = (request: Request) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission: "fixed_assets.view",
      requireCsrf: false,
    });

  router.get("/reports/fixed-asset-expiries", async (request, response) => {
    const context = await authorize(request);
    const query = reportQuery.parse(request.query);
    const report = await service.report(context, query);
    const total = report.rows.length;
    response.json({
      asOf: report.asOf,
      withinDays: report.withinDays,
      includeExpired: report.includeExpired,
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

  router.get("/reports/fixed-asset-expiries.xlsx", async (request, response) => {
    const context = await authorize(request);
    const query = exportQuery.parse(request.query);
    const report = await service.report(context, query);
    response.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename=fixed-asset-expiries-${report.asOf}.xlsx`,
    );
    response.send(fixedAssetExpiriesXlsx(report));
  });

  const tooLarge: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof FixedAssetExpiriesReportTooLargeError) {
      response.status(422).json({
        status: 422,
        code: "BUSINESS_RULE_VIOLATION",
        reason: "FIXED_ASSET_EXPIRIES_REPORT_TOO_LARGE",
      });
      return;
    }
    next(error);
  };
  router.use(tooLarge);
  router.use(fixedAssetErrors);
  return router;
}
