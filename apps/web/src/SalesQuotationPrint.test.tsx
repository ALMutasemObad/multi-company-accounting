import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createTranslator, loadLocale, localeDetails, type Locale } from "./i18n/core";
import {
  quotationPrintModel,
  salesQuotationPrintCss,
  SalesQuotationPrintSheet,
  type QuotationPrintOrder,
} from "./SalesQuotationPrint";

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

const order: QuotationPrintOrder = {
  quotationCode: "QT-000009",
  customerName: "Acme Trading",
  currency: { code: "SAR" },
  quotationDate: "2026-12-20",
  validUntil: "2027-01-19",
  total: "275.0000",
  notes: "Delivery within two weeks",
  lines: [
    { lineNumber: 1, description: "Widget", quantity: "2.000000", unitPrice: "100.0000", discountAmount: "10.0000", netAmount: "190.0000" },
    { lineNumber: 2, description: "Gadget", quantity: "0.500000", unitPrice: "170.0000", discountAmount: "0.0000", netAmount: "85.0000" },
  ],
};

describe("quotation print model (ADR-075)", () => {
  it("prints every line with quantity, price, discount and net", () => {
    expect(quotationPrintModel(order)).toEqual({
      code: "QT-000009",
      quotationDate: "2026-12-20",
      validUntil: "2027-01-19",
      customerName: "Acme Trading",
      currencyCode: "SAR",
      total: "275.00",
      notes: "Delivery within two weeks",
      lines: [
        { lineNumber: 1, description: "Widget", quantity: "2", unitPrice: "100.00", discountAmount: "10.00", netAmount: "190.00" },
        { lineNumber: 2, description: "Gadget", quantity: "0.5", unitPrice: "170.00", discountAmount: "0.00", netAmount: "85.00" },
      ],
    });
  });

  it("keeps a missing validity date and notes empty", () => {
    const model = quotationPrintModel({ ...order, validUntil: null, notes: null });
    expect(model.validUntil).toBeNull();
    expect(model.notes).toBeNull();
  });
});

describe("quotation print sheet", () => {
  it.each(["ar", "en", "hi", "ur"] as const)("renders the %s sheet in its own direction", (locale) => {
    state.locale = locale;
    const t = createTranslator(locale);
    const html = renderToStaticMarkup(<SalesQuotationPrintSheet order={order} />);
    expect(html).toContain(`dir="${localeDetails[locale].dir}"`);
    expect(html).toContain(`lang="${locale}"`);
    expect(html).toContain(t("salesOrders.print.title"));
    expect(html).toContain(t("salesOrders.print.code"));
    expect(html).toContain("QT-000009");
    expect(html).toContain("2026-12-20");
    expect(html).toContain(t("salesOrders.validUntil"));
    expect(html).toContain("2027-01-19");
    expect(html).toContain("Acme Trading");
    expect(html).toContain("Widget");
    expect(html).toContain("Gadget");
    expect(html).toContain(t("salesOrders.print.netAmount"));
    expect(html).toContain("275.00");
    expect(html).toContain("SAR");
    expect(html).toContain("Delivery within two weeks");
  });

  it("hides the sheet on screen and hides the rest of the interface when printing", () => {
    expect(salesQuotationPrintCss).toContain(".sales-quotation-print { display: none; }");
    expect(salesQuotationPrintCss).toContain("@media print");
    expect(salesQuotationPrintCss).toContain("body > *:not(.sales-quotation-print) { display: none !important; }");
  });
});
