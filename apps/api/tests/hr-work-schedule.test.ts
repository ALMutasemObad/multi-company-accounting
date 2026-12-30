import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  crossesMidnight,
  durationMinutes,
  formatWorkDays,
  isValidWorkSchedule,
  normalizeWorkDays,
  parseWorkDays,
} from "../src/hr/hr-work-schedule.js";

describe("ADR-053 work schedule times", () => {
  it("treats an end at or before the start as crossing midnight", () => {
    expect(crossesMidnight("08:00", "16:00")).toBe(false);
    expect(crossesMidnight("22:00", "06:00")).toBe(true);
    expect(crossesMidnight("08:00", "08:00")).toBe(true);
    expect(crossesMidnight("00:00", "23:59")).toBe(false);
  });

  it("measures the shift length across midnight, 24 hours when equal", () => {
    expect(durationMinutes("08:00", "16:30")).toBe(510);
    expect(durationMinutes("22:00", "06:00")).toBe(480);
    expect(durationMinutes("23:30", "00:30")).toBe(60);
    expect(durationMinutes("08:00", "08:00")).toBe(1440);
  });

  it("normalizes work days and rejects empty, duplicate, or out-of-range sets", () => {
    expect(normalizeWorkDays([4, 0, 1, 2, 3])).toEqual([0, 1, 2, 3, 4]);
    expect(normalizeWorkDays([5])).toEqual([5]);
    expect(normalizeWorkDays([])).toBeNull();
    expect(normalizeWorkDays([1, 1])).toBeNull();
    expect(normalizeWorkDays([7])).toBeNull();
    expect(normalizeWorkDays([-1])).toBeNull();
    expect(normalizeWorkDays([1.5])).toBeNull();
    expect(formatWorkDays([4, 0, 1])).toBe("0,1,4");
    expect(parseWorkDays("0,1,4")).toEqual([0, 1, 4]);
    // Malformed stored values read as no days, so validation rejects them.
    expect(parseWorkDays("")).toEqual([]);
    expect(parseWorkDays("1,9")).toEqual([]);
  });

  it("validates the whole schedule beyond the contract guards", () => {
    const valid = { nameAr: "دوام صباحي", startTime: "08:00", endTime: "16:00", workDays: [0, 1, 2, 3, 4], lateGraceMinutes: 10 };
    expect(isValidWorkSchedule(valid)).toBe(true);
    expect(isValidWorkSchedule({ ...valid, startTime: "24:00" })).toBe(false);
    expect(isValidWorkSchedule({ ...valid, endTime: "8:00" })).toBe(false);
    expect(isValidWorkSchedule({ ...valid, workDays: [] })).toBe(false);
    expect(isValidWorkSchedule({ ...valid, lateGraceMinutes: -1 })).toBe(false);
    expect(isValidWorkSchedule({ ...valid, lateGraceMinutes: 721 })).toBe(false);
    expect(isValidWorkSchedule({ ...valid, nameAr: "  " })).toBe(false);
  });
});

describe("ADR-053 slice 1 migration", () => {
  const migration = readFileSync(
    new URL("../prisma/migrations/20261227230000_hr_work_schedules/migration.sql", import.meta.url),
    "utf8",
  );
  const rollback = readFileSync(
    new URL("../prisma/migrations/20261227230000_hr_work_schedules/rollback.sql", import.meta.url),
    "utf8",
  );

  it("creates only the new table and enforces one default per company", () => {
    expect(migration).toContain("CREATE TABLE `hr_work_schedules`");
    expect(migration).toContain("UNIQUE INDEX `hr_work_schedules_default_company_key`(`default_company_id`)");
    expect(migration).toContain("UNIQUE INDEX `hr_work_schedules_id_company_id_key`(`id`, `company_id`)");
    expect(migration).not.toMatch(/ALTER TABLE `(?!hr_work_schedules`)/u);
    expect(migration).not.toMatch(/DROP|DELETE FROM|UPDATE `/u);
  });

  it("rolls back by dropping only the new table", () => {
    expect(rollback).toContain("DROP TABLE `hr_work_schedules`;");
    expect(rollback).not.toMatch(/ALTER TABLE|DELETE FROM/u);
  });
});
