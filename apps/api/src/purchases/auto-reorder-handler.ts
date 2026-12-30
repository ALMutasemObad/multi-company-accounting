import { logEvent } from "../operations/logger.js";
import { PermanentOutboxError, type OutboxEnvelope } from "../outbox/outbox.js";
import type { PurchaseRequestService } from "./purchase-request-service.js";

/**
 * ADR-123: the outbox handler of InventoryReorderPointReached. It runs the company's
 * automatic reorder for the event's warehouse. The run is idempotent (items already on
 * an open request or order are skipped), so a retry or a duplicate event adds nothing.
 */
export class AutoReorderHandler {
  constructor(private readonly requests: PurchaseRequestService) {}

  handle = async (event: OutboxEnvelope) => {
    const payload = event.payload;
    const warehouse = payload !== null && typeof payload === "object" && !Array.isArray(payload) ? payload.warehouseId : undefined;
    if (event.companyId === null || typeof warehouse !== "string" || !/^[1-9][0-9]{0,19}$/u.test(warehouse)) {
      throw new PermanentOutboxError("AUTO_REORDER_INVALID_EVENT");
    }
    const result = await this.requests.runAutoReorder(event.companyId, BigInt(warehouse));
    logEvent("info", "auto_reorder_checked", {
      eventId: event.eventId,
      companyId: event.companyId.toString(),
      warehouseId: warehouse,
      outcome: result.outcome,
      ...("requestId" in result ? { requestId: result.requestId.toString(), addedItemCount: result.addedItemCount, remainingItemCount: result.remainingItemCount } : {}),
    });
  };
}
