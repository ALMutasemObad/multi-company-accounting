import type { FormEvent } from "react";
import { api, idempotencyKey } from "../api";
import { companyCalendarDate } from "../company-calendar-date";
import { toMoney, toRate } from "../domain";
import type { ProfessionalServiceContract, ProfessionalServiceRate } from "../types";
import type { Notice } from "./professional-projects-shared";
import type { ProfessionalProjectsData } from "./use-professional-projects-data";

type ProfessionalCommercialActionDeps = Pick<ProfessionalProjectsData,
  "askAction" | "contracts" | "costCenterId" | "detail" | "loadCommercial" | "loadRates" | "loadTime" |
  "revenueAccountId" | "selectedCompany" | "selectedContractId" | "setSelectedContractId" | "setWorking"
  | "t" | "taxRateId">
  & { notify: Notice };

export function createProfessionalCommercialActions(deps: ProfessionalCommercialActionDeps) {
  const {
    askAction, contracts, costCenterId, detail, loadCommercial, loadRates, loadTime, notify,
    revenueAccountId, selectedCompany, selectedContractId, setSelectedContractId, setWorking, t, taxRateId,
  } = deps;

  async function createContract(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setWorking(true);
    try {
      const result = await api<{ contract: ProfessionalServiceContract }>("/professional-service-contracts", {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-contract", crypto.randomUUID()),
        body: JSON.stringify({
          projectId: detail.project.id,
          currencyId: String(data.get("currencyId") ?? ""),
          contractReference: String(data.get("contractReference") ?? "").trim() || null,
          effectiveFrom: String(data.get("effectiveFrom") ?? ""),
          effectiveTo: String(data.get("effectiveTo") ?? "") || null,
          paymentTermsDays: Number(data.get("paymentTermsDays")),
        }),
      });
      form.reset();
      setSelectedContractId(result.contract.id);
      notify(t("professional.contractCreated"));
      await loadCommercial();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.contractError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function endContract(contract: ProfessionalServiceContract) {
    const answer = await askAction({
      title: t("peopleAdminAction.endTerm.title"),
      message: t("peopleAdminAction.endTerm.message"),
      confirmLabel: t("peopleAdminAction.endTerm.confirm"),
      danger: true,
      reason: { label: t("actionDialog.reason") },
      date: { label: t("peopleAdminAction.endDate"), initial: companyCalendarDate(selectedCompany?.timezone) },
    });
    if (!answer) return;
    const effectiveTo = answer.date;
    const reason = answer.reason;
    setWorking(true);
    try {
      await api(`/professional-service-contracts/${contract.id}/end`, {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-contract-end", crypto.randomUUID()),
        body: JSON.stringify({ version: contract.version, effectiveTo, reason }),
      });
      notify(t("professional.contractEnded"));
      await loadCommercial();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.contractError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function createRate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedContractId) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setWorking(true);
    try {
      await api("/professional-service-rates", {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-rate", crypto.randomUUID()),
        body: JSON.stringify({
          contractId: selectedContractId,
          userId: String(data.get("userId") ?? ""),
          hourlyRate: toMoney(String(data.get("hourlyRate") ?? "")),
          effectiveFrom: String(data.get("effectiveFrom") ?? ""),
          effectiveTo: String(data.get("effectiveTo") ?? "") || null,
        }),
      });
      form.reset();
      notify(t("professional.rateCreated"));
      await loadRates();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.rateError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function endRate(rate: ProfessionalServiceRate) {
    const answer = await askAction({
      title: t("peopleAdminAction.endTerm.title"),
      message: t("peopleAdminAction.endTerm.message"),
      confirmLabel: t("peopleAdminAction.endTerm.confirm"),
      danger: true,
      reason: { label: t("actionDialog.reason") },
      date: { label: t("peopleAdminAction.endDate"), initial: companyCalendarDate(selectedCompany?.timezone) },
    });
    if (!answer) return;
    const effectiveTo = answer.date;
    const reason = answer.reason;
    setWorking(true);
    try {
      await api(`/professional-service-rates/${rate.id}/end`, {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-rate-end", crypto.randomUUID()),
        body: JSON.stringify({ version: rate.version, effectiveTo, reason }),
      });
      notify(t("professional.rateEnded"));
      await loadRates();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.rateError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function createBillingRun(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail) return;
    const contract = contracts.find((item) => item.id === selectedContractId);
    if (!contract) return;
    const data = new FormData(event.currentTarget);
    const answer = await askAction({
      title: t("peopleAdminAction.billing.title"),
      message: t("professional.billingConfirm"),
      confirmLabel: t("peopleAdminAction.billing.confirm"),
    });
    if (!answer) return;
    setWorking(true);
    try {
      await api("/professional-billing-runs", {
        method: "POST",
        idempotencyKey: idempotencyKey("professional-billing", crypto.randomUUID()),
        body: JSON.stringify({
          projectId: detail.project.id,
          contractId: contract.id,
          contractVersion: contract.version,
          sourceDateFrom: String(data.get("sourceDateFrom") ?? ""),
          sourceDateTo: String(data.get("sourceDateTo") ?? ""),
          fiscalPeriodId: String(data.get("fiscalPeriodId") ?? ""),
          documentDate: String(data.get("documentDate") ?? ""),
          exchangeRate: toRate(String(data.get("exchangeRate") ?? "")),
          revenueAccountId,
          costCenterId: costCenterId || null,
          taxRateId: taxRateId || null,
        }),
      });
      notify(t("professional.billingCreated"));
      await Promise.all([loadCommercial(), loadTime()]);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.billingError"), "error");
    } finally {
      setWorking(false);
    }
  }

  return { createContract, endContract, createRate, endRate, createBillingRun };
}

export type ProfessionalCommercialActions = ReturnType<typeof createProfessionalCommercialActions>;
