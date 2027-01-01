import { describe, expect, it, vi } from "vitest";
import { createProjectRequestSender } from "./GeneralProjectsPage";
import { api, ApiError } from "./api";
import { isNavigationItemVisible, navigationItems, resolveAuthorizedView, visibleProjectKinds } from "./app-navigation";
import { authorizedPageRoute, pageRouteHash, parsePageRoute, replacementForLegacyLink } from "./page-section-navigation";
import { localeDictionary as ar } from "./i18n/locales/ar.locale";
import { localeDictionary as en } from "./i18n/locales/en.locale";
import { localeDictionary as hi } from "./i18n/locales/hi.locale";
import { localeDictionary as ur } from "./i18n/locales/ur.locale";

const item = navigationItems.find(entry => entry.view === "projects")!;
const access = (modules: string[], permissions: string[]) => ({
  hasSelectedCompany: true, platformOperations: false,
  moduleSet: new Set(modules) as Parameters<typeof isNavigationItemVisible>[1]["moduleSet"],
  permissionSet: new Set(permissions),
});

describe("project command recovery", () => {
  it("replays the key after a lost response and retires it only after success", async () => {
    const request = vi.fn().mockRejectedValueOnce(new TypeError("lost response"))
      .mockResolvedValue({ project: { id: "created-once" } });
    const send = createProjectRequestSender(request as typeof api);
    const command = { method: "POST", body: JSON.stringify({ nameAr: "Project" }), idempotencyKey: "first-key" };
    await expect(send("/general-projects", command)).rejects.toThrow("lost response");
    await send("/general-projects", { ...command, idempotencyKey: "retry-key" });
    expect(request.mock.calls[1][1].idempotencyKey).toBe("first-key");
    await send("/general-projects", { ...command, idempotencyKey: "next-intent-key" });
    expect(request.mock.calls[2][1].idempotencyKey).toBe("next-intent-key");
  });

  it("keeps uncertain attempts separate by endpoint and body, including server failures", async () => {
    const request = vi.fn().mockRejectedValue(new ApiError("unavailable", 503));
    const send = createProjectRequestSender(request as typeof api);
    for (const [path, body, key] of [
      ["/general-projects", "A", "a"], ["/general-projects", "B", "b"],
      ["/general-projects/p/comments", "A", "c"], ["/general-projects", "A", "retry"],
    ]) await expect(send(path, { method: "POST", body, idempotencyKey: key })).rejects.toThrow("unavailable");
    expect(request.mock.calls.map(call => call[1].idempotencyKey)).toEqual(["a", "b", "c", "a"]);
  });
});

const both = access(["GENERAL_PROJECTS", "PROFESSIONAL_PROJECTS"], ["general_projects.view", "professional_projects.view"]);
const clientOnly = access(["PROFESSIONAL_PROJECTS"], ["professional_projects.view"]);
const internalOnly = access(["GENERAL_PROJECTS"], ["general_projects.view"]);

describe("one projects workspace (ADR-182)", () => {
  it("shows a single projects entry beside the service catalog", () => {
    expect(item.label).toBe("nav.projects");
    expect(navigationItems.filter(entry => entry.group === "projects").map(entry => entry.view)).toEqual(["services", "projects"]);
  });

  it("opens for either type and lists only the types the company and user have", () => {
    for (const [granted, kinds] of [[both, ["internal", "client"]], [clientOnly, ["client"]], [internalOnly, ["internal"]]] as const) {
      expect(isNavigationItemVisible(item, granted)).toBe(true);
      expect(visibleProjectKinds(granted)).toEqual(kinds);
    }
  });

  it("stays hidden without a type's own module and permission together", () => {
    for (const denied of [
      access([], []),
      access([], ["general_projects.view", "professional_projects.view"]),
      access(["GENERAL_PROJECTS", "PROFESSIONAL_PROJECTS"], []),
      access(["GENERAL_PROJECTS"], ["professional_projects.view"]),
      access(["PROFESSIONAL_PROJECTS"], ["general_projects.view"]),
    ]) {
      expect(isNavigationItemVisible(item, denied)).toBe(false);
      expect(resolveAuthorizedView("projects", denied)).toBe("home");
    }
  });

  it("turns the two former links into the workspace filtered by type", () => {
    const client = parsePageRoute("#professionalProjects");
    const internal = parsePageRoute("#generalProjects");
    expect(client).toEqual({ view: "projects", section: "client" });
    expect(internal).toEqual({ view: "projects", section: "internal" });
    expect(pageRouteHash(client)).toBe("projects?section=client");
    expect(replacementForLegacyLink("#professionalProjects")).toBe("projects?section=client");
    expect(replacementForLegacyLink("#generalProjects")).toBe("projects?section=internal");
    expect(replacementForLegacyLink("#projects?section=client")).toBeNull();
    expect(parsePageRoute("#projects?section=internal")).toEqual(internal);
    expect(authorizedPageRoute(client, both)).toEqual(client);
    expect(authorizedPageRoute(internal, both)).toEqual(internal);
  });

  it("drops the type filter of a former link the user cannot open", () => {
    expect(authorizedPageRoute(parsePageRoute("#professionalProjects"), internalOnly)).toEqual({ view: "projects" });
    expect(authorizedPageRoute(parsePageRoute("#generalProjects"), clientOnly)).toEqual({ view: "projects" });
    expect(authorizedPageRoute(parsePageRoute("#generalProjects"), access([], []))).toEqual({ view: "home" });
    expect(parsePageRoute("#projects?section=unknown")).toEqual({ view: "projects" });
  });

  it("leaves neither former project name in any interface text", () => {
    const former = [
      [ar, /(?:ال)?(?:مشاريع|مشروع)(?: والقضايا)? (?:ال)?(?:مهني|عام)/u],
      [en, /(?:professional|general) projects?/iu],
      [ur, /(?:پیشہ ورانہ|عمومی) منصوب/u],
      [hi, /(?:पेशेवर|सामान्य) परियोजना/u],
    ] as const;
    for (const [dictionary, name] of former) {
      expect(Object.entries(dictionary).filter(([, text]) => name.test(text))).toEqual([]);
    }
  });
});
