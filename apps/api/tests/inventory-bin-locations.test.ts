import { describe, expect, it, vi } from "vitest";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import type { AuthService } from "../src/auth/auth-service.js";
import {
  normalizeBinLocation,
  resolveCountBinLocation,
} from "../src/inventory/bin-locations/bin-location-rules.js";
import { createInventoryBinLocationRouter } from "../src/inventory/bin-locations/bin-location-router.js";
import type { InventoryBinLocationService } from "../src/inventory/bin-locations/bin-location-service.js";

describe("bin location rules (ADR-063)", () => {
  it("trims both fields and turns blanks into null", () => {
    expect(normalizeBinLocation({ location: "  قاعة أ  ", shelf: " A-01 " }))
      .toEqual({ location: "قاعة أ", shelf: "A-01" });
    expect(normalizeBinLocation({ location: "قاعة أ", shelf: "   " }))
      .toEqual({ location: "قاعة أ", shelf: null });
    expect(normalizeBinLocation({ shelf: "A-01" }))
      .toEqual({ location: null, shelf: "A-01" });
  });

  it("rejects a location with neither field set", () => {
    expect(normalizeBinLocation({})).toBeNull();
    expect(normalizeBinLocation({ location: null, shelf: null })).toBeNull();
    expect(normalizeBinLocation({ location: "  ", shelf: "" })).toBeNull();
  });

  it("rejects fields beyond the stock-count line limits", () => {
    expect(normalizeBinLocation({ location: "x".repeat(300) })).not.toBeNull();
    expect(normalizeBinLocation({ location: "x".repeat(301) })).toBeNull();
    expect(normalizeBinLocation({ shelf: "x".repeat(120) })).not.toBeNull();
    expect(normalizeBinLocation({ shelf: "x".repeat(121) })).toBeNull();
  });

  it("fills a count line from the bin location when the request sends none", () => {
    expect(resolveCountBinLocation(undefined, { location: "قاعة أ", shelf: "A-01" }, "عنوان المستودع"))
      .toEqual({ location: "قاعة أ", shelf: "A-01" });
    expect(resolveCountBinLocation({ location: null, shelf: null }, { location: null, shelf: "A-01" }, "عنوان المستودع"))
      .toEqual({ location: "عنوان المستودع", shelf: "A-01" });
  });

  it("lets a location sent in the request win field by field", () => {
    expect(resolveCountBinLocation(
      { location: "قاعة ب" },
      { location: "قاعة أ", shelf: "A-01" },
      "عنوان المستودع",
    )).toEqual({ location: "قاعة ب", shelf: "A-01" });
    expect(resolveCountBinLocation(
      { location: "قاعة ب", shelf: "B-02" },
      { location: "قاعة أ", shelf: "A-01" },
      "عنوان المستودع",
    )).toEqual({ location: "قاعة ب", shelf: "B-02" });
  });

  it("keeps the warehouse-address fallback when no bin location exists", () => {
    expect(resolveCountBinLocation(undefined, undefined, "عنوان المستودع"))
      .toEqual({ location: "عنوان المستودع", shelf: null });
    expect(resolveCountBinLocation(undefined, undefined, null))
      .toEqual({ location: null, shelf: null });
  });
});

describe("bin location router (ADR-063)", () => {
  const context = { companyId: 7n, userId: 11n };

  function fixture() {
    const authorize = vi.fn().mockResolvedValue(context);
    const service = {
      listBinLocations: vi.fn().mockResolvedValue({ data: [], total: 0 }),
      bulkSetBinLocations: vi.fn().mockResolvedValue({
        results: [],
        totals: { total: 1, succeeded: 1, failed: 0 },
      }),
      setBinLocation: vi.fn(),
      clearBinLocation: vi.fn().mockResolvedValue(undefined),
    };
    const app = express();
    app.use(express.json());
    app.use(createInventoryBinLocationRouter(
      { authorize } as unknown as AuthService,
      service as unknown as InventoryBinLocationService,
    ));
    app.use(((error, _request, response, _next) => {
      response.status(500).json({ code: "TEST_ERROR", error: String(error) });
    }) satisfies ErrorRequestHandler);
    return { app, authorize, service };
  }

  it("lists with warehouses.view and no CSRF", async () => {
    const { app, authorize, service } = fixture();
    const response = await request(app)
      .get("/inventory-bin-locations?warehouseId=3&search=A-01")
      .set("Cookie", "sid=fixture");
    expect(response.status).toBe(200);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({
      permission: "warehouses.view",
      requireCsrf: false,
    }));
    expect(service.listBinLocations).toHaveBeenCalledWith(context, expect.objectContaining({
      warehouseId: 3n,
      search: "A-01",
    }));
  });

  it("bulk-sets with warehouses.manage and CSRF, ids as bigint", async () => {
    const { app, authorize, service } = fixture();
    const response = await request(app)
      .post("/inventory-bin-locations")
      .set("Cookie", "sid=fixture")
      .send({ rows: [{ warehouseId: "3", inventoryItemId: "9", location: "قاعة أ", shelf: "A-01" }] });
    expect(response.status).toBe(200);
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({
      permission: "warehouses.manage",
      requireCsrf: true,
    }));
    expect(service.bulkSetBinLocations).toHaveBeenCalledWith(context, [{
      warehouseId: 3n,
      inventoryItemId: 9n,
      location: "قاعة أ",
      shelf: "A-01",
    }]);
  });

  it("rejects an over-long location through the generated guard", async () => {
    const { app, service } = fixture();
    const response = await request(app)
      .put("/inventory-bin-locations/3/9")
      .set("Cookie", "sid=fixture")
      .send({ location: "x".repeat(301) });
    expect(response.status).toBe(400);
    expect(service.setBinLocation).not.toHaveBeenCalled();
  });
});
