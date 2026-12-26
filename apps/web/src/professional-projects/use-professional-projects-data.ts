import { useCallback, useEffect, useState } from "react";
import { useActionDialog } from "../ActionDialog";
import { api, ApiError } from "../api";
import { localizedReferenceName, useI18n } from "../i18n";
import { useAuthorization } from "../authorization-context";
import type { ConflictCheck } from "../ConflictChecksPanel";
import type {
  FiscalPeriod,
  ListResponse,
  ProfessionalBillingCurrency,
  ProfessionalBillingRun,
  ProfessionalCustomerOption,
  ProfessionalPerson,
  ProfessionalProject,
  ProfessionalProjectAccess,
  ProfessionalProjectPlan,
  ProfessionalProjectStage,
  ProfessionalProjectStatus,
  ProfessionalProjectTask,
  ProfessionalServiceContract,
  ProfessionalServiceRate,
  ProfessionalTimeEntry,
  ProfessionalTimeEntryList,
  ProfessionalTimesheet,
} from "../types";
import type { Notice, ProjectDetail } from "./professional-projects-shared";

export function useProfessionalProjectsData(notify: Notice) {
  const { t } = useI18n();
  const { permissionSet, selectedCompany } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const canSeeConflictChecks = permissionSet.has("professional_conflict_checks.view");
  const canRestrictAtOpen = permissionSet.has("professional_access.manage");
  const [createKind, setCreateKind] = useState("LEGAL_MATTER");
  const [clearedChecks, setClearedChecks] = useState<ConflictCheck[]>([]);
  const [projects, setProjects] = useState<ProfessionalProject[]>([]);
  const [projectMeta, setProjectMeta] = useState({ page: 1, pageSize: 10, total: 0, totalPages: 0 });
  const [projectPage, setProjectPage] = useState(1);
  const [status, setStatus] = useState<ProfessionalProjectStatus | "">("");
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [timeEntries, setTimeEntries] = useState<ProfessionalTimeEntry[]>([]);
  const [timeMeta, setTimeMeta] = useState({ page: 1, pageSize: 10, total: 0, totalPages: 0 });
  const [timeSummary, setTimeSummary] = useState({ trackedMinutes: 0, billableMinutes: 0, nonBillableMinutes: 0 });
  const [timePage, setTimePage] = useState(1);
  const [timesheets, setTimesheets] = useState<ProfessionalTimesheet[]>([]);
  const [timesheetMeta, setTimesheetMeta] = useState({ page: 1, pageSize: 10, total: 0, totalPages: 0 });
  const [timesheetPage, setTimesheetPage] = useState(1);
  const [customers, setCustomers] = useState<ProfessionalCustomerOption[]>([]);
  const [people, setPeople] = useState<ProfessionalPerson[]>([]);
  const [plan, setPlan] = useState<ProfessionalProjectPlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planningUnavailable, setPlanningUnavailable] = useState(false);
  const [access, setAccess] = useState<ProfessionalProjectAccess | null>(null);
  const [accessUnavailable, setAccessUnavailable] = useState(false);
  const [selectedPlanStageId, setSelectedPlanStageId] = useState("");
  const [editingStage, setEditingStage] = useState<ProfessionalProjectStage | null>(null);
  const [editingTask, setEditingTask] = useState<ProfessionalProjectTask | null>(null);
  const [contracts, setContracts] = useState<ProfessionalServiceContract[]>([]);
  const [rates, setRates] = useState<ProfessionalServiceRate[]>([]);
  const [billingRuns, setBillingRuns] = useState<ProfessionalBillingRun[]>([]);
  const [billingCurrencies, setBillingCurrencies] = useState<ProfessionalBillingCurrency[]>([]);
  const [periods, setPeriods] = useState<FiscalPeriod[]>([]);
  const [selectedContractId, setSelectedContractId] = useState("");
  const [revenueAccountId, setRevenueAccountId] = useState("");
  const [revenueAccountLabel, setRevenueAccountLabel] = useState("");
  const [costCenterId, setCostCenterId] = useState("");
  const [costCenterLabel, setCostCenterLabel] = useState("");
  const [taxRateId, setTaxRateId] = useState("");
  const [taxRateLabel, setTaxRateLabel] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  const loadProjects = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ page: String(projectPage), pageSize: "10" });
      if (status) query.set("status", status);
      const result = await api<ListResponse<ProfessionalProject>>(`/professional-projects?${query}`);
      setProjects(result.data);
      setProjectMeta(result.meta);
      setSelectedId((current) => result.data.some((project) => project.id === current) ? current : result.data[0]?.id ?? "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("professional.loadError"));
    } finally {
      setLoading(false);
    }
  }, [projectPage, status, t]);

  const loadDetail = useCallback(async () => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    try {
      setDetail(await api<ProjectDetail>(`/professional-projects/${selectedId}`));
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.detailError"), "error");
    }
  }, [notify, selectedId, t]);

  const loadTime = useCallback(async () => {
    if (!selectedId) {
      setTimeEntries([]);
      setTimeSummary({ trackedMinutes: 0, billableMinutes: 0, nonBillableMinutes: 0 });
      return;
    }
    try {
      const result = await api<ProfessionalTimeEntryList>(`/professional-time-entries?projectId=${selectedId}&page=${timePage}&pageSize=10`);
      setTimeEntries(result.data);
      setTimeMeta(result.meta);
      setTimeSummary(result.summary);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.timeLoadError"), "error");
    }
  }, [notify, selectedId, t, timePage]);

  const loadPlan = useCallback(async () => {
    if (!selectedId) {
      setPlan(null);
      setPlanningUnavailable(false);
      setSelectedPlanStageId("");
      return;
    }
    setPlanLoading(true);
    try {
      const result = await api<ProfessionalProjectPlan>(`/professional-projects/${selectedId}/plan`);
      setPlan(result);
      setPlanningUnavailable(false);
      setSelectedPlanStageId((current) => result.stages.some((stage) => stage.id === current)
        ? current
        : result.stages[0]?.id ?? "");
    } catch (cause) {
      setPlan(null);
      setSelectedPlanStageId("");
      if (cause instanceof ApiError && cause.status === 403) {
        setPlanningUnavailable(true);
      } else {
        setPlanningUnavailable(false);
        notify(cause instanceof Error ? cause.message : t("professional.planLoadError"), "error");
      }
    } finally {
      setPlanLoading(false);
    }
  }, [notify, selectedId, t]);

  const loadAccess = useCallback(async () => {
    if (!selectedId) {
      setAccess(null);
      setAccessUnavailable(false);
      return;
    }
    try {
      setAccess(await api<ProfessionalProjectAccess>(`/professional-projects/${selectedId}/access`));
      setAccessUnavailable(false);
    } catch (cause) {
      setAccess(null);
      if (cause instanceof ApiError && cause.status === 403) {
        setAccessUnavailable(true);
      } else {
        setAccessUnavailable(false);
        notify(cause instanceof Error ? cause.message : t("professional.accessLoadError"), "error");
      }
    }
  }, [notify, selectedId, t]);

  const loadTimesheets = useCallback(async () => {
    try {
      const result = await api<ListResponse<ProfessionalTimesheet>>(`/professional-timesheets?scope=MY&page=${timesheetPage}&pageSize=10`);
      setTimesheets(result.data);
      setTimesheetMeta(result.meta);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.timesheetLoadError"), "error");
    }
  }, [notify, t, timesheetPage]);

  const loadCommercial = useCallback(async () => {
    if (!selectedId) {
      setContracts([]);
      setBillingRuns([]);
      setSelectedContractId("");
      return;
    }
    const [contractResult, runResult] = await Promise.allSettled([
      api<{ data: ProfessionalServiceContract[] }>(`/professional-service-contracts?projectId=${selectedId}`),
      api<{ data: ProfessionalBillingRun[] }>(`/professional-billing-runs?projectId=${selectedId}`),
    ]);
    if (contractResult.status === "fulfilled") {
      setContracts(contractResult.value.data);
      setSelectedContractId((current) => contractResult.value.data.some((contract) => contract.id === current)
        ? current
        : contractResult.value.data.find((contract) => contract.status === "ACTIVE")?.id
          ?? contractResult.value.data[0]?.id
          ?? "");
    } else {
      setContracts([]);
      setSelectedContractId("");
    }
    if (runResult.status === "fulfilled") {
      setBillingRuns(runResult.value.data);
    } else {
      setBillingRuns([]);
    }
    if (contractResult.status === "rejected" && runResult.status === "rejected") {
      notify(contractResult.reason instanceof Error ? contractResult.reason.message : t("professional.commercialLoadError"), "error");
    }
  }, [notify, selectedId, t]);

  const loadRates = useCallback(async () => {
    if (!selectedContractId) {
      setRates([]);
      return;
    }
    try {
      setRates((await api<{ data: ProfessionalServiceRate[] }>(`/professional-service-rates?contractId=${selectedContractId}`)).data);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("professional.commercialLoadError"), "error");
    }
  }, [notify, selectedContractId, t]);

  useEffect(() => { void loadProjects(); }, [loadProjects]);
  useEffect(() => {
    setEditingStage(null);
    setEditingTask(null);
  }, [selectedId]);
  useEffect(() => { void Promise.all([loadDetail(), loadTime(), loadCommercial()]); }, [loadCommercial, loadDetail, loadTime]);
  useEffect(() => { void loadPlan(); }, [loadPlan]);
  useEffect(() => { void loadAccess(); }, [loadAccess]);
  useEffect(() => { void loadRates(); }, [loadRates]);
  useEffect(() => { void loadTimesheets(); }, [loadTimesheets]);
  useEffect(() => {
    void Promise.all([
      api<{ data: ProfessionalCustomerOption[] }>("/professional-projects/customer-options"),
      api<{ data: ProfessionalPerson[] }>("/professional-projects/member-options"),
    ]).then(([customerResult, peopleResult]) => {
      setCustomers(customerResult.data);
      setPeople(peopleResult.data);
    }).catch((cause) => notify(cause instanceof Error ? cause.message : t("professional.optionsError"), "error"));

    void Promise.allSettled([
      api<{ data: ProfessionalBillingCurrency[] }>("/professional-billing/currency-options"),
      api<ListResponse<FiscalPeriod>>("/fiscal-periods?page=1&pageSize=100"),
    ]).then(([currencyResult, periodResult]) => {
      if (currencyResult.status === "fulfilled") {
        setBillingCurrencies(currencyResult.value.data);
      }
      if (periodResult.status === "fulfilled") {
        setPeriods(periodResult.value.data.filter((period) => period.status !== "CLOSED"));
      }
      if (currencyResult.status === "rejected" && periodResult.status === "rejected") {
        notify(currencyResult.reason instanceof Error ? currencyResult.reason.message : t("professional.optionsError"), "error");
      }
    });
  }, [notify, t]);

  const formatDuration = (minutes: number) => t("professional.duration", {
    hours: Math.floor(minutes / 60),
    minutes: minutes % 60,
  });
  const planningTasks = plan?.stages.flatMap((stage) => stage.tasks) ?? [];
  const taskName = (task: ProfessionalProjectTask) => localizedReferenceName({ nameAr: task.titleAr, nameEn: task.titleEn });
  const taskById = (taskId: string) => planningTasks.find((task) => task.id === taskId);

  async function refreshAll() {
    await loadProjects();
    await Promise.all([loadDetail(), loadTime(), loadTimesheets(), loadCommercial(), loadRates(), loadPlan(), loadAccess()]);
  }

  const selectedContract = contracts.find((contract) => contract.id === selectedContractId) ?? null;
  const personName = (userId: string) => people.find((person) => person.id === userId)?.displayName ?? userId;

  return {
    t, selectedCompany, actionDialog, askAction, canSeeConflictChecks, canRestrictAtOpen, createKind,
    setCreateKind, clearedChecks, setClearedChecks, projects, projectMeta, projectPage, setProjectPage,
    status, setStatus, selectedId, setSelectedId, detail, timeEntries, timeMeta, timeSummary, timePage,
    setTimePage, timesheets, timesheetMeta, timesheetPage, setTimesheetPage, customers, people, plan,
    planLoading, planningUnavailable, access, accessUnavailable, selectedPlanStageId,
    setSelectedPlanStageId, editingStage, setEditingStage, editingTask, setEditingTask, contracts, rates,
    billingRuns, billingCurrencies, periods, selectedContractId, setSelectedContractId, revenueAccountId,
    setRevenueAccountId, revenueAccountLabel, setRevenueAccountLabel, costCenterId, setCostCenterId,
    costCenterLabel, setCostCenterLabel, taxRateId, setTaxRateId, taxRateLabel, setTaxRateLabel, loading,
    error, working, setWorking, createOpen, setCreateOpen, loadProjects, loadDetail, loadTime, loadPlan,
    loadAccess, loadTimesheets, loadCommercial, loadRates, formatDuration, planningTasks, taskName,
    taskById, refreshAll, selectedContract, personName,
  };
}

export type ProfessionalProjectsData = ReturnType<typeof useProfessionalProjectsData>;
