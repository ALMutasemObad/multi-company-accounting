import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useI18n, type TranslationKey } from "./i18n";

export type PayslipRunStatus = "DRAFT" | "CALCULATED" | "AWAITING_APPROVAL" | "APPROVED" | "POSTED";
export type PayslipAdjustmentCategory = "BONUS" | "OVERTIME" | "OTHER_EARNING" | "ABSENCE" | "PENALTY" | "WITHHOLDING" | "ADVANCE_RECOVERY";

/** The slice of one employee in a sealed run snapshot the payslip reads (ADR-029, ADR-090). */
export type PayslipEmployee = {
  employeeId: string;
  employeeNumber: string;
  nameAr: string;
  basicSalary: string;
  fixedAllowance: string | null;
  fixedDeduction?: string | null;
  adjustments?: Array<{ category: PayslipAdjustmentCategory; kind: "EARNING" | "DEDUCTION"; amount: string; note: string | null }>;
  grossEarnings?: string;
  totalDeductions?: string;
  netPayable: string;
};

export type PayslipLine = { label: TranslationKey; amount: string };
export type PayslipModel = {
  employeeId: string;
  employeeNumber: string;
  employeeName: string;
  earnings: PayslipLine[];
  deductions: PayslipLine[];
  gross: string;
  totalDeductions: string;
  net: string;
};

/** Only an approved run has final amounts, so earlier states never produce a payslip. */
export const canPrintPayslips = (status: PayslipRunStatus) => status === "APPROVED" || status === "POSTED";

/**
 * What one employee's payslip shows, copied from the approved snapshot without
 * recalculation. Adjustment notes stay on screen: they are written for the
 * owner, not for the employee. Runs calculated before ADR-090 have no
 * deductions, so gross equals net there.
 */
export function payslipModel(employee: PayslipEmployee): PayslipModel {
  const adjustments = employee.adjustments ?? [];
  const lines = (kind: "EARNING" | "DEDUCTION") => adjustments.filter(row => row.kind === kind)
    .map((row): PayslipLine => ({ label: `payroll.category.${row.category}`, amount: row.amount }));
  return {
    employeeId: employee.employeeId,
    employeeNumber: employee.employeeNumber,
    employeeName: employee.nameAr,
    earnings: [
      { label: "payroll.basicSalary", amount: employee.basicSalary },
      ...(employee.fixedAllowance ? [{ label: "payroll.payslip.allowance" as const, amount: employee.fixedAllowance }] : []),
      ...lines("EARNING"),
    ],
    deductions: [
      ...(employee.fixedDeduction ? [{ label: "payroll.payslip.fixedDeduction" as const, amount: employee.fixedDeduction }] : []),
      ...lines("DEDUCTION"),
    ],
    gross: employee.grossEarnings ?? employee.netPayable,
    totalDeductions: employee.totalDeductions ?? "0",
    net: employee.netPayable,
  };
}

// Portalled to <body> like the other printed sheets, one employee per page so
// that no employee's page carries a colleague's salary.
export const payslipPrintCss = `
.payslip-print { display: none; }
@media print {
  @page { margin: 16mm; }
  body > *:not(.payslip-print) { display: none !important; }
  .payslip-print { display: block; color: #000; background: #fff; font-size: 12pt; line-height: 1.5; }
  .payslip-print article { break-inside: avoid; }
  .payslip-print article + article { break-before: page; }
  .payslip-print h1 { font-size: 18pt; margin: 0 0 4pt; text-align: center; }
  .payslip-print .payslip-print-company { margin: 0 0 12pt; text-align: center; }
  .payslip-print dl { display: grid; grid-template-columns: max-content 1fr max-content 1fr; gap: 4pt 12pt; margin: 0 0 14pt; }
  .payslip-print dt { font-weight: 700; }
  .payslip-print dd { margin: 0; }
  .payslip-print table { width: 100%; border-collapse: collapse; margin-bottom: 12pt; }
  .payslip-print th, .payslip-print td { border: 1px solid #000; padding: 5pt 8pt; text-align: start; }
  .payslip-print td { width: 35%; }
  .payslip-print .payslip-print-net { font-size: 14pt; font-weight: 700; }
  .payslip-print .payslip-print-signature { margin-top: 36pt; width: 50%; border-top: 1px solid #000; padding-top: 6pt; }
}
`;

type SheetProps = {
  companyName: string;
  periodStart: string;
  employees: PayslipEmployee[];
  money: (value: string) => string;
};

function LinesTable({ title, lines, totalLabel, total, money }: {
  title: string; lines: PayslipLine[]; totalLabel: string; total: string; money: SheetProps["money"];
}) {
  const { t } = useI18n();
  return <table>
    <thead><tr><th scope="col">{title}</th><th scope="col">{t("payroll.amount")}</th></tr></thead>
    <tbody>{lines.map((line, index) => <tr key={index}><th scope="row">{t(line.label)}</th><td><bdi>{money(line.amount)}</bdi></td></tr>)}</tbody>
    <tfoot><tr><th scope="row">{totalLabel}</th><td><bdi>{money(total)}</bdi></td></tr></tfoot>
  </table>;
}

/** The paper sheets themselves, hidden on screen and shown only when printing. */
export function PayslipPrintSheet({ companyName, periodStart, employees, money }: SheetProps) {
  const { dir, locale, t } = useI18n();
  return <section className="payslip-print" dir={dir} lang={locale} aria-hidden="true">
    <style>{payslipPrintCss}</style>
    {employees.map(payslipModel).map(slip => <article key={slip.employeeId}>
      <h1>{t("payroll.payslip.title")}</h1>
      <p className="payslip-print-company">{companyName}</p>
      <dl>
        <dt>{t("payroll.employee")}</dt><dd>{slip.employeeName}</dd>
        <dt>{t("payroll.payslip.employeeNumber")}</dt><dd><bdi>{slip.employeeNumber}</bdi></dd>
        <dt>{t("payroll.month")}</dt><dd><bdi>{periodStart.slice(0, 7)}</bdi></dd>
      </dl>
      <LinesTable title={t("payroll.payslip.earnings")} lines={slip.earnings} totalLabel={t("payroll.gross")} total={slip.gross} money={money} />
      {slip.deductions.length > 0 && <LinesTable title={t("payroll.payslip.deductions")} lines={slip.deductions}
        totalLabel={t("payroll.totalDeductions")} total={slip.totalDeductions} money={money} />}
      <p className="payslip-print-net">{t("payroll.net")}: <bdi>{money(slip.net)}</bdi></p>
      <p className="payslip-print-signature">{t("payroll.payslip.signature")}</p>
    </article>)}
  </section>;
}

/** Mounts the sheets at body level, opens the print dialog once, and reports back when it closes. */
export function PayslipPrint({ onDone, ...sheet }: SheetProps & { onDone: () => void }) {
  const printed = useRef(false);
  const done = useRef(onDone);
  useEffect(() => { done.current = onDone; }, [onDone]);

  useEffect(() => {
    const finish = () => done.current();
    window.addEventListener("afterprint", finish);
    const frame = window.requestAnimationFrame(() => {
      if (printed.current) return;
      printed.current = true;
      window.print();
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("afterprint", finish);
    };
  }, []);

  return createPortal(<PayslipPrintSheet {...sheet} />, document.body);
}
