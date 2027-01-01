import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import type { ProjectKind } from "../app-navigation";
import { AuthorizationProvider } from "../authorization-context";
import { I18nProvider, loadLocale, translate } from "../i18n";
import type { CurrentAuthorization } from "../types";
import { ProjectsPage } from "./ProjectsPage";

const render = (kinds: ProjectKind[], permissions: string[], kind?: ProjectKind) => {
  const authorization: CurrentAuthorization = {
    user: { id: "1", displayName: "Test" }, selectedCompany: { id: "1", name: "Test Co", timezone: "Asia/Riyadh" },
    permissions, modules: ["GENERAL_PROJECTS", "PROFESSIONAL_PROJECTS"],
  };
  return renderToStaticMarkup(<I18nProvider><AuthorizationProvider authorization={authorization}>
    <ProjectsPage notify={() => undefined} kinds={kinds} kind={kind} onKindChange={() => undefined} />
  </AuthorizationProvider></I18nProvider>);
};
const manage = ["general_projects.manage", "professional_projects.manage"];

describe("projects workspace", () => {
  beforeAll(async () => { await loadLocale("ar"); });

  it("offers the type filter only when both types are available", () => {
    expect(render(["internal", "client"], manage)).toContain(translate("projects.type.ALL"));
    expect(render(["internal"], manage)).not.toContain(translate("projects.type.ALL"));
    expect(render(["client"], manage)).not.toContain(translate("projects.type.ALL"));
  });

  it("offers team scope for internal projects only", () => {
    expect(render(["internal"], [])).toContain(translate("generalProjects.scope.FOLLOWING"));
    expect(render(["internal", "client"], [])).not.toContain(translate("generalProjects.scope.FOLLOWING"));
    expect(render(["client"], [])).not.toContain(translate("generalProjects.scope.FOLLOWING"));
  });

  it("lets a user create only a type they may manage in this company", () => {
    const both = render(["internal", "client"], manage);
    expect(both).toContain(translate("projects.newInternal"));
    expect(both).toContain(translate("projects.newClient"));
    expect(render(["internal"], manage)).not.toContain(translate("projects.newClient"));
    expect(render(["internal", "client"], ["general_projects.manage"])).not.toContain(translate("projects.newClient"));
  });
});
