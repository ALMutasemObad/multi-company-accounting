import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { AuthorizationProvider } from "../authorization-context";
import { I18nProvider, loadLocale, translate } from "../i18n";
import type { CurrentAuthorization } from "../types";
import { ProfessionalProjectsPage } from "./ProfessionalProjectsPage";

const render = (permissions: string[], projectId: string | null) => {
  const authorization: CurrentAuthorization = {
    user: { id: "1", displayName: "Test" }, selectedCompany: { id: "1", name: "Test Co", timezone: "Asia/Riyadh" },
    permissions, modules: ["PROFESSIONAL_PROJECTS"],
  };
  return renderToStaticMarkup(<I18nProvider><AuthorizationProvider authorization={authorization}>
    <ProfessionalProjectsPage notify={() => undefined} projectId={projectId} creating={false} />
  </AuthorizationProvider></I18nProvider>);
};

describe("client project page", () => {
  beforeAll(async () => { await loadLocale("ar"); });

  it("offers a new project beside the conflict checks only, and only to a user who may create one", () => {
    const label = translate("professional.newProject");
    const view = "professional_projects.view"; const manage = "professional_projects.manage";
    expect(render([view, manage], null)).toContain(label);
    expect(render([view], null)).not.toContain(label);
    expect(render([view, manage], "project-1")).not.toContain(label);
  });
});
