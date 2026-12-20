import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../../generated/openapi-request-guards.js";
import {
  InventoryReorderLevelService,
  ReorderLevelError,
} from "./reorder-level-service.js";
import { inventoryReorderReportXlsx } from "./reorder-level-xlsx.js";

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().min(1).max(200).optional(),
  warehouseId: id.optional(),
  inventoryItemId: id.optional(),
});
const reportQuery = z.object({
  search: z.string().trim().min(1).max(200).optional(),
  warehouseId: id.optional(),
});

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

export function createInventoryReorderLevelRouter(
  auth: AuthService,
  service: InventoryReorderLevelService,
) {
  const router = Router();
  const authorize = (request: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });

  router.get("/inventory-reorder-levels", async (request, response) => {
    const context = await authorize(request, "inventory_catalog.view", false);
    const query = listQuery.parse(request.query);
    const result = await service.listLevels(context, query);
    response.json({
      data: result.data.map(InventoryReorderLevelService.levelJson),
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        total: result.total,
        totalPages: Math.ceil(result.total / query.pageSize),
      },
    });
  });

  router.put(
    "/inventory-reorder-levels/:warehouseId/:inventoryItemId",
    async (request, response) => {
      const context = await authorize(request, "inventory_catalog.manage", true);
      const level = await service.setLevel(
        context,
        id.parse(request.params.warehouseId),
        id.parse(request.params.inventoryItemId),
        bodies.setInventoryReorderLevel.parse(request.body),
      );
      response.json(InventoryReorderLevelService.levelJson(level));
    },
  );

  router.delete(
    "/inventory-reorder-levels/:warehouseId/:inventoryItemId",
    async (request, response) => {
      const context = await authorize(request, "inventory_catalog.manage", true);
      await service.clearLevel(
        context,
        id.parse(request.params.warehouseId),
        id.parse(request.params.inventoryItemId),
      );
      response.status(204).end();
    },
  );

  router.get("/inventory-reorder-report", async (request, response) => {
    const context = await authorize(request, "inventory_catalog.view", false);
    response.json(await service.belowMinimumReport(context, reportQuery.parse(request.query)));
  });

  router.get("/inventory-reorder-report.xlsx", async (request, response) => {
    const context = await authorize(request, "inventory_catalog.view", false);
    const report = await service.belowMinimumReport(context, reportQuery.parse(request.query));
    response.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    response.setHeader("Content-Disposition", "attachment; filename=inventory-reorder-report.xlsx");
    response.send(inventoryReorderReportXlsx(report));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof ReorderLevelError) {
      const status = error.reason === "NOT_FOUND"
        ? 404
        : error.reason === "BRANCH_ACCESS_DENIED"
          ? 403
          : 422;
      response.status(status).json({
        status,
        code: status === 403 ? "FORBIDDEN" : "BUSINESS_RULE_VIOLATION",
        reason: error.reason,
      });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
