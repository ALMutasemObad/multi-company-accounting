import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import { HrError } from "../src/hr/hr-service.js";
import { HrWorkScheduleService } from "../src/hr/hr-work-schedule-service.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

describe.runIf(enabled)("ADR-053 work schedules with MariaDB", () => {
  let service: HrWorkScheduleService;
  let companyId: bigint;
  let userId: bigint;
  let foreignOrganizationId: bigint;
  let foreignCompanyId: bigint;

  const context = () => ({ companyId, userId });
  const foreignContext = () => ({ companyId: foreignCompanyId, userId });

  async function cleanCompanyRows(targetCompanyId: bigint) {
    await prisma!.idempotencyRecord.deleteMany({
      where: { companyId: targetCompanyId, operation: "CREATE_HR_WORK_SCHEDULE" },
    });
    await prisma!.auditLog.deleteMany({
      where: { companyId: targetCompanyId, entityType: "HR_WORK_SCHEDULE" },
    });
    await prisma!.hrWorkSchedule.deleteMany({
      where: { companyId: targetCompanyId, nameAr: { startsWith: "IT-WS-" } },
    });
  }

  beforeAll(async () => {
    const admin = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    userId = admin.id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true } })).companyId;
    await cleanCompanyRows(companyId);

    const mainCompany = await prisma!.company.findUniqueOrThrow({ where: { id: companyId } });
    foreignOrganizationId = (await prisma!.organization.create({ data: { name: "IT-WS-Foreign Organization" } })).id;
    foreignCompanyId = (await prisma!.company.create({
      data: { organizationId: foreignOrganizationId, baseCurrencyId: mainCompany.baseCurrencyId, name: "IT-WS-Foreign Company", timezone: "Asia/Riyadh" },
    })).id;
    await prisma!.userCompany.create({ data: { userId, companyId: foreignCompanyId } });
    service = new HrWorkScheduleService(prisma!);
  });

  afterAll(async () => {
    if (!prisma) return;
    await cleanCompanyRows(companyId);
    await cleanCompanyRows(foreignCompanyId);
    await prisma.userCompany.deleteMany({ where: { companyId: foreignCompanyId } });
    await prisma.company.deleteMany({ where: { id: foreignCompanyId } });
    await prisma.organization.deleteMany({ where: { id: foreignOrganizationId } });
    await prisma.$disconnect();
  });

  it("keeps one default per company, overnight included, under idempotent retries", async () => {
    const morningInput = {
      nameAr: "IT-WS-صباحي", startTime: "08:00", endTime: "16:00",
      workDays: [4, 0, 1, 2, 3], lateGraceMinutes: 10, isDefault: true,
      idempotencyKey: "it-ws-morning-create-0001",
    };
    const [morning, morningRetry] = await Promise.all([
      service.create(context(), morningInput),
      service.create(context(), morningInput),
    ]);
    expect(morningRetry).toEqual(morning);
    expect(morning.schedule).toMatchObject({
      crossesMidnight: false, durationMinutes: 480, workDays: [0, 1, 2, 3, 4],
      lateGraceMinutes: 10, isDefault: true, isActive: true, version: 0,
    });

    const night = await service.create(context(), {
      nameAr: "IT-WS-ليلي", startTime: "22:00", endTime: "06:00",
      workDays: [0, 1, 2, 3, 4, 5], isDefault: true,
      idempotencyKey: "it-ws-night-create-0001",
    });
    expect(night.schedule).toMatchObject({ crossesMidnight: true, durationMinutes: 480, lateGraceMinutes: 0, isDefault: true });

    const listed = await service.list(context(), { search: "IT-WS-" });
    expect(listed.data.map((row) => [row.nameAr, row.isDefault])).toEqual([
      ["IT-WS-ليلي", true],
      ["IT-WS-صباحي", false],
    ]);
    const defaults = await prisma!.hrWorkSchedule.count({ where: { companyId, isDefault: true } });
    expect(defaults).toBe(1);
  });

  it("isolates the second company: its default and rows never cross over", async () => {
    const foreign = await service.create(foreignContext(), {
      nameAr: "IT-WS-أجنبي", startTime: "09:00", endTime: "17:00",
      workDays: [1, 2, 3], isDefault: true, idempotencyKey: "it-ws-foreign-create-0001",
    });
    expect(foreign.schedule.isDefault).toBe(true);

    const mainList = await service.list(context(), { search: "IT-WS-" });
    expect(mainList.data.some((row) => row.id === foreign.schedule.id)).toBe(false);
    expect(mainList.data.filter((row) => row.isDefault)).toHaveLength(1);

    // The other company's schedule is not found, not merely forbidden.
    await expect(service.update(context(), foreign.schedule.id, { version: 0, nameAr: "IT-WS-مخترق" }))
      .rejects.toMatchObject({ reason: "NOT_FOUND" });
    const foreignAfter = await service.list(foreignContext(), { search: "IT-WS-" });
    expect(foreignAfter.data).toHaveLength(1);
    expect(foreignAfter.data[0]).toMatchObject({ nameAr: "IT-WS-أجنبي", isDefault: true, version: 0 });
  });

  it("updates with optimistic version, and deactivating the default clears it", async () => {
    const listed = await service.list(context(), { search: "IT-WS-ليلي" });
    const night = listed.data[0]!;
    await expect(service.update(context(), night.id, { version: night.version + 1, lateGraceMinutes: 15 }))
      .rejects.toMatchObject({ reason: "VERSION_CONFLICT" });

    const updated = await service.update(context(), night.id, {
      version: night.version, endTime: "07:00", lateGraceMinutes: 15,
    });
    expect(updated.schedule).toMatchObject({
      endTime: "07:00", crossesMidnight: true, durationMinutes: 540,
      lateGraceMinutes: 15, isDefault: true, version: night.version + 1,
    });

    await expect(service.update(context(), night.id, { version: updated.schedule.version, isActive: false }))
      .rejects.toMatchObject({ reason: "REASON_REQUIRED" });
    const deactivated = await service.update(context(), night.id, {
      version: updated.schedule.version, isActive: false, reason: "انتهت الوردية الليلية",
    });
    expect(deactivated.schedule).toMatchObject({ isActive: false, isDefault: false });
    expect(await prisma!.hrWorkSchedule.count({ where: { companyId, isDefault: true } })).toBe(0);

    // An inactive schedule cannot become the default.
    await expect(service.update(context(), night.id, { version: deactivated.schedule.version, isDefault: true }))
      .rejects.toBeInstanceOf(HrError);
    await expect(service.update(context(), night.id, { version: deactivated.schedule.version, isDefault: true }))
      .rejects.toMatchObject({ reason: "WORK_SCHEDULE_DEFAULT_INACTIVE" });
  });

  it("rejects invalid values at the service boundary too", async () => {
    await expect(service.create(context(), {
      nameAr: "IT-WS-باطل", startTime: "25:00", endTime: "16:00",
      workDays: [1], idempotencyKey: "it-ws-invalid-create-0001",
    })).rejects.toMatchObject({ reason: "WORK_SCHEDULE_INVALID" });
    await expect(service.create(context(), {
      nameAr: "IT-WS-باطل", startTime: "08:00", endTime: "16:00",
      workDays: [1, 1], idempotencyKey: "it-ws-invalid-create-0002",
    })).rejects.toMatchObject({ reason: "WORK_SCHEDULE_INVALID" });
  });
});
