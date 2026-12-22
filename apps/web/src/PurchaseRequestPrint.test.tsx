import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createTranslator, loadLocale, localeDetails, type Locale } from "./i18n/core";
import {
  purchaseRequestPrintCss,
  purchaseRequestPrintModel,
  PurchaseRequestPrintSheet,
  type PurchaseRequestPrintRequest,
} from "./PurchaseRequestPrint";

const state = vi.hoisted(() => ({ locale: "ar" as Locale }));
// Rendering uses React DOM server and the actual dictionaries; this is not a
// browser test, so only the i18n context hook is substituted.
vi.mock("./i18n", async (original) => ({
  ...await original<typeof import("./i18n")>(),
  useI18n: () => ({
    locale: state.locale,
    dir: localeDetails[state.locale].dir,
    intlLocale: localeDetails[state.locale].intl,
    t: createTranslator(state.locale),
  }),
}));

beforeAll(async () => {
  for (const locale of ["ar", "en", "hi", "ur"] as const) await loadLocale(locale);
});

const request: PurchaseRequestPrintRequest = {
  code: "PR-000007",
  status: "APPROVED",
  requestDate: "2026-12-20",
  neededBy: "2026-12-27",
  suggestedSupplier: { nameAr: "Acme Trading" },
  estimatedTotal: "225.0000",
  lines: [
    { lineNumber: 1, description: "Widget", quantity: "10.000000", estimatedUnitPrice: "20.0000", estimatedAmount: "200.0000" },
    { lineNumber: 2, description: "Gadget", quantity: "0.500000", estimatedUnitPrice: "50.0000", estimatedAmount: "25.0000" },
  ],
};

describe("purchase request print model (ADR-092)", () => {
  it("prints the code, dates, suggested supplier, status and lines with trimmed quantities", () => {
    expect(purchaseRequestPrintModel(request)).toEqual({
      code: "PR-000007",
      status: "APPROVED",
      requestDate: "2026-12-20",
      neededBy: "2026-12-27",
      suggestedSupplierName: "Acme Trading",
      estimatedTotal: "225.0000",
      lines: [
        { lineNumber: 1, description: "Widget", quantity: "10", estimatedUnitPrice: "20.0000", estimatedAmount: "200.0000" },
        { lineNumber: 2, description: "Gadget", quantity: "0.5", estimatedUnitPrice: "50.0000", estimatedAmount: "25.0000" },
      ],
    });
  });

  it("keeps a missing needed-by date and suggested supplier empty", () => {
    const model = purchaseRequestPrintModel({ ...request, neededBy: null, suggestedSupplier: null });
    expect(model?.neededBy).toBeNull();
    expect(model?.suggestedSupplierName).toBeNull();
  });

  it("gives a cancelled request no sheet", () => {
    expect(purchaseRequestPrintModel({ ...request, status: "CANCELLED" })).toBeNull();
    state.locale = "en";
    const html = renderToStaticMarkup(<PurchaseRequestPrintSheet request={{ ...request, status: "CANCELLED" }} />);
    expect(html).toBe("");
  });
});

describe("purchase request print sheet", () => {
  it.each(["ar", "en", "hi", "ur"] as const)("renders the %s sheet in its own direction", (locale) => {
    state.locale = locale;
    const t = createTranslator(locale);
    const html = renderToStaticMarkup(<PurchaseRequestPrintSheet request={request} />);
    expect(html).toContain(`dir="${localeDetails[locale].dir}"`);
    expect(html).toContain(`lang="${locale}"`);
    expect(html).toContain(t("purchaseRequests.print.title"));
    expect(html).toContain("PR-000007");
    expect(html).toContain("2026-12-20");
    expect(html).toContain("2026-12-27");
    expect(html).toContain("Acme Trading");
    expect(html).toContain(t("purchaseRequests.status.APPROVED"));
    expect(html).toContain("Widget");
    expect(html).toContain("Gadget");
    expect(html).toContain(t("purchaseRequests.print.signature"));
  });

  it("hides the sheet on screen and hides the rest of the interface when printing", () => {
    expect(purchaseRequestPrintCss).toContain(".purchase-request-print { display: none; }");
    expect(purchaseRequestPrintCss).toContain("@media print");
    expect(purchaseRequestPrintCss).toContain("body > *:not(.purchase-request-print) { display: none !important; }");
  });
});
