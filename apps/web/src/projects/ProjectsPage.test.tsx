import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ProjectKind } from "../app-navigation";
import { I18nProvider, loadLocale } from "../i18n";
import { ProjectsPage } from "./ProjectsPage";

vi.mock("../GeneralProjectsPage", () => ({ GeneralProjectsPage: () => <p>internal-page</p> }));
vi.mock("../ProfessionalProjectsPage", () => ({ ProfessionalProjectsPage: () => <p>client-page</p> }));

const render = (kinds: ProjectKind[], kind?: ProjectKind) => renderToStaticMarkup(
  <I18nProvider><ProjectsPage notify={() => undefined} kinds={kinds} kind={kind} onKindChange={() => undefined} /></I18nProvider>,
);

describe("projects workspace", () => {
  beforeAll(async () => { await loadLocale("ar"); });

  it("offers the type choice only when both types are available", () => {
    expect(render(["internal", "client"])).toContain('role="tablist"');
    expect(render(["internal"])).not.toContain('role="tablist"');
    expect(render(["client"])).not.toContain('role="tablist"');
  });

  it("mounts only the selected type, so the other one requests nothing", () => {
    const client = render(["internal", "client"], "client");
    expect(client).toContain("client-page");
    expect(client).not.toContain("internal-page");
    expect(render(["internal"], "client")).toContain("internal-page");
    expect(render([])).toBe("");
  });
});
