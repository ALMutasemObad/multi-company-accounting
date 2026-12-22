import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createTranslator, loadLocale, localeDetails, type Locale } from "./i18n/core";
import { canPrintPayslips, payslipModel, payslipPrintCss, PayslipPrintSheet, type PayslipEmployee } from "./PayslipPrint";

const state = vi.hoisted(() => ({ locale: "ar" as Locale }));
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

const sara: PayslipEmployee = {
  employeeId: "e1", employeeNumber: "EMP-1", nameAr: "سارة", basicSalary: "5000.00", fixedAllowance: "500.00", fixedDeduction: "400.00",
  adjustments: [
    { category: "BONUS", kind: "EARNING", amount: "250.00", note: "private owner note" },
    { category: "ABSENCE", kind: "DEDUCTION", amount: "100.00", note: null },
  ],
  grossEarnings: "5750.00", totalDeductions: "500.00", netPayable: "5250.00",
};
const legacy: PayslipEmployee = { employeeId: "e2", employeeNumber: "EMP-2", nameAr: "خالد", basicSalary: "4000.00", fixedAllowance: null, netPayable: "4000.00" };

describe("payslip model", () => {
  it("copies the approved amounts and splits earnings from deductions", () => {
    expect(payslipModel(sara)).toEqual({
      employeeId: "e1", employeeNumber: "EMP-1", employeeName: "سارة",
      earnings: [
        { label: "payroll.basicSalary", amount: "5000.00" },
        { label: "payroll.payslip.allowance", amount: "500.00" },
        { label: "payroll.category.BONUS", amount: "250.00" },
      ],
      deductions: [
        { label: "payroll.payslip.fixedDeduction", amount: "400.00" },
        { label: "payroll.category.ABSENCE", amount: "100.00" },
      ],
      gross: "5750.00", totalDeductions: "500.00", net: "5250.00",
    });
  });

  it("reads a run calculated before deductions existed", () => {
    expect(payslipModel(legacy)).toMatchObject({ deductions: [], gross: "4000.00", totalDeductions: "0", net: "4000.00" });
  });

  it("allows payslips only once the run is approved", () => {
    expect((["DRAFT", "CALCULATED", "AWAITING_APPROVAL", "APPROVED", "POSTED"] as const).filter(canPrintPayslips)).toEqual(["APPROVED", "POSTED"]);
  });
});

describe("payslip sheet", () => {
  const render = (employees: PayslipEmployee[]) => renderToStaticMarkup(
    <PayslipPrintSheet companyName="Acme" periodStart="2026-11-01" employees={employees} money={value => `SAR ${value}`} />);

  it.each(["ar", "en", "hi", "ur"] as const)("renders the %s sheet in its own direction", (locale) => {
    state.locale = locale;
    const t = createTranslator(locale);
    const html = render([sara]);
    expect(html).toContain(`dir="${localeDetails[locale].dir}"`);
    for (const text of [t("payroll.payslip.title"), t("payroll.category.BONUS"), "Acme", "2026-11", "EMP-1", "SAR 5250.00"]) expect(html).toContain(text);
  });

  it("keeps adjustment notes off the paper", () => {
    expect(render([sara])).not.toContain("private owner note");
  });

  it("gives each employee a separate page", () => {
    expect(render([sara, legacy]).match(/<article>/g)).toHaveLength(2);
    expect(render([sara])).not.toContain("EMP-2");
    expect(payslipPrintCss).toContain(".payslip-print article + article { break-before: page; }");
    expect(payslipPrintCss).toContain("body > *:not(.payslip-print) { display: none !important; }");
  });
});
