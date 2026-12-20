import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createTranslator, loadLocale, localeDetails, type Locale } from "./i18n/core";
import {
  deliveryNotePrintModel,
  printQuantity,
  salesDeliveryPrintCss,
  SalesDeliveryNotePrintSheet,
  type DeliveryNotePrintDelivery,
  type DeliveryNotePrintOrder,
} from "./SalesDeliveryNotePrint";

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

const order: DeliveryNotePrintOrder = {
  orderCode: "SO-000007",
  quotationCode: "QT-000009",
  customerName: "Acme Trading",
  lines: [
    { lineNumber: 1, description: "Widget" },
    { lineNumber: 2, description: "Gadget" },
    { lineNumber: 3, description: "Sprocket" },
  ],
};

const delivery: DeliveryNotePrintDelivery = {
  code: "DN-000003",
  status: "DELIVERED",
  deliveryDate: "2026-12-20",
  receivedBy: "Sara",
  lines: [
    { lineNumber: 1, quantity: "2.000000" },
    { lineNumber: 3, quantity: "0.500000" },
  ],
};

describe("delivery note print model (ADR-080)", () => {
  it("prints only the lines handed over on this note, described from the order", () => {
    expect(deliveryNotePrintModel(order, delivery)).toEqual({
      code: "DN-000003",
      deliveryDate: "2026-12-20",
      orderCode: "SO-000007",
      customerName: "Acme Trading",
      receivedBy: "Sara",
      lines: [
        { lineNumber: 1, description: "Widget", quantity: "2" },
        { lineNumber: 3, description: "Sprocket", quantity: "0.5" },
      ],
    });
  });

  it("falls back to the quotation code before an order code exists", () => {
    const model = deliveryNotePrintModel({ ...order, orderCode: null }, delivery);
    expect(model?.orderCode).toBe("QT-000009");
  });

  it("gives a cancelled note no sheet", () => {
    expect(deliveryNotePrintModel(order, { ...delivery, status: "CANCELLED" })).toBeNull();
    state.locale = "en";
    const html = renderToStaticMarkup(
      <SalesDeliveryNotePrintSheet order={order} delivery={{ ...delivery, status: "CANCELLED" }} />,
    );
    expect(html).toBe("");
  });

  it("trims contract quantity padding without touching the value", () => {
    expect(printQuantity("10.000000")).toBe("10");
    expect(printQuantity("10.250000")).toBe("10.25");
    expect(printQuantity("0.000001")).toBe("0.000001");
    expect(printQuantity("3")).toBe("3");
  });
});

describe("delivery note print sheet", () => {
  it.each(["ar", "en", "hi", "ur"] as const)("renders the %s sheet in its own direction", (locale) => {
    state.locale = locale;
    const t = createTranslator(locale);
    const html = renderToStaticMarkup(<SalesDeliveryNotePrintSheet order={order} delivery={delivery} />);
    expect(html).toContain(`dir="${localeDetails[locale].dir}"`);
    expect(html).toContain(`lang="${locale}"`);
    expect(html).toContain(t("salesDeliveries.print.title"));
    expect(html).toContain(t("salesDeliveries.print.code"));
    expect(html).toContain("DN-000003");
    expect(html).toContain("2026-12-20");
    expect(html).toContain(t("salesDeliveries.print.orderCode"));
    expect(html).toContain("SO-000007");
    expect(html).toContain("Acme Trading");
    expect(html).toContain("Sara");
    expect(html).toContain("Widget");
    expect(html).toContain("Sprocket");
    expect(html).not.toContain("Gadget");
    expect(html).toContain(t("salesDeliveries.print.deliveredBy"));
    expect(html).toContain(t("salesDeliveries.receivedBy"));
    expect(html.split(t("salesDeliveries.print.signature")).length - 1).toBe(2);
  });

  it("hides the sheet on screen and hides the rest of the interface when printing", () => {
    expect(salesDeliveryPrintCss).toContain(".sales-delivery-print { display: none; }");
    expect(salesDeliveryPrintCss).toContain("@media print");
    expect(salesDeliveryPrintCss).toContain("body > *:not(.sales-delivery-print) { display: none !important; }");
  });
});
