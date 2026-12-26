import type { Page, Route } from "@playwright/test";
import { authenticatedCsrfResponse, authMeResponse, e2eCompany } from "./auth-me-mock.js";
import type { PlatformModuleCode } from "../../apps/web/src/types.js";

/**
 * Shared shell for the wave-4 E2E specs (ADR-070..073), following the
 * bank-reconciliation style: the real web UI against a mocked API whose state
 * lives only inside the test, so nothing is left behind. The caller's handler
 * runs first and returns true when it answered; the authenticated shell
 * (CSRF, companies, /auth/me, empty notifications) is answered here.
 */
export const listMeta = (total: number) => ({ page: 1, pageSize: 100, total, totalPages: total ? 1 : 0 });

export type MockRequest = {
  path: string;
  method: string;
  url: URL;
  body: Record<string, unknown>;
  headers: Record<string, string>;
};

export type MockRespond = {
  json: (body: unknown, status?: number) => Promise<void>;
  empty: (status?: number) => Promise<void>;
};

export type MockHandler = (request: MockRequest, respond: MockRespond) => Promise<boolean> | boolean;

export async function mockWave4Api(
  page: Page,
  options: {
    permissions: readonly string[];
    modules: readonly PlatformModuleCode[];
    user?: { id: string; displayName: string };
    handler?: MockHandler;
  },
) {
  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  await page.route("**/api/v1/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/u, "");
    const method = request.method();
    let body: Record<string, unknown> = {};
    try {
      body = (request.postDataJSON() as Record<string, unknown> | null) ?? {};
    } catch {
      body = {};
    }
    const respond: MockRespond = {
      json: (payload, status = 200) =>
        route.fulfill({ status, contentType: "application/json", body: JSON.stringify(payload) }),
      empty: (status = 204) => route.fulfill({ status, body: "" }),
    };

    if (await options.handler?.({ path, method, url, body, headers: request.headers() }, respond)) return;

    if (path === "/auth/csrf") return respond.json(authenticatedCsrfResponse());
    if (path === "/auth/companies") return respond.json({ data: [e2eCompany] });
    if (path === "/auth/me") {
      const me = authMeResponse(options.permissions, options.modules);
      return respond.json(options.user ? { ...me, user: options.user } : me);
    }
    if (path === "/auth/context") return respond.empty();
    if (path === "/auth/social/providers") return respond.json({ google: false, apple: false });
    if (path === "/platform/capabilities") return respond.json({ platformOperations: false });
    if (path === "/organizations/workspaces") return respond.json({ data: [] });
    if (path === "/notifications") return respond.json({ data: [], unreadCount: 0 });
    // ADR-134: the approvals tabs read per-status counts; the generic list
    // payload below is not a valid counts response. Specs with approval
    // state answer this path in their own handler before reaching here.
    if (path === "/approval-requests/counts" && method === "GET") {
      return respond.json({ counts: { PENDING: 0, APPROVED: 0, REJECTED: 0, CANCELLED: 0 }, total: 0 });
    }
    if (method === "GET") return respond.json({ data: [], meta: listMeta(0) });
    return respond.empty();
  });
}
