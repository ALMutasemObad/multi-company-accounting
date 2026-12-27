import { beforeAll, describe, expect, it } from "vitest";
import { createTranslator, loadLocale } from "./i18n/core";
import { importRowErrorMessage } from "./DataImportsPage";

beforeAll(async () => { await Promise.all([loadLocale("ar"), loadLocale("en")]); });

describe("import row errors (task 113)", () => {
  it("shows the specific imports.error message, not the generic business-rule text", () => {
    const t = createTranslator("ar");
    expect(importRowErrorMessage("REQUIRED", t)).toBe(t("imports.error.required"));
    expect(importRowErrorMessage("INVALID_DATE", t)).toBe(t("imports.error.date"));
    expect(importRowErrorMessage("REQUIRED", t)).not.toBe(t("errors.BUSINESS_RULE_VIOLATION"));
    expect(importRowErrorMessage("INVALID_DATE", t)).not.toBe(t("errors.BUSINESS_RULE_VIOLATION"));
  });

  it("maps header codes and translates in English too", () => {
    const t = createTranslator("en");
    expect(importRowErrorMessage("MISSING_HEADER", t)).toBe(t("imports.error.header"));
    expect(importRowErrorMessage("UNKNOWN_HEADER", t)).toBe(t("imports.error.header"));
    expect(importRowErrorMessage("INVALID_EMAIL", t)).toBe("The email address is invalid.");
  });

  it("keeps the generic fallback for codes outside the map", () => {
    const t = createTranslator("ar");
    expect(importRowErrorMessage("SOME_UNKNOWN_CODE", t)).toBe(t("errors.BUSINESS_RULE_VIOLATION"));
  });
});
