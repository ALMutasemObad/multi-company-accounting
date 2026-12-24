import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createTranslator, loadLocale } from "./i18n/core";
import { Pagination, tableClipState } from "./ui";

vi.mock("./i18n", async (original) => ({
  ...await original<typeof import("./i18n")>(),
  useI18n: () => ({
    t: createTranslator("ar"),
    formatNumber: (value: number) => String(value),
  }),
}));
beforeAll(async () => { await loadLocale("ar"); });

describe("pagination (task 55)", () => {
  it("renders nothing when everything fits on one page", () => {
    expect(renderToStaticMarkup(<Pagination page={1} totalPages={1} total={3} onChange={() => undefined} />)).toBe("");
    expect(renderToStaticMarkup(<Pagination page={1} totalPages={0} total={0} onChange={() => undefined} />)).toBe("");
  });

  it("renders navigation when there is more than one page", () => {
    const html = renderToStaticMarkup(<Pagination page={1} totalPages={4} total={37} onChange={() => undefined} />);
    expect(html).toContain("pagination");
    expect(html).toContain(createTranslator("ar")("common.next"));
  });
});

describe("table clipped-edge shadow state (task 55)", () => {
  it("marks only the reading-direction end before scrolling, in both directions", () => {
    expect(tableClipState(0, 900, 390, false)).toEqual({ clippedStart: false, clippedEnd: true });
    expect(tableClipState(0, 900, 390, true)).toEqual({ clippedStart: false, clippedEnd: true });
  });

  it("drops the end shadow once the reader reaches the end", () => {
    expect(tableClipState(510, 900, 390, false)).toEqual({ clippedStart: true, clippedEnd: false });
    expect(tableClipState(-510, 900, 390, true)).toEqual({ clippedStart: true, clippedEnd: false });
  });

  it("marks both edges mid-scroll and neither when the table fits", () => {
    expect(tableClipState(-200, 900, 390, true)).toEqual({ clippedStart: true, clippedEnd: true });
    expect(tableClipState(0, 390, 390, true)).toEqual({ clippedStart: false, clippedEnd: false });
  });
});
