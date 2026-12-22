import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../../auth/auth-service.js";
import {
  InventoryAbcReportService,
  InventoryAbcReportTooLargeError,
} from "./abc-report-service.js";
import { inventoryAbcReportXlsx } from "./abc-report-xlsx.js";

export type { InventoryAbcReportService };

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);

/** A real calendar date in `YYYY-MM-DD` form; `2026-02-30` is not one. */
export function isAbcReportDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const query = z.object({
  from: z.string().refine(isAbcReportDate, { message: "from must be a real YYYY-MM-DD date" }),
  to: z.string().refine(isAbcReportDate, { message: "to must be a real YYYY-MM-DD date" }),
  warehouseId: id.optional(),
  aPercent: z.coerce.number().gt(0).max(100).default(80),
  bPercent: z.coerce.number().gt(0).max(100).default(95),
}).refine((value) => value.from <= value.to, { message: "from must not be after to" })
  .refine((value) => value.aPercent < value.bPercent, { message: "aPercent must be below bPercent" });

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

// ADR-104: the read-only ABC classification report and its Excel export.
export function createInventoryAbcReportRouter(auth: AuthService, service: InventoryAbcReportService) {
  const router = Router();
  const authorize = (request: Request) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission: "inventory_movements.view",
      requireCsrf: false,
    });

  router.get("/reports/inventory-abc", async (request, response) => {
    const context = await authorize(request);
    response.json(await service.report(context, query.parse(request.query)));
  });

  router.get("/reports/inventory-abc.xlsx", async (request, response) => {
    const context = await authorize(request);
    const report = await service.report(context, query.parse(request.query));
    response.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename=inventory-abc-${report.from}-${report.to}.xlsx`,
    );
    response.send(inventoryAbcReportXlsx(report));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof InventoryAbcReportTooLargeError) {
      response.status(422).json({
        status: 422,
        code: "BUSINESS_RULE_VIOLATION",
        reason: "INVENTORY_ABC_REPORT_TOO_LARGE",
      });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
