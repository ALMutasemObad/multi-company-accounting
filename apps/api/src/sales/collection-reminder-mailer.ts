/**
 * ADR-140: delivery of a collection reminder. Separate from the registration
 * mailer: its own mode and sender, and "log" by default so that a staging or
 * development server never emails a real customer.
 */
export type CollectionReminderEmail = {
  /** The reminder's public id, sent as the provider's idempotency key. */
  reference: string;
  to: string;
  replyTo?: string | undefined;
  subject: string;
  text: string;
  html: string;
  attachment: { filename: string; content: Buffer };
};

export type CollectionReminderDelivery =
  | { mode: "EMAIL"; messageId: string }
  | { mode: "LOG" };

export interface CollectionReminderMailer {
  readonly mode: "EMAIL" | "LOG";
  send(message: CollectionReminderEmail, signal?: AbortSignal): Promise<CollectionReminderDelivery>;
}

/** A refusal the provider will repeat on every retry (bad address, bad request). */
export class PermanentReminderDeliveryError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "PermanentReminderDeliveryError";
  }
}

export class ResendCollectionReminderMailer implements CollectionReminderMailer {
  readonly mode = "EMAIL" as const;

  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async send(message: CollectionReminderEmail, signal?: AbortSignal): Promise<CollectionReminderDelivery> {
    const timeout = AbortSignal.timeout(15_000);
    const response = await this.fetcher("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `collection-reminder/${message.reference}`,
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        ...(message.replyTo ? { reply_to: message.replyTo } : {}),
        subject: message.subject,
        text: message.text,
        html: message.html,
        attachments: [{ filename: message.attachment.filename, content: message.attachment.content.toString("base64") }],
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      const code = `COLLECTION_REMINDER_PROVIDER_${response.status}`;
      // 429 and 5xx may pass on a later attempt; other 4xx will not.
      if (response.status >= 400 && response.status < 500 && response.status !== 429 && response.status !== 408) {
        throw new PermanentReminderDeliveryError(code);
      }
      throw new Error(code);
    }
    const payload = (await response.json().catch(() => null)) as { id?: unknown } | null;
    if (!payload || typeof payload.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/u.test(payload.id)) {
      throw new Error("COLLECTION_REMINDER_PROVIDER_RESPONSE_INVALID");
    }
    return { mode: "EMAIL", messageId: payload.id };
  }
}

/** Builds nothing outward: the reminder is recorded as SIMULATED. Its content is not logged. */
export class LogOnlyCollectionReminderMailer implements CollectionReminderMailer {
  readonly mode = "LOG" as const;

  async send(_message: CollectionReminderEmail, signal?: AbortSignal): Promise<CollectionReminderDelivery> {
    if (signal?.aborted) throw signal.reason;
    return { mode: "LOG" };
  }
}
