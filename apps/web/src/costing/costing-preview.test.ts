import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api";
import { loadLocale } from "../i18n";
import { PUBLIC_COSTING_PREVIEW_URL, publicCostingPreview } from "./costing-preview";
import { isPublicCostingLocation } from "./PublicCostingPage";

// ADR-170: the public calculator page sends its preview without cookies, to
// the session-free endpoint only.
beforeAll(async () => { await loadLocale("ar"); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("public costing preview", () => {
  it("posts to the public endpoint without credentials", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(publicCostingPreview({ lines: [] })).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(PUBLIC_COSTING_PREVIEW_URL);
    expect(url).toBe("/api/v1/public/costing/preview");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("omit");
    expect(new Headers(init.headers).has("X-CSRF-Token")).toBe(false);
  });

  it("turns an error response into an ApiError with its reason", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ status: 422, code: "BUSINESS_RULE_VIOLATION", reason: "COSTING_INVALID_INPUT" }), { status: 422 })));
    const failure = await publicCostingPreview({}).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 422, reason: "COSTING_INVALID_INPUT" });
  });

  it("matches only the public calculator path", () => {
    expect(isPublicCostingLocation("/cost-calculator")).toBe(true);
    expect(isPublicCostingLocation("/cost-calculator/")).toBe(true);
    expect(isPublicCostingLocation("/")).toBe(false);
    expect(isPublicCostingLocation("/cost-calculator/cards")).toBe(false);
  });
});
