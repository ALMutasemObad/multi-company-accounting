import { describe, expect, it, vi } from "vitest";
import { PermanentOutboxError, type OutboxEnvelope } from "../src/outbox/outbox.js";
import { AutoReorderHandler } from "../src/purchases/auto-reorder-handler.js";
import type { PurchaseRequestService } from "../src/purchases/purchase-request-service.js";

const envelope = (overrides: Partial<OutboxEnvelope>): OutboxEnvelope => ({
  id: 1n,
  eventId: "00000000-0000-4000-8000-000000000001",
  eventType: "InventoryReorderPointReached",
  schemaVersion: 1,
  aggregateType: "Warehouse",
  aggregateId: "7",
  companyId: 3n,
  payload: { warehouseId: "7", reason: "STOCK_DECREASED" },
  occurredAt: new Date("2093-01-01T00:00:00.000Z"),
  attemptCount: 1,
  maxAttempts: 8,
  ...overrides,
});

describe("automatic reorder outbox handler (ADR-123)", () => {
  it("runs the company's check for the event's warehouse", async () => {
    const runAutoReorder = vi.fn().mockResolvedValue({ outcome: "NOTHING_TO_REORDER" });
    await new AutoReorderHandler({ runAutoReorder } as unknown as PurchaseRequestService).handle(envelope({}));
    expect(runAutoReorder).toHaveBeenCalledWith(3n, 7n);
  });

  it.each([
    ["no company", { companyId: null }],
    ["no warehouse", { payload: { reason: "ENABLED" } }],
    ["a malformed warehouse", { payload: { warehouseId: "07" } }],
    ["a non-object payload", { payload: ["7"] }],
  ])("dead-letters an event with %s instead of retrying it", async (_name, overrides) => {
    const runAutoReorder = vi.fn();
    await expect(new AutoReorderHandler({ runAutoReorder } as unknown as PurchaseRequestService).handle(envelope(overrides as Partial<OutboxEnvelope>)))
      .rejects.toBeInstanceOf(PermanentOutboxError);
    expect(runAutoReorder).not.toHaveBeenCalled();
  });
});
