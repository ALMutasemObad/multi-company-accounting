import type { HrWorkSchedule, Prisma, PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import { HrError } from "./hr-service.js";
import {
  crossesMidnight,
  durationMinutes,
  formatWorkDays,
  isValidWorkSchedule,
  normalizeWorkDays,
  parseWorkDays,
} from "./hr-work-schedule.js";

export type CreateWorkScheduleInput = {
  nameAr: string;
  nameEn?: string | null | undefined;
  startTime: string;
  endTime: string;
  workDays: number[];
  lateGraceMinutes?: number | undefined;
  isDefault?: boolean | undefined;
  idempotencyKey: string;
};

export type UpdateWorkScheduleInput = {
  version: number;
  nameAr?: string | undefined;
  nameEn?: string | null | undefined;
  startTime?: string | undefined;
  endTime?: string | undefined;
  workDays?: number[] | undefined;
  lateGraceMinutes?: number | undefined;
  isDefault?: boolean | undefined;
  isActive?: boolean | undefined;
  reason?: string | undefined;
};

const scheduleJson = (row: HrWorkSchedule) => ({
  id: row.publicId,
  nameAr: row.nameAr,
  nameEn: row.nameEn,
  startTime: row.startTime,
  endTime: row.endTime,
  crossesMidnight: crossesMidnight(row.startTime, row.endTime),
  durationMinutes: durationMinutes(row.startTime, row.endTime),
  workDays: parseWorkDays(row.workDays),
  lateGraceMinutes: row.lateGraceMinutes,
  isDefault: row.isDefault,
  isActive: row.isActive,
  version: row.version,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/**
 * ADR-053 slice 1: work schedules of one company, owned by HR and managed
 * under the existing hr.structure.* permissions. At most one active default
 * per company: the company row lock serializes default changes inside the
 * transaction, clearing the previous default atomically, and the unique
 * defaultCompanyId marker enforces the same rule in the database. Employee
 * assignment and late/early display are later slices; nothing here touches
 * attendance, leave counting, or payroll.
 */
export class HrWorkScheduleService {
  private readonly transactions: TransactionExecutor;
  private readonly commands: IdempotentCommandExecutor;

  constructor(private readonly prisma: PrismaClient) {
    this.transactions = new TransactionExecutor(prisma);
    this.commands = new IdempotentCommandExecutor(prisma, this.transactions);
  }

  async list(context: ActorContext, input: { active?: boolean | undefined; search?: string | undefined }) {
    const rows = await this.prisma.hrWorkSchedule.findMany({
      where: {
        companyId: context.companyId,
        ...(input.active === undefined ? {} : { isActive: input.active }),
        ...(input.search ? { OR: [{ nameAr: { contains: input.search } }, { nameEn: { contains: input.search } }] } : {}),
      },
      orderBy: [{ isDefault: "desc" }, { isActive: "desc" }, { nameAr: "asc" }, { id: "asc" }],
    });
    return { data: rows.map(scheduleJson) };
  }

  create(context: ActorContext, input: CreateWorkScheduleInput) {
    const { idempotencyKey, ...body } = input;
    return this.commands.execute({
      context, operation: "CREATE_HR_WORK_SCHEDULE", key: idempotencyKey, fingerprint: JSON.stringify(body), responseStatus: 201,
      errors: { mismatch: () => new HrError("IDEMPOTENCY_MISMATCH"), inProgress: () => new HrError("IDEMPOTENCY_IN_PROGRESS") },
    }, async (tx) => {
      const values = {
        nameAr: input.nameAr,
        startTime: input.startTime,
        endTime: input.endTime,
        workDays: input.workDays,
        lateGraceMinutes: input.lateGraceMinutes ?? 0,
      };
      if (!isValidWorkSchedule(values)) throw new HrError("WORK_SCHEDULE_INVALID");
      const isDefault = input.isDefault ?? false;
      await this.lockCompany(tx, context.companyId);
      if (isDefault) await this.clearDefault(tx, context);
      const schedule = await tx.hrWorkSchedule.create({
        data: {
          companyId: context.companyId,
          nameAr: input.nameAr,
          nameEn: input.nameEn ?? null,
          startTime: input.startTime,
          endTime: input.endTime,
          workDays: formatWorkDays(normalizeWorkDays(input.workDays)!),
          lateGraceMinutes: values.lateGraceMinutes,
          isDefault,
          defaultCompanyId: isDefault ? context.companyId : null,
          createdById: context.userId,
          updatedById: context.userId,
        },
      });
      await this.audit(tx, context, "HR_WORK_SCHEDULE_CREATED", schedule.publicId, {
        nameAr: schedule.nameAr, startTime: schedule.startTime, endTime: schedule.endTime, isDefault,
      });
      return { schedule: scheduleJson(schedule) };
    });
  }

  update(context: ActorContext, publicId: string, input: UpdateWorkScheduleInput) {
    return this.transactions.execute({ operation: "UPDATE_HR_WORK_SCHEDULE", companyId: context.companyId }, async (tx) => {
      await this.lockCompany(tx, context.companyId);
      await tx.$queryRaw`SELECT id FROM hr_work_schedules WHERE public_id = ${publicId} AND company_id = ${context.companyId} FOR UPDATE`;
      const row = await tx.hrWorkSchedule.findFirst({ where: { publicId, companyId: context.companyId } });
      if (!row) throw new HrError("NOT_FOUND");
      if (row.version !== input.version) throw new HrError("VERSION_CONFLICT");
      if (input.isActive === false && row.isActive && (!input.reason || input.reason.length < 3)) {
        throw new HrError("REASON_REQUIRED");
      }
      const values = {
        nameAr: input.nameAr ?? row.nameAr,
        startTime: input.startTime ?? row.startTime,
        endTime: input.endTime ?? row.endTime,
        workDays: input.workDays ?? parseWorkDays(row.workDays),
        lateGraceMinutes: input.lateGraceMinutes ?? row.lateGraceMinutes,
      };
      if (!isValidWorkSchedule(values)) throw new HrError("WORK_SCHEDULE_INVALID");
      const isActive = input.isActive ?? row.isActive;
      // Deactivating the default clears it: a company may have no default,
      // but never an inactive one silently serving as the fallback.
      const isDefault = isActive ? (input.isDefault ?? row.isDefault) : false;
      if (input.isDefault === true && !isActive) throw new HrError("WORK_SCHEDULE_DEFAULT_INACTIVE");
      if (isDefault && !row.isDefault) await this.clearDefault(tx, context, row.id);
      const changed = await tx.hrWorkSchedule.updateMany({
        where: { id: row.id, companyId: context.companyId, version: input.version },
        data: {
          nameAr: values.nameAr,
          ...(input.nameEn !== undefined ? { nameEn: input.nameEn } : {}),
          startTime: values.startTime,
          endTime: values.endTime,
          workDays: formatWorkDays(normalizeWorkDays(values.workDays)!),
          lateGraceMinutes: values.lateGraceMinutes,
          isDefault,
          defaultCompanyId: isDefault ? context.companyId : null,
          isActive,
          updatedById: context.userId,
          version: { increment: 1 },
        },
      });
      if (changed.count !== 1) throw new HrError("VERSION_CONFLICT");
      const updated = await tx.hrWorkSchedule.findFirstOrThrow({ where: { id: row.id, companyId: context.companyId } });
      await this.audit(tx, context, "HR_WORK_SCHEDULE_UPDATED", publicId, {
        nameAr: updated.nameAr, startTime: updated.startTime, endTime: updated.endTime,
        isDefault: updated.isDefault, isActive: updated.isActive,
        ...(input.reason ? { reason: input.reason } : {}),
      });
      return { schedule: scheduleJson(updated) };
    });
  }

  /** Serializes default changes for one company; always the first lock taken. */
  private lockCompany(tx: Prisma.TransactionClient, companyId: bigint) {
    return tx.$queryRaw`SELECT id FROM companies WHERE id = ${companyId} FOR UPDATE`;
  }

  private async clearDefault(tx: Prisma.TransactionClient, context: ActorContext, exceptId?: bigint) {
    const cleared = await tx.hrWorkSchedule.findMany({
      where: { companyId: context.companyId, isDefault: true, ...(exceptId === undefined ? {} : { id: { not: exceptId } }) },
      select: { publicId: true, nameAr: true },
    });
    for (const row of cleared) {
      await this.audit(tx, context, "HR_WORK_SCHEDULE_UPDATED", row.publicId, { nameAr: row.nameAr, isDefault: false, reason: "DEFAULT_REPLACED" });
    }
    await tx.hrWorkSchedule.updateMany({
      where: {
        companyId: context.companyId,
        isDefault: true,
        ...(exceptId === undefined ? {} : { id: { not: exceptId } }),
      },
      data: { isDefault: false, defaultCompanyId: null, updatedById: context.userId, version: { increment: 1 } },
    });
  }

  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, entityId: string, details: Prisma.InputJsonObject) {
    return appendAudit(tx, { data: { companyId: context.companyId, actorUserId: context.userId, action, entityType: "HR_WORK_SCHEDULE", entityId, details } });
  }
}
