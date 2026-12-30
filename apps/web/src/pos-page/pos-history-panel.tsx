import type { Dispatch, SetStateAction } from "react";
import { activeIntlLocale, useI18n } from "../i18n";
import { statusLabel } from "../domain";
import type { PosSale } from "../types";
import { Button, Pagination, Spinner } from "../ui";
import { PosReturnPanel } from "../PosReturnPanel";
import { posMoneyText } from "../pos-experience-money";
import type { createCashierContextController } from "../cashier-context-controller";
import type { createPosScopeController } from "../pos-scope-controller";
import type { Notice } from "./pos-page-shared";

// Called during PosExperience render so the returned element tree is the same
// tree the inline panels produced; these are not mounted components.
export function posHistoryPanel({ t, historyError, historyLoading, sales, meta, page, setPage, canReturn, setReturnSaleId, setHistoryRevision }: {
  t: ReturnType<typeof useI18n>["t"]; historyError: boolean; historyLoading: boolean; sales: PosSale[];
  meta: { page: number; pageSize: number; total: number; totalPages: number }; page: number; setPage: Dispatch<SetStateAction<number>>;
  canReturn: boolean; setReturnSaleId: Dispatch<SetStateAction<string>>; setHistoryRevision: Dispatch<SetStateAction<number>>;
}) {
  return <details className="panel pos-experience-history"><summary>{t("pos.recentSales")}</summary><p>{t("pos.recentDescription")}</p>
    {historyError ? <div role="alert"><p>{t("pos.loadError")}</p><Button variant="secondary" onClick={() => setHistoryRevision((value) => value + 1)}>{t("common.retry")}</Button></div> : historyLoading ? <Spinner label={t("common.loading")} /> : sales.length === 0 ? <p>{t("pos.emptyDescription")}</p> : <><div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("pos.invoice")}</th><th>{t("pos.receipt")}</th><th>{t("pos.customer")}</th><th>{t("pos.total")}</th><th>{t("pos.completedAt")}</th><th>{t("pos.status")}</th>{canReturn && <th>{t("posReturn.action")}</th>}</tr></thead><tbody>{sales.map((sale) => <tr key={sale.id}><td><bdi>{sale.invoice.documentNumber}</bdi></td><td><bdi>{sale.receipt.documentNumber}</bdi></td><td>{sale.invoice.customerName}</td><td><bdi>{posMoneyText(sale.invoice.total)}</bdi></td><td>{new Date(sale.completedAt).toLocaleString(activeIntlLocale())}</td><td>{t("pos.invoice")}: {statusLabel(sale.invoice.status)} · {t("pos.receipt")}: {statusLabel(sale.receipt.status)}</td>{canReturn && <td><Button variant="secondary" onClick={() => setReturnSaleId(sale.id)}>{t("posReturn.action")}</Button></td>}</tr>)}</tbody></table></div><Pagination {...meta} page={page} onChange={setPage} /></>}
  </details>;
}

export function posReturnPanel({ returnSaleId, request, cashier, setReturnSaleId, notify, setHistoryRevision }: {
  returnSaleId: string; request: ReturnType<typeof createPosScopeController>["request"];
  cashier: ReturnType<typeof createCashierContextController>; setReturnSaleId: Dispatch<SetStateAction<string>>;
  notify: Notice; setHistoryRevision: Dispatch<SetStateAction<number>>;
}) {
  function returnContext() {
    const reviewed = cashier.getReviewed();
    return reviewed ? { fiscalPeriodId: reviewed.fiscalPeriodId, documentDate: reviewed.documentDate, cashBankAccountId: reviewed.cashBankAccountId,
      paymentMethodId: reviewed.paymentMethodId, referenceRequired: reviewed.paymentRequiresReference } : null;
  }
  return returnSaleId ? <PosReturnPanel saleId={returnSaleId} request={request} context={returnContext()} onClose={() => setReturnSaleId("")}
    onReturned={(message) => { setReturnSaleId(""); notify(message); setHistoryRevision((value) => value + 1); }} /> : null;
}
