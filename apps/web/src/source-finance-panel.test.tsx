import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { I18nProvider } from "./i18n";
import { loadLocale } from "./i18n/core";
import { SourceFinancePanel, sourceFinanceErrorKey } from "./SourceFinancePanel";

const render = (node: ReactNode) => renderToStaticMarkup(<I18nProvider initialLocale="ar">{node}</I18nProvider>);

const base = { id: "x", askPostDate: true, canViewTreasury: true, locked: false, postHint: "hint", onPost: vi.fn(), onReverse: vi.fn(), onPreparePayment: vi.fn() };

beforeAll(async () => { await loadLocale("ar"); });

describe("source finance panel (ADR-030)", () => {
  it("offers only posting before an accrual exists", () => {
    const html = render(<SourceFinancePanel {...base} financial={{ accrual: null, payment: null }} canPost canFulfill={false} />);
    expect(html).toContain("hint");
    expect(html).toContain('type="date"');
    expect(html).not.toContain("<select");
  });
  it("blocks reversal and new vouchers while a payment voucher is live", () => {
    const html = render(<SourceFinancePanel {...base} canPost={false} canFulfill
      financial={{ accrual: { documentNumber: "PRA-1", status: "POSTED", documentDate: "2063-09-30" }, payment: { id: "4", documentNumber: "PAY-9", status: "DRAFT" } }} />);
    expect(html).toContain("PRA-1"); expect(html).toContain("PAY-9");
    expect(html).not.toContain("<select");
    expect(html).toMatch(/<fieldset disabled="" class="form-grid">/);
  });
  it("offers a new voucher once the previous one was cancelled", () => {
    const html = render(<SourceFinancePanel {...base} canPost={false} canFulfill
      financial={{ accrual: { documentNumber: "PRA-1", status: "POSTED", documentDate: "2063-09-30" }, payment: { id: "4", documentNumber: "PAY-9", status: "CANCELLED" } }} />);
    expect(html).toContain("<select");
  });
  it("maps fulfilment failures to dedicated messages", () => {
    expect(sourceFinanceErrorKey("ACCOUNTING_DEFAULT_MAPPING_REQUIRED")).toBe("sourceFinance.error.mapping");
    expect(sourceFinanceErrorKey("ACCRUAL_ACCOUNTING_DEFAULT_MAPPING_INVALID")).toBe("sourceFinance.error.mapping");
    expect(sourceFinanceErrorKey("PAYMENT_EXISTS")).toBe("sourceFinance.error.paymentExists");
    expect(sourceFinanceErrorKey("SOMETHING_ELSE")).toBeNull();
    expect(sourceFinanceErrorKey(undefined)).toBeNull();
  });
});
