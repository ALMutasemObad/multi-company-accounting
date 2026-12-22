import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createTranslator, loadLocale, localeDetails, type Locale } from "./i18n/core";
import {
  purchaseOrderPrintCss,
  purchaseOrderPrintModel,
  PurchaseOrderPrintSheet,
  type PurchaseOrderPrintOrder,
} from "./PurchaseOrderPrint";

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

const order: PurchaseOrderPrintOrder = {
  code: "PO-000011",
  status: "APPROVED",
  supplierName: "Acme Trading",
  currency: { code: "SAR" },
  orderDate: "2026-12-20",
  expectedDate: "2026-12-27",
  total: "225.0000",
  notes: "Deliver to the main warehouse",
  lines: [
    { lineNumber: 1, description: "Widget", quantity: "10.000000", unitPrice: "20.0000", discountAmount: "0.0000", netAmount: "200.0000" },
    { lineNumber: 2, description: "Gadget", quantity: "0.500000", unitPrice: "60.0000", discountAmount: "5.0000", netAmount: "25.0000" },
  ],
};

describe("purchase order print model (ADR-033)", () => {
  it("prints the code, dates, supplier, lines and total with trimmed quantities", () => {
    expect(purchaseOrderPrintModel(order)).toEqual({
      code: "PO-000011",
      orderDate: "2026-12-20",
      expectedDate: "2026-12-27",
      supplierName: "Acme Trading",
      currencyCode: "SAR",
      total: "225.0000",
      notes: "Deliver to the main warehouse",
      lines: [
        { lineNumber: 1, description: "Widget", quantity: "10", unitPrice: "20.0000", discountAmount: "0.0000", netAmount: "200.0000" },
        { lineNumber: 2, description: "Gadget", quantity: "0.5", unitPrice: "60.0000", discountAmount: "5.0000", netAmount: "25.0000" },
      ],
    });
  });

  it("gives a cancelled order no sheet", () => {
    expect(purchaseOrderPrintModel({ ...order, status: "CANCELLED" })).toBeNull();
    state.locale = "en";
    const html = renderToStaticMarkup(<PurchaseOrderPrintSheet order={{ ...order, status: "CANCELLED" }} />);
    expect(html).toBe("");
  });
});

describe("purchase order print sheet", () => {
  it.each(["ar", "en", "hi", "ur"] as const)("renders the %s sheet in its own direction", (locale) => {
    state.locale = locale;
    const t = createTranslator(locale);
    const html = renderToStaticMarkup(<PurchaseOrderPrintSheet order={order} />);
    expect(html).toContain(`dir="${localeDetails[locale].dir}"`);
    expect(html).toContain(`lang="${locale}"`);
    expect(html).toContain(t("purchaseOrders.print.title"));
    expect(html).toContain("PO-000011");
    expect(html).toContain("2026-12-20");
    expect(html).toContain("2026-12-27");
    expect(html).toContain("Acme Trading");
    expect(html).toContain("Widget");
    expect(html).toContain("Gadget");
    expect(html).toContain("SAR");
    expect(html).toContain(t("purchaseOrders.print.signature"));
  });

  it("hides the sheet on screen and hides the rest of the interface when printing", () => {
    expect(purchaseOrderPrintCss).toContain(".purchase-order-print { display: none; }");
    expect(purchaseOrderPrintCss).toContain("@media print");
    expect(purchaseOrderPrintCss).toContain("body > *:not(.purchase-order-print) { display: none !important; }");
  });
});
