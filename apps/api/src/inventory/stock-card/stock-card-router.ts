import { Router, type ErrorRequestHandler, type Request } from "express";
import { z, ZodError } from "zod";
import type { AuthService } from "../../auth/auth-service.js";
import {
  InventoryStockCardService,
  StockCardError,
} from "./stock-card-service.js";
import { inventoryStockCardXlsx } from "./stock-card-xlsx.js";

const id = z.string().regex(/^[1-9][0-9]*$/u).transform(BigInt);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const querySchema = z.object({
  inventoryItemId: id,
  warehouseId: id.optional(),
  from: isoDate,
  to: isoDate,
});

function sid(request: Request) {
  return Object.fromEntries(
    (request.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim().split("=", 2))
      .filter(([key, value]) => key && value),
  ).sid;
}

export function createInventoryStockCardRouter(
  auth: AuthService,
  service: InventoryStockCardService,
) {
  const router = Router();
  const generate = async (request: Request) => {
    const context = await auth.authorize({
      sid: sid(request),
      permission: "inventory_movements.view",
      requireCsrf: false,
    });
    const query = querySchema.parse(request.query);
    return service.stockCard(context, {
      inventoryItemId: query.inventoryItemId,
      warehouseId: query.warehouseId,
      from: new Date(`${query.from}T00:00:00.000Z`),
      to: new Date(`${query.to}T00:00:00.000Z`),
    });
  };

  router.get("/reports/inventory-stock-card", async (request, response) => {
    response.json(await generate(request));
  });

  router.get("/reports/inventory-stock-card.xlsx", async (request, response) => {
    const card = await generate(request);
    response.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    response.setHeader("Content-Disposition", "attachment; filename=inventory-stock-card.xlsx");
    response.send(inventoryStockCardXlsx(card));
  });

  const errors: ErrorRequestHandler = (error, _request, response, next) => {
    if (error instanceof ZodError) {
      response.status(400).json({ status: 400, code: "VALIDATION_ERROR", errors: error.issues });
      return;
    }
    if (error instanceof StockCardError) {
      const status = error.reason === "NOT_FOUND"
        ? 404
        : error.reason === "BRANCH_ACCESS_DENIED"
          ? 403
          : 422;
      response.status(status).json({
        status,
        code: status === 403
          ? "FORBIDDEN"
          : status === 404
            ? "NOT_FOUND"
            : "BUSINESS_RULE_VIOLATION",
        reason: error.reason,
      });
      return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
