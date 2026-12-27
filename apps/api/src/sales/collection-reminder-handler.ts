import { z } from "zod";
import { PermanentOutboxError, type OutboxEnvelope } from "../outbox/outbox.js";
import { PermanentReminderDeliveryError } from "./collection-reminder-mailer.js";
import { COLLECTION_REMINDER_QUEUED, type CollectionReminderService } from "./collection-reminder-service.js";

const payload = z.object({ reminderId: z.string().uuid() }).strict();

/**
 * ADR-140: the outbox handler that emails a queued collection reminder. Redelivery
 * after a result is a no-op, because the result is written only over QUEUED.
 */
export class CollectionReminderHandler {
  constructor(private readonly reminders: CollectionReminderService) {}

  readonly handle = async (event: OutboxEnvelope, signal: AbortSignal) => {
    if (event.eventType !== COLLECTION_REMINDER_QUEUED || event.schemaVersion !== 1) {
      throw new PermanentOutboxError("COLLECTION_REMINDER_CONTRACT_UNSUPPORTED");
    }
    const parsed = payload.safeParse(event.payload);
    if (!parsed.success || event.companyId === null) throw new PermanentOutboxError("COLLECTION_REMINDER_PAYLOAD_INVALID");
    try {
      const result = await this.reminders.deliver(event.companyId, parsed.data.reminderId, {
        lastAttempt: event.attemptCount >= event.maxAttempts,
        signal,
      });
      if (result === "MISSING") throw new PermanentOutboxError("COLLECTION_REMINDER_SUBJECT_MISSING");
    } catch (error) {
      if (error instanceof PermanentReminderDeliveryError) throw new PermanentOutboxError(error.code);
      throw error;
    }
  };
}
