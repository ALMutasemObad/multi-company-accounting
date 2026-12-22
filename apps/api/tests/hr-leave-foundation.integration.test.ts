import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import { HrService } from "../src/hr/hr-service.js";
import { leaveBalancesXlsx } from "../src/hr/hr-leave-balance-report.js";
import { HrLeaveService } from "../src/hr/hr-leave-service.js";
import { HrIdentityAdapter } from "../src/users/hr-identity-adapter.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

describe.runIf(enabled)("HR leave foundation with MariaDB (ADR-050)", () => {
  let hr: HrService;
  let leave: HrLeaveService;
  let companyId: bigint;
  let userId: bigint;
  let foreignOrganizationId: bigint;
  let foreignCompanyId: bigint;
  let originalSettings: { hrLeaveYearStartMonth: number; hrWeekendDays: string };
  let typeId = "";
  let employeeFullId = "";
  let employeeProRataId = "";
  let employeeLongServiceId = "";
  let balanceId = "";

  const context = () => ({ companyId, userId });
  const foreignContext = () => ({ companyId: foreignCompanyId, userId });

  async function cleanCompanyRows(targetCompanyId: bigint) {
    await prisma!.idempotencyRecord.deleteMany({
      where: {
        companyId: targetCompanyId,
        operation: { in: ["CREATE_HR_LEAVE_TYPE", "GRANT_HR_LEAVE", "ADJUST_HR_LEAVE_BALANCE", "CREATE_EMPLOYEE"] },
      },
    });
    await prisma!.auditLog.deleteMany({
      where: { companyId: targetCompanyId, entityType: { in: ["HR_LEAVE_TYPE", "HR_LEAVE_BALANCE"] } },
    });
    const types = await prisma!.hrLeaveType.findMany({
      where: { companyId: targetCompanyId, nameAr: { startsWith: "IT-LEAVE-" } },
      select: { id: true },
    });
    const typeIds = types.map(({ id }) => id);
    if (typeIds.length) {
      const balances = await prisma!.hrLeaveBalance.findMany({
        where: { companyId: targetCompanyId, leaveTypeId: { in: typeIds } },
        select: { id: true },
      });
      const balanceIds = balances.map(({ id }) => id);
      if (balanceIds.length) {
        await prisma!.hrLeaveBalanceMovement.deleteMany({ where: { companyId: targetCompanyId, balanceId: { in: balanceIds } } });
        await prisma!.hrLeaveBalance.deleteMany({ where: { companyId: targetCompanyId, id: { in: balanceIds } } });
      }
      await prisma!.hrLeaveType.deleteMany({ where: { companyId: targetCompanyId, id: { in: typeIds } } });
    }
    await prisma!.employee.deleteMany({ where: { companyId: targetCompanyId, nameAr: { startsWith: "IT-LEAVE-" } } });
  }

  beforeAll(async () => {
    const admin = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    userId = admin.id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true } })).companyId;
    await cleanCompanyRows(companyId);
    const company = await prisma!.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { baseCurrencyId: true, hrLeaveYearStartMonth: true, hrWeekendDays: true },
    });
    originalSettings = { hrLeaveYearStartMonth: company.hrLeaveYearStartMonth, hrWeekendDays: company.hrWeekendDays };
    await prisma!.company.updateMany({
      where: { id: companyId },
      data: { hrLeaveYearStartMonth: 1, hrWeekendDays: "5,6" },
    });
    foreignOrganizationId = (await prisma!.organization.create({ data: { name: "IT-LEAVE-Foreign Organization" } })).id;
    foreignCompanyId = (await prisma!.company.create({
      data: { organizationId: foreignOrganizationId, baseCurrencyId: company.baseCurrencyId, name: "IT-LEAVE-Foreign Company", timezone: "Asia/Riyadh" },
    })).id;
    await prisma!.userCompany.create({ data: { userId, companyId: foreignCompanyId } });
    hr = new HrService(prisma!, new HrIdentityAdapter(prisma!));
    leave = new HrLeaveService(prisma!);
  });

  afterAll(async () => {
    if (!prisma) return;
    await cleanCompanyRows(companyId);
    await cleanCompanyRows(foreignCompanyId);
    await prisma.company.updateMany({ where: { id: companyId }, data: originalSettings });
    await prisma.userCompany.deleteMany({ where: { companyId: foreignCompanyId } });
    await prisma.masterDataCodeSequence.deleteMany({ where: { companyId: foreignCompanyId } });
    await prisma.company.deleteMany({ where: { id: foreignCompanyId } });
    await prisma.organization.deleteMany({ where: { id: foreignOrganizationId } });
    await prisma.$disconnect();
  });

  it("creates a leave type with a server-generated LVT code and approved defaults", async () => {
    const created = await leave.createLeaveType(context(), {
      nameAr: "IT-LEAVE-إجازة سنوية",
      nameEn: "Annual leave",
      idempotencyKey: "it-leave-type-create-0001",
    });
    typeId = created.leaveType.id;
    expect(created.leaveType.code).toMatch(/^LVT-\d{6}$/u);
    expect(created.leaveType).toMatchObject({
      countMode: "WORKING_DAYS",
      annualEntitlementDays: 21,
      longServiceEntitlementDays: 30,
      longServiceYears: 5,
      effectiveCarryOverCapDays: 10.5,
      allowNegativeBalance: false,
      allowHalfDay: true,
      setsOnLeaveStatus: true,
      deductsBalance: true,
      statutoryWarnings: [],
    });
    const renamed = await leave.updateLeaveType(context(), typeId, {
      version: created.leaveType.version,
      nameEn: "Annual leave (renamed)",
    });
    expect(renamed.leaveType.code).toBe(created.leaveType.code);
  });

  it("warns explicitly below the Article 109 floor but still saves", async () => {
    const created = await leave.createLeaveType(context(), {
      nameAr: "IT-LEAVE-نوع منخفض",
      annualEntitlementDays: 15,
      longServiceEntitlementDays: 20,
      idempotencyKey: "it-leave-type-low-0001",
    });
    expect(created.leaveType.statutoryWarnings).toEqual([
      "BELOW_ARTICLE_109_ANNUAL",
      "BELOW_ARTICLE_109_LONG_SERVICE",
    ]);
  });

  it("grants a full year up front and is safe to re-run without duplicating", async () => {
    const employee = await hr.createEmployee(context(), {
      nameAr: "IT-LEAVE-موظف كامل",
      employmentType: "FULL_TIME",
      hireDate: "2024-03-01",
      idempotencyKey: "it-leave-employee-full-0001",
    });
    employeeFullId = employee.employee.id;
    const granted = await leave.grantLeave(context(), {
      employeeId: employeeFullId,
      leaveTypeId: typeId,
      leaveYear: 2025,
      idempotencyKey: "it-leave-grant-full-0001",
    });
    balanceId = granted.balance.id;
    expect(granted.granted).toEqual({ initialAmountDays: 21, longServiceAmountDays: null });
    expect(granted.balance.currentBalanceDays).toBe(21);

    const repeated = await leave.grantLeave(context(), {
      employeeId: employeeFullId,
      leaveTypeId: typeId,
      leaveYear: 2025,
      idempotencyKey: "it-leave-grant-full-0002",
    });
    expect(repeated.granted).toEqual({ initialAmountDays: null, longServiceAmountDays: null });
    expect(repeated.balance.currentBalanceDays).toBe(21);
    const movements = await leave.listMovements(context(), balanceId);
    expect(movements.data).toHaveLength(1);
    expect(movements.data[0]).toMatchObject({ movementType: "GRANT", grantKind: "INITIAL", amountDays: 21 });
  });

  it("pro-rates a mid-year joiner up to the nearest half day", async () => {
    const employee = await hr.createEmployee(context(), {
      nameAr: "IT-LEAVE-موظف منتصف السنة",
      employmentType: "FULL_TIME",
      hireDate: "2025-07-02",
      idempotencyKey: "it-leave-employee-prorata-0001",
    });
    employeeProRataId = employee.employee.id;
    const granted = await leave.grantLeave(context(), {
      employeeId: employeeProRataId,
      leaveTypeId: typeId,
      leaveYear: 2025,
      idempotencyKey: "it-leave-grant-prorata-0001",
    });
    expect(granted.granted.initialAmountDays).toBe(11);
    expect(granted.balance.currentBalanceDays).toBe(11);
  });

  it("adds the supplementary long-service grant from the completion date", async () => {
    const employee = await hr.createEmployee(context(), {
      nameAr: "IT-LEAVE-موظف خدمة طويلة",
      employmentType: "FULL_TIME",
      hireDate: "2020-07-01",
      idempotencyKey: "it-leave-employee-long-0001",
    });
    employeeLongServiceId = employee.employee.id;
    const granted = await leave.grantLeave(context(), {
      employeeId: employeeLongServiceId,
      leaveTypeId: typeId,
      leaveYear: 2025,
      idempotencyKey: "it-leave-grant-long-0001",
    });
    expect(granted.granted).toEqual({ initialAmountDays: 21, longServiceAmountDays: 5 });
    expect(granted.balance.currentBalanceDays).toBe(26);
    expect(granted.balance.entitlementDays).toBe(26);
  });

  it("adjusts only with a reason and never below the negative floor", async () => {
    const balances = await leave.listBalances(context(), { employeeId: employeeFullId, leaveYear: 2025 });
    const balance = balances.data[0]!;
    await expect(leave.adjustBalance(context(), balance.id, {
      amountDays: 1.5,
      reason: "x",
      version: balance.version,
      idempotencyKey: "it-leave-adjust-noreason-0001",
    })).rejects.toMatchObject({ reason: "REASON_REQUIRED" });
    await expect(leave.adjustBalance(context(), balance.id, {
      amountDays: -30,
      reason: "تسوية خاطئة تتجاوز الرصيد",
      version: balance.version,
      idempotencyKey: "it-leave-adjust-negative-0001",
    })).rejects.toMatchObject({ reason: "NEGATIVE_BALANCE_LIMIT_EXCEEDED" });
    const adjusted = await leave.adjustBalance(context(), balance.id, {
      amountDays: 1.5,
      reason: "تعويض عطلة رسمية داخل إجازة",
      version: balance.version,
      idempotencyKey: "it-leave-adjust-ok-0001",
    });
    expect(adjusted.balance.currentBalanceDays).toBe(22.5);
    expect(adjusted.movement).toMatchObject({ movementType: "ADJUSTMENT", amountDays: 1.5 });
  });

  it("locks countMode and the leave-year start month once balances exist", async () => {
    const types = await leave.listLeaveTypes(context(), { search: "IT-LEAVE-إجازة سنوية" });
    const type = types.data[0]!;
    await expect(leave.updateLeaveType(context(), type.id, {
      version: type.version,
      countMode: "CALENDAR_DAYS",
    })).rejects.toMatchObject({ reason: "COUNT_MODE_LOCKED" });
    await expect(leave.updateLeaveSettings(context(), { leaveYearStartMonth: 4 }))
      .rejects.toMatchObject({ reason: "LEAVE_YEAR_START_LOCKED" });
    const settings = await leave.getLeaveSettings(context());
    expect(settings.settings).toMatchObject({ leaveYearStartMonth: 1, weekendDays: [5, 6] });
  });

  it("keeps types, balances and movements isolated between companies", async () => {
    const foreignTypes = await leave.listLeaveTypes(foreignContext(), {});
    expect(foreignTypes.data.map((type) => type.id)).not.toContain(typeId);
    await expect(leave.updateLeaveType(foreignContext(), typeId, { version: 0, nameEn: "Hijack" }))
      .rejects.toMatchObject({ reason: "NOT_FOUND" });
    await expect(leave.listMovements(foreignContext(), balanceId))
      .rejects.toMatchObject({ reason: "NOT_FOUND" });
    await expect(leave.grantLeave(foreignContext(), {
      employeeId: employeeFullId,
      leaveTypeId: typeId,
      leaveYear: 2025,
      idempotencyKey: "it-leave-grant-foreign-0001",
    })).rejects.toMatchObject({ reason: "REFERENCE_NOT_FOUND" });
    const foreignBalances = await leave.listBalances(foreignContext(), {});
    expect(foreignBalances.data).toEqual([]);
  });

  it("reports every balance of a year with movements that add up to it", async () => {
    const [{ leaveYear }] = await prisma!.hrLeaveBalance.findMany({ where: { companyId: context().companyId }, orderBy: { id: "asc" }, take: 1 }) as [{ leaveYear: number }];
    const rows = await leave.balanceReport(context(), leaveYear);
    expect(rows).toHaveLength((await leave.listBalances(context(), { leaveYear })).data.length);
    for (const row of rows) {
      expect(Object.values(row.moved).reduce((sum, value) => sum + value.toNumber(), 0)).toBe(row.balanceDays.toNumber());
    }
    expect(leaveBalancesXlsx(rows, leaveYear).subarray(0, 2).toString()).toBe("PK");
  });

  it("keeps every stored balance equal to the sum of its movements", async () => {
    const balances = await prisma!.hrLeaveBalance.findMany({ where: { companyId } });
    expect(balances.length).toBeGreaterThan(0);
    for (const balance of balances) {
      const movements = await prisma!.hrLeaveBalanceMovement.findMany({
        where: { companyId, balanceId: balance.id },
        select: { amountDays: true },
      });
      const sum = movements.reduce((total, movement) => total + movement.amountDays.toNumber(), 0);
      expect(balance.currentBalanceDays.toNumber()).toBe(sum);
    }
  });
});
