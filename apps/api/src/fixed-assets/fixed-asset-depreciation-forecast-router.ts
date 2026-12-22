import { Router, type ErrorRequestHandler, type Request } from "express";
import { z } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { isDepreciationMonth } from "./fixed-asset-depreciation-calculator.js";
import {
  FixedAssetDepreciationForecastService,
  FixedAssetDepreciationForecastTooLargeError,
  fixedAssetDepreciationForecastXlsx,
} from "./fixed-asset-depreciation-forecast-service.js";
import { fixedAssetErrors } from "./fixed-asset-router.js";

export type { FixedAssetDepreciationForecastService };

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const query = z.object({
  fromMonth: z.string().refine(isDepreciationMonth, { message: "fromMonth must be YYYY-MM" }).optional(),
  months: z.coerce.number().int().min(1).max(60).default(12),
  branchId: id.optional(),
  categoryId: id.optional(),
});

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

// ADR-102: the read-only depreciation forecast and its Excel export.
export function createFixedAssetDepreciationForecastRouter(
  auth: AuthService,
  service: FixedAssetDepreciationForecastService,
) {
  const router = Router();
  const authorize = (request: Request) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission: "fixed_assets.view",
      requireCsrf: false,
    });

  router.get("/reports/fixed-asset-depreciation-forecast", async (request, response) => {
    const context = await authorize(request);
    response.json(await service.forecast(context, query.parse(request.query)));
  });

  router.get("/reports/fixed-asset-depreciation-forecast.xlsx", async (request, response) => {
    const context = await authorize(request);
    const report = await service.forecast(context, query.parse(request.query));
    response.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename=fixed-asset-depreciation-forecast-${report.fromMonth}.xlsx`,
    );
    response.send(fixedAssetDepreciationForecastXlsx(report));
  });

  const tooLarge: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof FixedAssetDepreciationForecastTooLargeError) {
      response.status(422).json({
        status: 422,
        code: "BUSINESS_RULE_VIOLATION",
        reason: "FIXED_ASSET_DEPRECIATION_FORECAST_TOO_LARGE",
      });
      return;
    }
    next(error);
  };
  router.use(tooLarge);
  router.use(fixedAssetErrors);
  return router;
}
