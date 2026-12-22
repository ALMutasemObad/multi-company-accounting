import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { logEvent } from "../operations/logger.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { todayInTimezone } from "./hr-leave-policy.js";

const SYNC_INTERVAL_MS = 60 * 60_000;
const SYNC_BATCH_SIZE = 200;

/** Approved leave that keeps an employee ON_LEAVE on the given day; a lone half day does not. */
export const coveringLeave = (companyId: bigint, today: Date): Prisma.HrLeaveRequestWhereInput => ({
  companyId,
  status: "APPROVED",
  days: { gte: 1 },
  startDate: { lte: today },
  leaveType: { setsOnLeaveStatus: true },
  OR: [{ actualEndDate: null, endDate: { gte: today } }, { actualEndDate: { gte: today } }],
});

/**
 * ADR-050: ON_LEAVE follows approved leave covering today. The caller holds the
 * employee row lock. An ON_LEAVE set by hand is a marked exception and is kept.
 */
export async function syncEmployeeLeaveStatus(
  tx: Prisma.TransactionClient,
  input: { companyId: bigint; employeeId: bigint; today: Date; actorUserId?: bigint },
) {
  const employee = await tx.employee.findFirstOrThrow({ where: { id: input.employeeId, companyId: input.companyId } });
  if (employee.status === "TERMINATED" || employee.manualLeaveStatus) return false;
  const covering = await tx.hrLeaveRequest.findFirst({
    where: { ...coveringLeave(input.companyId, input.today), employeeId: employee.id },
    select: { publicId: true, updatedById: true },
    orderBy: { id: "asc" },
  });
  const status = covering ? "ON_LEAVE" as const : "ACTIVE" as const;
  if (employee.status === status) return false;
  const actorUserId = input.actorUserId ?? covering?.updatedById ?? employee.updatedById;
  await tx.employee.updateMany({
    where: { id: employee.id, companyId: input.companyId, version: employee.version },
    data: { status, updatedById: actorUserId, version: { increment: 1 } },
  });
  await appendAudit(tx, {
    data: {
      companyId: input.companyId,
      actorUserId,
      action: "EMPLOYEE_STATUS_CHANGED",
      entityType: "EMPLOYEE",
      entityId: employee.publicId,
      details: { from: employee.status, to: status, source: "LEAVE", automatic: input.actorUserId === undefined, leaveRequestId: covering?.publicId ?? null },
    },
  });
  return true;
}

/**
 * Hourly in-process pass for leave that starts or ends without any HR command.
 * It only locks employees whose stored status disagrees, so several app
 * instances can run it and a repeat pass writes nothing.
 */
export class HrLeaveStatusSync {
  private readonly transactions: TransactionExecutor;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> = Promise.resolve();
  private stopped = false;

  constructor(private readonly prisma: PrismaClient, private readonly now: () => Date = () => new Date()) {
    this.transactions = new TransactionExecutor(prisma);
  }

  start() {
    const tick = () => {
      this.running = this.run().catch((error: unknown) => {
        logEvent("error", "hr_leave_status_sync_failed", { reason: error instanceof Error ? error.name : "UNKNOWN" });
      }).finally(() => {
        if (this.stopped) return;
        this.timer = setTimeout(tick, SYNC_INTERVAL_MS);
        this.timer.unref();
      });
    };
    tick();
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  async run() {
    let changed = 0;
    const companies = await this.prisma.company.findMany({ select: { id: true, timezone: true }, orderBy: { id: "asc" } });
    for (const company of companies) {
      if (this.stopped) break;
      changed += await this.runCompany(company.id, company.timezone);
    }
    if (changed) logEvent("info", "hr_leave_status_synced", { changed });
    return changed;
  }

  private async runCompany(companyId: bigint, timezone: string) {
    const today = todayInTimezone(timezone, this.now());
    const covering = coveringLeave(companyId, today);
    const candidates = await this.prisma.employee.findMany({
      where: {
        companyId,
        manualLeaveStatus: false,
        OR: [
          { status: "ACTIVE", leaveRequests: { some: covering } },
          { status: "ON_LEAVE", leaveRequests: { none: covering } },
        ],
      },
      select: { id: true },
      orderBy: { id: "asc" },
      take: SYNC_BATCH_SIZE,
    });
    let changed = 0;
    for (const { id } of candidates) {
      if (this.stopped) break;
      const done = await this.transactions.execute({ operation: "SYNC_EMPLOYEE_LEAVE_STATUS", companyId }, async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: bigint }>>`SELECT id FROM employees WHERE id = ${id} AND company_id = ${companyId} FOR UPDATE SKIP LOCKED`;
        return locked.length === 1 && syncEmployeeLeaveStatus(tx, { companyId, employeeId: id, today });
      });
      if (done) changed += 1;
    }
    return changed;
  }
}

