import { formatMoney } from "../domain";
import { localizedReferenceName } from "../i18n";
import { ReferenceCombobox } from "../ReferenceCombobox";
import type { Account, CostCenter, TaxRate } from "../types";
import { Button } from "../ui";
import { today } from "./professional-projects-shared";
import type { ProfessionalCommercialActions } from "./professional-commercial-actions";
import type { ProfessionalProjectsData } from "./use-professional-projects-data";

type ProfessionalCommercialSectionProps = Pick<ProfessionalProjectsData,
  "billingCurrencies" | "billingRuns" | "contracts" | "costCenterId" | "costCenterLabel" | "detail" |
  "formatDuration" | "periods" | "personName" | "rates" | "revenueAccountId" | "revenueAccountLabel" |
  "selectedContract" | "selectedContractId" | "setCostCenterId" | "setCostCenterLabel" |
  "setRevenueAccountId" | "setRevenueAccountLabel" | "setSelectedContractId" | "setTaxRateId" |
  "setTaxRateLabel" | "t" | "taxRateId" | "taxRateLabel" | "working">
  & Pick<ProfessionalCommercialActions, "createBillingRun" | "createContract" | "createRate" | "endContract" | "endRate">;

export function ProfessionalCommercialSection(props: ProfessionalCommercialSectionProps) {
  const {
    billingCurrencies, billingRuns, contracts, costCenterId, costCenterLabel, detail, formatDuration,
    periods, personName, rates, revenueAccountId, revenueAccountLabel, selectedContract, selectedContractId,
    setCostCenterId, setCostCenterLabel, setRevenueAccountId, setRevenueAccountLabel, setSelectedContractId,
    setTaxRateId, setTaxRateLabel, t, taxRateId, taxRateLabel, working, createBillingRun, createContract,
    createRate, endContract, endRate,
  } = props;
  return <>
    {detail?.project.billingModel === "TIME_AND_MATERIALS" && <article className="panel professional-commercial-panel">
      <header><div><h2>{t("professional.commercialTitle")}</h2><p>{t("professional.commercialDescription")}</p></div></header>
      <div className="professional-commercial-grid">
        <section className="professional-commercial-section">
          <h3>{t("professional.contracts")}</h3>
          <form className="professional-commercial-form" onSubmit={createContract}>
            <label><span>{t("professional.currency")}</span><select name="currencyId" required defaultValue=""><option value="" />{billingCurrencies.map((currency) => <option key={currency.id} value={currency.id}>{currency.code} — {currency.nameAr}</option>)}</select></label>
            <label><span>{t("professional.contractReference")}</span><input name="contractReference" maxLength={120} /></label>
            <label><span>{t("professional.effectiveFrom")}</span><input name="effectiveFrom" type="date" defaultValue={detail.project.startDate} required /></label>
            <label><span>{t("professional.effectiveTo")}</span><input name="effectiveTo" type="date" /></label>
            <label><span>{t("professional.paymentTerms")}</span><input name="paymentTermsDays" type="number" min={0} max={365} defaultValue={30} required /></label>
            <Button type="submit" icon="plus" disabled={working}>{t("professional.createContract")}</Button>
          </form>
          {contracts.length === 0 ? <p className="muted professional-commercial-empty">{t("professional.noContracts")}</p> : <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("professional.contractReference")}</th><th>{t("professional.currency")}</th><th>{t("professional.effectivePeriod")}</th><th>{t("professional.statusLabel")}</th><th>{t("professional.actions")}</th></tr></thead><tbody>{contracts.map((contract) => <tr key={contract.id} className={contract.id === selectedContractId ? "selected-row" : ""}><td><button type="button" className="text-link strong" onClick={() => setSelectedContractId(contract.id)}>{contract.contractReference || t("professional.unreferencedContract")}</button></td><td>{contract.currency.code}</td><td>{contract.effectiveFrom}<small>{contract.effectiveTo ? t("professional.toDate", { date: contract.effectiveTo }) : t("professional.openEnded")}</small></td><td><span className={`status-chip ${contract.status.toLowerCase()}`}>{t(`professional.termStatus.${contract.status}`)}</span></td><td>{contract.status === "ACTIVE" ? <Button variant="ghost" disabled={working} onClick={() => void endContract(contract)}>{t("professional.end")}</Button> : <span className="muted">{contract.endReason}</span>}</td></tr>)}</tbody></table></div>}
        </section>

        <section className="professional-commercial-section">
          <h3>{t("professional.rates")}</h3>
          {selectedContract ? <>
            <form className="professional-commercial-form" onSubmit={createRate}>
              <label><span>{t("professional.person")}</span><select name="userId" required defaultValue=""><option value="" />{detail.members.filter((member) => member.isActive).map((member) => <option key={member.user.id} value={member.user.id}>{member.user.displayName}</option>)}</select></label>
              <label><span>{t("professional.hourlyRate")}</span><input name="hourlyRate" dir="ltr" inputMode="decimal" placeholder="0.0000" required /></label>
              <label><span>{t("professional.effectiveFrom")}</span><input name="effectiveFrom" type="date" defaultValue={selectedContract.effectiveFrom} required /></label>
              <label><span>{t("professional.effectiveTo")}</span><input name="effectiveTo" type="date" /></label>
              <Button type="submit" icon="plus" disabled={working || selectedContract.status !== "ACTIVE"}>{t("professional.createRate")}</Button>
            </form>
            {rates.length === 0 ? <p className="muted professional-commercial-empty">{t("professional.noRates")}</p> : <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("professional.person")}</th><th>{t("professional.hourlyRate")}</th><th>{t("professional.effectivePeriod")}</th><th>{t("professional.statusLabel")}</th><th>{t("professional.actions")}</th></tr></thead><tbody>{rates.map((rate) => <tr key={rate.id}><td>{personName(rate.userId)}</td><td className="money-cell">{formatMoney(rate.hourlyRate)} {selectedContract.currency.code}</td><td>{rate.effectiveFrom}<small>{rate.effectiveTo ? t("professional.toDate", { date: rate.effectiveTo }) : t("professional.openEnded")}</small></td><td><span className={`status-chip ${rate.status.toLowerCase()}`}>{t(`professional.termStatus.${rate.status}`)}</span></td><td>{rate.status === "ACTIVE" ? <Button variant="ghost" disabled={working} onClick={() => void endRate(rate)}>{t("professional.end")}</Button> : <span className="muted">{rate.endReason}</span>}</td></tr>)}</tbody></table></div>}
          </> : <p className="muted professional-commercial-empty">{t("professional.selectContract")}</p>}
        </section>
      </div>

      <section className="professional-billing-section">
        <header><div><h3>{t("professional.billingRuns")}</h3><p>{t("professional.billingDescription")}</p></div></header>
        {selectedContract && <form className="professional-billing-form" onSubmit={createBillingRun}>
          <label><span>{t("professional.contractReference")}</span><select value={selectedContractId} onChange={(event) => setSelectedContractId(event.target.value)} required>{contracts.map((contract) => <option key={contract.id} value={contract.id}>{contract.contractReference || contract.id} — {contract.currency.code}</option>)}</select></label>
          <label><span>{t("professional.sourceFrom")}</span><input name="sourceDateFrom" type="date" defaultValue={selectedContract.effectiveFrom} required /></label>
          <label><span>{t("professional.sourceTo")}</span><input name="sourceDateTo" type="date" defaultValue={today()} required /></label>
          <label><span>{t("professional.fiscalPeriod")}</span><select name="fiscalPeriodId" required defaultValue=""><option value="" />{periods.map((period) => <option key={period.id} value={period.id}>{period.name} — {period.startDate} / {period.endDate}</option>)}</select></label>
          <label><span>{t("professional.documentDate")}</span><input name="documentDate" type="date" defaultValue={today()} required /></label>
          <label><span>{t("professional.exchangeRate")}</span><input name="exchangeRate" dir="ltr" inputMode="decimal" defaultValue="1.00000000" required /></label>
          <label><span>{t("professional.revenueAccount")}</span><ReferenceCombobox<Account> endpoint="/accounts?active=true&allowsPosting=true&accountClasses=REVENUE" value={revenueAccountId} selectedLabel={revenueAccountLabel} onChange={(account) => { setRevenueAccountId(account?.id ?? ""); setRevenueAccountLabel(account ? `${account.code} — ${localizedReferenceName(account)}` : ""); }} optionLabel={(account) => `${account.code} — ${localizedReferenceName(account)}`} placeholder={t("professional.revenueAccount")} searchLabel={t("professional.revenueAccount")} required /></label>
          <label><span>{t("professional.costCenter")}</span><ReferenceCombobox<CostCenter> endpoint="/cost-centers?active=true" value={costCenterId} selectedLabel={costCenterLabel} onChange={(center) => { setCostCenterId(center?.id ?? ""); setCostCenterLabel(center ? `${center.code} — ${localizedReferenceName(center)}` : ""); }} optionLabel={(center) => `${center.code} — ${localizedReferenceName(center)}`} placeholder={t("professional.optional")} searchLabel={t("professional.costCenter")} optionalLabel={t("professional.optional")} /></label>
          <label><span>{t("professional.taxRate")}</span><ReferenceCombobox<TaxRate> endpoint="/tax-rates?activeOnly=true" value={taxRateId} selectedLabel={taxRateLabel} onChange={(tax) => { setTaxRateId(tax?.id ?? ""); setTaxRateLabel(tax ? `${localizedReferenceName(tax)} (${Number(tax.rate)}%)` : ""); }} optionLabel={(tax) => `${localizedReferenceName(tax)} (${Number(tax.rate)}%)`} optionDisabled={(tax) => !tax.isReady} placeholder={t("professional.optional")} searchLabel={t("professional.taxRate")} optionalLabel={t("professional.optional")} /></label>
          <Button type="submit" icon="check" disabled={working || !revenueAccountId}>{working ? t("common.saving") : t("professional.createBillingRun")}</Button>
        </form>}
        {billingRuns.length === 0 ? <p className="muted professional-commercial-empty">{t("professional.noBillingRuns")}</p> : <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("professional.invoice")}</th><th>{t("professional.sourcePeriod")}</th><th>{t("professional.entries")}</th><th>{t("professional.time")}</th><th>{t("professional.total")}</th><th>{t("professional.statusLabel")}</th></tr></thead><tbody>{billingRuns.map((run) => <tr key={run.id}><td dir="ltr"><strong>{run.invoice.documentNumber}</strong></td><td>{run.sourceDateFrom}<small>{t("professional.toDate", { date: run.sourceDateTo })}</small></td><td>{run.sourceEntryCount}</td><td>{formatDuration(run.sourceMinutes)}</td><td className="money-cell">{formatMoney(run.invoice.total)} {run.invoice.currency.code}</td><td><span className={`status-chip ${run.invoice.status.toLowerCase()}`}>{run.invoice.status}</span></td></tr>)}</tbody></table></div>}
      </section>
    </article>}
  </>;
}
