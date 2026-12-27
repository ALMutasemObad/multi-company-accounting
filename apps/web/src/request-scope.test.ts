import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createTranslator, loadLocale, setActiveLocale } from "./i18n/core";
import { RequestError } from "./request-scope";

beforeAll(async () => { await Promise.all([loadLocale("ar"), loadLocale("en")]); });
afterEach(() => setActiveLocale("ar"));

describe("RequestError message (task 114)", () => {
  it("is translated instead of raw Request network text", () => {
    const t = createTranslator("ar");
    expect(new RequestError("network").message).toBe(t("authResilience.network"));
    expect(new RequestError("response").message).toBe(t("authResilience.network"));
    expect(new RequestError("timeout").message).toBe(t("authResilience.timeout"));
    expect(new RequestError("cancelled").message).toBe(t("authResilience.cancelled"));
    for (const kind of ["network", "response", "timeout", "cancelled"] as const) {
      expect(new RequestError(kind).message).not.toMatch(/^Request (network|response|timeout|cancelled)$/u);
      expect(new RequestError(kind).kind).toBe(kind);
    }
  });

  it("follows the active locale", () => {
    setActiveLocale("en");
    expect(new RequestError("network").message).toBe(createTranslator("en")("authResilience.network"));
  });
});
