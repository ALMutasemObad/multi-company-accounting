import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../../auth/auth-service.js";
import { openApiRequestBodySchemas as bodies } from "../../generated/openapi-request-guards.js";
import {
  BinLocationError,
  InventoryBinLocationService,
} from "./bin-location-service.js";

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().min(1).max(200).optional(),
  warehouseId: id.optional(),
  inventoryItemId: id.optional(),
});

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

export function createInventoryBinLocationRouter(
  auth: AuthService,
  service: InventoryBinLocationService,
) {
  const router = Router();
  const authorize = (request: Request, permission: string, csrf: boolean) =>
    auth.authorize({
      sid: sid(request),
      csrfToken: request.header("X-CSRF-Token") ?? undefined,
      permission,
      requireCsrf: csrf,
    });

  router.get("/inventory-bin-locations", async (request, response) => {
    const context = await authorize(request, "warehouses.view", false);
    const query = listQuery.parse(request.query);
    const result = await service.listBinLocations(context, query);
    response.json({
      data: result.data.map(InventoryBinLocationService.binLocationJson),
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        total: result.total,
        totalPages: Math.ceil(result.total / query.pageSize),
      },
    });
  });

  router.post("/inventory-bin-locations", async (request, response) => {
    const context = await authorize(request, "warehouses.manage", true);
    const body = bodies.bulkSetInventoryBinLocations.parse(request.body);
    response.json(await service.bulkSetBinLocations(context, body.rows));
  });

  router.put(
    "/inventory-bin-locations/:warehouseId/:inventoryItemId",
    async (request, response) => {
      const context = await authorize(request, "warehouses.manage", true);
      const row = await service.setBinLocation(
        context,
        id.parse(request.params.warehouseId),
        id.parse(request.params.inventoryItemId),
        bodies.setInventoryBinLocation.parse(request.body),
      );
      response.json(InventoryBinLocationService.binLocationJson(row));
    },
  );

  router.delete(
    "/inventory-bin-locations/:warehouseId/:inventoryItemId",
    async (request, response) => {
      const context = await authorize(request, "warehouses.manage", true);
      await service.clearBinLocation(
        context,
        id.parse(request.params.warehouseId),
        id.parse(request.params.inventoryItemId),
      );
      response.status(204).end();
    },
  );

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof BinLocationError) {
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
