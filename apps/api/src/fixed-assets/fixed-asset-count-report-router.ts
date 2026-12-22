import { Router, type Request } from "express";
import { z } from "zod";
import type { AuthService } from "../auth/auth-service.js";
import { fixedAssetErrors } from "./fixed-asset-router.js";
import {
  FixedAssetCountReportService,
  fixedAssetCountReportPdf,
  fixedAssetCountReportXlsx,
} from "./fixed-asset-count-report-service.js";

export type { FixedAssetCountReportService };

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

// ADR-101: the count report and its Excel and PDF forms, for a count in any state.
export function createFixedAssetCountReportRouter(
  auth: AuthService,
  service: FixedAssetCountReportService,
) {
  const router = Router();
  const generate = async (request: Request) => {
    const context = await auth.authorize({
      sid: sid(request),
      permission: "fixed_assets.view",
      requireCsrf: false,
    });
    const countId = id.parse(request.params.countId);
    return { context, report: await service.report(context, countId) };
  };

  router.get("/fixed-asset-counts/:countId/report", async (request, response) => {
    response.json((await generate(request)).report);
  });

  router.get("/fixed-asset-counts/:countId/report.xlsx", async (request, response) => {
    const { report } = await generate(request);
    response.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename=fixed-asset-count-${report.count.code}.xlsx`,
    );
    response.send(fixedAssetCountReportXlsx(report));
  });

  router.get("/fixed-asset-counts/:countId/report.pdf", async (request, response) => {
    const { context, report } = await generate(request);
    const pdf = await fixedAssetCountReportPdf(report, await service.companyName(context));
    response.setHeader("Content-Type", "application/pdf");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename=fixed-asset-count-${report.count.code}.pdf`,
    );
    response.send(pdf);
  });

  router.use(fixedAssetErrors);
  return router;
}
