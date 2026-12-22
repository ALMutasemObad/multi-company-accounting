import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attendanceMonthXlsx } from "../src/attendance/attendance-month-xlsx.js";
import { AttendanceService, type AttendanceEntry } from "../src/attendance/attendance-service.js";
import { createDatabase } from "../src/database.js";
import { parseOpenApiResponseBody } from "../src/generated/openapi-request-guards.js";
import { AttendanceWorkforceAdapter } from "../src/hr/attendance-workforce-adapter.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const db = enabled ? createDatabase(process.env.DATABASE_URL!) : null;
const key = () => randomUUID();
const NAME = "IT-ADR051";
const date = (value: string) => new Date(`${value}T00:00:00.000Z`);

// The clock stands at 01:00 on Tuesday 10 November 2026 in Riyadh, still Monday in UTC.
describe.runIf(enabled)("ADR-051 attendance", () => {
  let companyId: bigint;
  let otherCompanyId: bigint;
  let userId: bigint;
  const people: Record<string, { id: bigint; publicId: string }> = {};
  const attendance = db ? new AttendanceService(db, new AttendanceWorkforceAdapter(() => new Date("2026-11-09T22:00:00.000Z"))) : null!;
  const actor = () => ({ companyId, userId });

  const save = (day: string, entries: AttendanceEntry[], idempotencyKey = key()) => attendance.saveDay(actor(), { date: day, entries, idempotencyKey });
  const entry = (name: string, status: AttendanceEntry["status"], extra: Partial<AttendanceEntry> = {}): AttendanceEntry =>
    ({ employeeId: people[name]!.publicId, version: null, status, ...extra });
  const day = async (value?: string) => {
    const sheet = await attendance.day(actor(), { page: 1, pageSize: 50, date: value });
    parseOpenApiResponseBody("getAttendanceDay", 200, sheet);
    return sheet;
  };
  const row = async (value: string, name: string) => (await day(value)).data.find((item) => item.employee.id === people[name]!.publicId);

  beforeAll(async () => {
    userId = (await db!.user.create({ data: { emailNormalized: `adr051-${key()}@example.test`, displayName: NAME } })).id;
    const sar = await db!.currency.findUniqueOrThrow({ where: { scopeKey_code: { scopeKey: "GLOBAL", code: "SAR" } } });
    const organization = await db!.organization.create({ data: { name: `${NAME}-${key()}` } });
    const company = () => db!.company.create({ data: { organizationId: organization.id, baseCurrencyId: sar.id, name: `${NAME}-${key()}`, timezone: "Asia/Riyadh" } });
    companyId = (await company()).id;
    otherCompanyId = (await company()).id;
    await db!.userCompany.create({ data: { companyId, userId } });
    const employee = async (name: string, data: { companyId?: bigint; userId?: bigint; hireDate?: Date; terminationDate?: Date } = {}) => {
      people[name] = await db!.employee.create({
        data: { companyId, employeeNumber: name, nameAr: name, employmentType: "FULL_TIME", hireDate: date("2024-01-01"), createdById: userId, updatedById: userId,
          ...(data.terminationDate ? { status: "TERMINATED" as const, terminationReason: "Resigned" } : {}), ...data },
        select: { id: true, publicId: true },
      });
    };
    await employee("A-1");
    await employee("A-2");
    await employee("A-3");
    await employee("HR", { userId });
    await employee("LEFT", { terminationDate: date("2026-11-03") });
    await employee("NEW", { hireDate: date("2026-11-09") });
    await employee("OTHER", { companyId: otherCompanyId });
    const leaveType = await db!.hrLeaveType.create({
      data: { companyId, code: "LVT-1", nameAr: "سنوية", annualEntitlementDays: 21, longServiceEntitlementDays: 30, longServiceYears: 5, createdById: userId, updatedById: userId },
    });
    const leave = (name: string, data: { startDate: Date; endDate: Date; startHalf?: boolean; actualEndDate?: Date; status?: "APPROVED" | "PENDING_APPROVAL" }) => db!.hrLeaveRequest.create({
      data: { companyId, employeeId: people[name]!.id, leaveTypeId: leaveType.id, status: "APPROVED", submittedAt: new Date(), submittedById: userId,
        ...(data.status === "PENDING_APPROVAL" ? { activeSnapshotHashSha256: Buffer.alloc(32) } : { decidedAt: new Date(), decidedById: userId }), ...(data.actualEndDate ? { actualDays: 1, returnReason: "Back early", returnedAt: new Date(), returnedById: userId } : {}), days: 1, countMode: "WORKING_DAYS", weekendDays: "5,6", createdById: userId, updatedById: userId, ...data },
    });
    // A-2 came back early, so 4 November is a normal day again; the 8th is a half day.
    await leave("A-2", { startDate: date("2026-11-02"), endDate: date("2026-11-05"), actualEndDate: date("2026-11-03") });
    await leave("A-2", { startDate: date("2026-11-08"), endDate: date("2026-11-08"), startHalf: true });
    await leave("A-3", { startDate: date("2026-11-02"), endDate: date("2026-11-02"), status: "PENDING_APPROVAL" });
    await db!.hrCompanyHoliday.create({ data: { companyId, holidayDate: date("2026-11-05"), nameAr: "عطلة الشركة", createdById: userId } });
  });

  afterAll(async () => { await db?.$disconnect(); });

  it("lists who was employed that day with the day off and the leave share, never the leave type", async () => {
    const sheet = await day();
    expect(sheet).toMatchObject({ date: "2026-11-10", today: "2026-11-10", dayType: "WORKDAY", holidayName: null });
    expect(sheet.data.map((item) => item.employee.employeeNumber)).toEqual(["A-1", "A-2", "A-3", "HR", "NEW"]);
    expect((await day("2026-11-02")).data.map((item) => [item.employee.employeeNumber, item.leaveShare, item.own]))
      .toEqual([["A-1", 0, false], ["A-2", 1, false], ["A-3", 0, false], ["HR", 0, true], ["LEFT", 0, false]]);
    expect((await row("2026-11-04", "A-2"))!.leaveShare).toBe(0);
    expect((await row("2026-11-08", "A-2"))!.leaveShare).toBe(0.5);
    expect(await day("2026-11-05")).toMatchObject({ dayType: "HOLIDAY", holidayName: "عطلة الشركة" });
    expect((await day("2026-11-06")).dayType).toBe("WEEKEND");
    expect(JSON.stringify(await day("2026-11-02"))).not.toContain("سنوية");
  });

  it("saves, corrects and clears a day, and replays a repeated command", async () => {
    const command = key();
    const entries = [entry("A-1", "PRESENT", { checkIn: "08:00", checkOut: "16:30" }), entry("A-3", "ABSENT", { note: "لم يتصل" })];
    const first = await save("2026-11-02", entries, command);
    parseOpenApiResponseBody("saveAttendanceDay", 200, first);
    expect(await save("2026-11-02", entries, command)).toEqual(first);
    await expect(save("2026-11-02", [entries[0]!], command)).rejects.toMatchObject({ reason: "IDEMPOTENCY_MISMATCH" });
    expect((await row("2026-11-02", "A-1"))!.record).toMatchObject({ status: "PRESENT", workedMinutes: 510, version: 0 });

    // Someone who still sees an empty row cannot overwrite the record, and nothing else in that sheet is saved.
    await expect(save("2026-11-02", [entry("LEFT", "PRESENT"), entry("A-1", "LATE")])).rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    expect((await row("2026-11-02", "LEFT"))!.record).toBeNull();

    await save("2026-11-02", [entry("A-1", "LATE", { version: 0, checkIn: "09:15" }), entry("A-3", null, { version: 0 })]);
    expect((await row("2026-11-02", "A-1"))!.record).toMatchObject({ status: "LATE", checkIn: "09:15", checkOut: null, version: 1 });
    expect((await row("2026-11-02", "A-3"))!.record).toBeNull();
    const audits = await db!.auditLog.findMany({ where: { companyId, action: "ATTENDANCE_DAY_SAVED", entityId: "2026-11-02" }, orderBy: { id: "asc" } });
    expect(audits).toHaveLength(2);
    expect(audits[1]!.details).toMatchObject({ changes: [{ before: { status: "PRESENT" }, after: { status: "LATE" } }, { before: { status: "ABSENT" }, after: null }] });
  });

  it.each([
    ["a future day", "2026-11-11", () => entry("A-1", "PRESENT"), "ATTENDANCE_FUTURE_DATE"],
    ["the recorder's own row", "2026-11-03", () => entry("HR", "PRESENT"), "ATTENDANCE_OWN_RECORD"],
    ["a day after service ended", "2026-11-04", () => entry("LEFT", "PRESENT"), "ATTENDANCE_NOT_EMPLOYED"],
    ["a day before hiring", "2026-11-08", () => entry("NEW", "PRESENT"), "ATTENDANCE_NOT_EMPLOYED"],
    ["absence on a full leave day", "2026-11-03", () => entry("A-2", "ABSENT"), "ATTENDANCE_ABSENT_ON_LEAVE"],
    ["absence on a holiday", "2026-11-05", () => entry("A-1", "ABSENT"), "ATTENDANCE_ABSENT_ON_DAY_OFF"],
    ["times for an absent employee", "2026-11-03", () => entry("A-1", "ABSENT", { checkIn: "08:00" }), "ATTENDANCE_INVALID_TIMES"],
    ["a check-out without a check-in", "2026-11-03", () => entry("A-1", "PRESENT", { checkOut: "16:00" }), "ATTENDANCE_INVALID_TIMES"],
    ["an employee of another company", "2026-11-03", () => entry("OTHER", "PRESENT"), "ATTENDANCE_EMPLOYEE_NOT_FOUND"],
  ])("refuses %s", async (_label, value, input, reason) => {
    await expect(save(value, [input()])).rejects.toMatchObject({ reason });
  });

  it("refuses the same employee twice", async () => {
    await expect(save("2026-11-03", [entry("A-1", "PRESENT"), entry("A-1", "ABSENT")])).rejects.toMatchObject({ reason: "ATTENDANCE_DUPLICATE_EMPLOYEE" });
  });

  it("lets only one of two simultaneous recorders fill an empty row", async () => {
    const results = await Promise.allSettled([save("2026-11-09", [entry("A-3", "PRESENT")]), save("2026-11-09", [entry("A-3", "ABSENT")])]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { reason: "VERSION_CONFLICT" } });
  });

  it("totals the month up to today in the company's timezone", async () => {
    await save("2026-11-08", [entry("A-2", "ABSENT")]);
    const month = await attendance.month(actor(), { page: 1, pageSize: 50 });
    parseOpenApiResponseBody("getAttendanceMonth", 200, month);
    expect(month).toMatchObject({ month: "2026-11", through: "2026-11-10" });
    const totals = Object.fromEntries(month.data.map((item) => [item.employee.employeeNumber, item]));
    // Workdays 1 to 4 and 8 to 10; the 5th is a holiday, the 6th and 7th the weekend.
    expect(totals["A-1"]).toMatchObject({ workdays: 7, presentDays: 1, lateDays: 1, absentDays: 0, unrecordedDays: 6 });
    expect(totals["A-2"]).toMatchObject({ workdays: 7, leaveDays: 2.5, absentDays: 0.5, unrecordedDays: 4 });
    expect(totals["LEFT"]).toMatchObject({ workdays: 3, unrecordedDays: 3 });
    expect(totals["NEW"]).toMatchObject({ workdays: 2 });
    expect(totals["OTHER"]).toBeUndefined();
    const report = await attendance.monthReport(actor(), { month: "2026-11" });
    expect(report.data).toEqual(month.data);
    const file = attendanceMonthXlsx(report).toString("latin1");
    expect(file.startsWith("PK")).toBe(true);
    expect(await attendance.month(actor(), { page: 1, pageSize: 50, month: "2026-12" })).toMatchObject({ through: null, data: expect.arrayContaining([expect.objectContaining({ workdays: 0 })]) });
  });

  describe("closing a month (ADR-110)", () => {
    const month = async (search?: string) => {
      const sheet = await attendance.month(actor(), { page: 1, pageSize: 50, month: "2026-10", search });
      parseOpenApiResponseBody("getAttendanceMonth", 200, sheet);
      return sheet;
    };
    const close = (value = "2026-10", idempotencyKey = key()) => attendance.closeMonth(actor(), { month: value, idempotencyKey });
    const reopen = () => attendance.reopenMonth(actor(), { month: "2026-10", reason: "تصحيح يوم", idempotencyKey: key() });

    it("freezes the days and the totals, whatever changes afterwards, until it is reopened", async () => {
      await save("2026-10-05", [entry("A-1", "ABSENT")]);
      const before = await month();
      expect(before).toMatchObject({ closable: true, closure: null });
      const command = key();
      const first = await close("2026-10", command);
      parseOpenApiResponseBody("closeAttendanceMonth", 200, first);
      expect(await close("2026-10", command)).toEqual(first);

      const closed = await month();
      expect(closed).toMatchObject({ closable: false, through: "2026-10-31", closure: { closedBy: NAME } });
      expect(closed.data).toEqual(before.data);
      expect((await day("2026-10-05")).closed).toBe(true);
      await expect(save("2026-10-05", [entry("A-1", null, { version: 0 })])).rejects.toMatchObject({ reason: "ATTENDANCE_MONTH_CLOSED" });
      await expect(close()).rejects.toMatchObject({ reason: "ATTENDANCE_MONTH_CLOSED" });

      const holiday = await db!.hrCompanyHoliday.create({ data: { companyId, holidayDate: date("2026-10-06"), nameAr: "عطلة لاحقة", createdById: userId } });
      await db!.employee.update({ where: { id_companyId: { id: people["A-1"]!.id, companyId } }, data: { nameAr: "اسم جديد" } });
      expect((await month()).data).toEqual(before.data);
      expect((await month("A-1")).data).toHaveLength(1);
      expect(attendanceMonthXlsx(await attendance.monthReport(actor(), { month: "2026-10" })).toString("latin1").startsWith("PK")).toBe(true);

      parseOpenApiResponseBody("reopenAttendanceMonth", 200, await reopen());
      await expect(reopen()).rejects.toMatchObject({ reason: "ATTENDANCE_MONTH_NOT_CLOSED" });
      const live = await month("A-1");
      expect(live).toMatchObject({ closable: true, closure: null });
      expect(live.data[0]).toMatchObject({ employee: { nameAr: "اسم جديد" }, workdays: before.data[0]!.workdays - 1 });
      await save("2026-10-05", [entry("A-1", null, { version: 0 })]);
      await db!.hrCompanyHoliday.delete({ where: { id: holiday.id } });
      expect((await db!.auditLog.findMany({ where: { companyId, entityType: "ATTENDANCE_MONTH" }, orderBy: { id: "asc" } })).map((row) => [row.action, row.entityId]))
        .toEqual([["ATTENDANCE_MONTH_CLOSED", "2026-10"], ["ATTENDANCE_MONTH_REOPENED", "2026-10"]]);
    });

    it("refuses a month that has not ended", async () => {
      await expect(close("2026-11")).rejects.toMatchObject({ reason: "ATTENDANCE_MONTH_NOT_ENDED" });
      expect(await attendance.month(actor(), { page: 1, pageSize: 50 })).toMatchObject({ closable: false, closure: null });
    });

    it("never closes over a day that is being saved at the same moment", async () => {
      const [closing, saving] = await Promise.allSettled([close("2026-09"), save("2026-09-07", [entry("A-3", "PRESENT")])]);
      expect(closing.status).toBe("fulfilled");
      const totals = (await attendance.month(actor(), { page: 1, pageSize: 50, month: "2026-09" })).data.find((item) => item.employee.employeeNumber === "A-3")!;
      expect(totals.presentDays).toBe(saving.status === "fulfilled" ? 1 : 0);
      if (saving.status === "rejected") expect(saving.reason).toMatchObject({ reason: "ATTENDANCE_MONTH_CLOSED" });
      expect((await row("2026-09-07", "A-3"))!.record === null).toBe(saving.status === "rejected");
    });
  });
});
