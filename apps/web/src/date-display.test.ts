import { describe, expect, it } from "vitest";
import { formatCalendarDate, formatCalendarMonth, formatExclusivePeriod, lastIncludedDay } from "./date-display";

describe("calendar date display (ADR-132)", () => {
  it("shows a company date in the interface language on the Gregorian calendar with Latin digits", () => {
    expect(formatCalendarDate("2026-12-23", "ar-SA-u-nu-latn")).toBe("23 ديسمبر 2026");
    expect(formatCalendarDate("2026-12-23", "en-US-u-nu-latn")).toBe("Dec 23, 2026");
    expect(formatCalendarDate("2026-12-23T00:00:00.000Z", "en-US-u-nu-latn")).toBe("Dec 23, 2026");
  });

  it("keeps empty and unknown values readable", () => {
    expect(formatCalendarDate(null, "en-US")).toBe("—");
    expect(formatCalendarDate("2026-02-30", "en-US")).toBe("2026-02-30");
  });

  it("names a payroll month", () => {
    expect(formatCalendarMonth("2026-01-01T00:00:00.000Z", "ar-SA-u-nu-latn")).toBe("يناير 2026");
    expect(formatCalendarMonth("2026-01", "en-US-u-nu-latn")).toBe("January 2026");
  });

  it("shows the last day a period covers, not the first day after it", () => {
    expect(lastIncludedDay("2026-02-01")).toBe("2026-01-31");
    expect(lastIncludedDay("2028-03-01T00:00:00.000Z")).toBe("2028-02-29");
    expect(formatExclusivePeriod("2026-01-01", "2026-02-01", "en-US-u-nu-latn")).toBe("Jan 1, 2026 – Jan 31, 2026");
  });
});
