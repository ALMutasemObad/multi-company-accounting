import { logEvent } from "../operations/logger.js";
import type { CollectionReminderService } from "./collection-reminder-service.js";

/**
 * ADR-140: runs the collection reminder pass on an interval inside the API
 * process. Several processes may run it; the per-company day claim keeps each
 * company's run to one.
 */
export class CollectionReminderScheduler {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private stopped = true;

  constructor(
    private readonly reminders: Pick<CollectionReminderService, "runDue">,
    private readonly intervalMs: number,
  ) {}

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    logEvent("info", "collection_reminder_scheduler_started", { intervalMs: this.intervalMs });
    // The first pass waits one minute so start-up and migrations settle first.
    this.schedule(Math.min(60_000, this.intervalMs));
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.running;
  }

  /** One pass now; used by start-up timing and by tests. */
  async tick() {
    if (this.running) return this.running;
    this.running = (async () => {
      try {
        const queued = await this.reminders.runDue();
        if (queued > 0) logEvent("info", "collection_reminders_queued", { queued });
      } catch (error) {
        logEvent("error", "collection_reminder_pass_failed", { error: error instanceof Error ? error.message.slice(0, 120) : "UNKNOWN" });
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }

  private schedule(delayMs: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      void this.tick().finally(() => this.schedule(this.intervalMs));
    }, delayMs);
    this.timer.unref();
  }
}
