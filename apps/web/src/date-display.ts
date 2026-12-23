import { activeIntlLocale } from "./i18n";

/** ADR-132: one way to show a calendar date. Values are company calendar dates
 * (`YYYY-MM-DD`, or an ISO instant whose first ten characters are that date). They are shown
 * in the interface language, on the Gregorian calendar with Latin digits, and never shifted by
 * the browser's time zone. */
const calendarDatePattern = /^(\d{4})-(\d{2})-(\d{2})/u;

function calendarDate(value: string): Date | null {
  const match = calendarDatePattern.exec(value);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== match[0] ? null : date;
}

const formatter = (locale: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(locale, { ...options, calendar: "gregory", numberingSystem: "latn", timeZone: "UTC" });

/** "23 Dec 2026" in the interface language. Unknown values are shown as they are; empty ones as a dash. */
export function formatCalendarDate(value: string | null | undefined, locale = activeIntlLocale()): string {
  if (!value) return "—";
  const date = calendarDate(value);
  return date ? formatter(locale, { day: "numeric", month: "short", year: "numeric" }).format(date) : value;
}

/** "December 2026" in the interface language, for a value inside the month. */
export function formatCalendarMonth(value: string | null | undefined, locale = activeIntlLocale()): string {
  if (!value) return "—";
  const date = calendarDate(value.length === 7 ? `${value}-01` : value);
  return date ? formatter(locale, { month: "long", year: "numeric" }).format(date) : value;
}

/** The last day a period covers when the server stores its end as the first day after it. */
export function lastIncludedDay(endExclusive: string): string {
  const date = calendarDate(endExclusive);
  if (!date) return endExclusive;
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** "1 Dec 2026 – 31 Dec 2026" for a period whose end is excluded. */
export function formatExclusivePeriod(start: string, endExclusive: string, locale = activeIntlLocale()): string {
  return `${formatCalendarDate(start, locale)} – ${formatCalendarDate(lastIncludedDay(endExclusive), locale)}`;
}
