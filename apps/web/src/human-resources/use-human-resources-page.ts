import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useActionDialog } from "../ActionDialog";
import { api, idempotencyKey } from "../api";
import { companyCalendarDate } from "../company-calendar-date";
import { allows } from "../authorization";
import { useAuthorization } from "../authorization-context";
import { localizedReferenceName, useI18n } from "../i18n";
import { arHumanResources } from "../i18n/locales/human-resources";
import { createLatestRequestLane } from "./latest-request";
import { useHrStructureActions } from "./use-hr-structure-actions";
import type {
  Employee,
  EmploymentContract,
  HrEmploymentStatus,
  HrStructureReference,
  ListResponse,
} from "../types";
import {
  employeeBranchBody,
  employeePath,
  employeePermissions,
  hrCopyByLocale,
  type Notice,
  type Tab,
} from "./human-resources-helpers";

export function useHumanResourcesPage(notify: Notice) {
  const { permissionSet, selectedCompany } = useAuthorization();
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const { dir, formatNumber, intlLocale, locale, t } = useI18n();
  const hrCopy = hrCopyByLocale[locale] ?? arHumanResources;
  const canViewEmployees = allows(permissionSet, employeePermissions.view);
  const canManageEmployees = allows(permissionSet, employeePermissions.manage);
  const canViewContracts = allows(permissionSet, employeePermissions.viewContracts);
  const canManageContracts = allows(permissionSet, employeePermissions.manageContracts);
  const canViewStructure = allows(permissionSet, employeePermissions.viewStructure);
  const canManageStructure = allows(permissionSet, employeePermissions.manageStructure);
  const canViewLeave = allows(permissionSet, employeePermissions.viewLeave);
  const canManageLeave = allows(permissionSet, employeePermissions.manageLeave);
  const [tab, setTab] = useState<Tab>(() => canViewEmployees ? "employees" : canViewStructure ? "structure" : "leave");
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [meta, setMeta] = useState({ page: 1, pageSize: 12, total: 0, totalPages: 0 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<HrEmploymentStatus | "">("");
  const [departmentId, setDepartmentId] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const selectedIdRef = useRef("");
  const [selected, setSelected] = useState<Employee | null>(null);
  const [contracts, setContracts] = useState<EmploymentContract[]>([]);
  const [departments, setDepartments] = useState<HrStructureReference[]>([]);
  const [positions, setPositions] = useState<HrStructureReference[]>([]);
  const [loading, setLoading] = useState(canViewEmployees);
  const [detailLoading, setDetailLoading] = useState(false);
  const [structureLoading, setStructureLoading] = useState(canViewStructure);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [structureError, setStructureError] = useState("");
  const [createEmployeeOpen, setCreateEmployeeOpen] = useState(false);
  const [editEmployeeOpen, setEditEmployeeOpen] = useState(false);
  const [contractOpen, setContractOpen] = useState(false);
  const requestLanes = useRef({
    employees: createLatestRequestLane(),
    detail: createLatestRequestLane(),
    structure: createLatestRequestLane(),
  }).current;
  const selectEmployeeId = useCallback((next: string) => {
    selectedIdRef.current = next;
    setSelectedId(next);
  }, []);

  useEffect(() => {
    if (tab === "employees" && !canViewEmployees) setTab(canViewStructure ? "structure" : "leave");
    if (tab === "structure" && !canViewStructure) setTab(canViewEmployees ? "employees" : "leave");
    if (tab === "leave" && !canViewLeave) setTab(canViewEmployees ? "employees" : "structure");
  }, [canViewEmployees, canViewLeave, canViewStructure, tab]);

  const loadEmployees = useCallback(async () => {
    const request = requestLanes.employees.begin();
    if (!canViewEmployees) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const result = await api<ListResponse<Employee>>(employeePath({
        page,
        pageSize: 12,
        search: search || undefined,
        status: status || undefined,
        departmentId: departmentId || undefined,
      }), { signal: request.signal });
      if (!request.isCurrent()) return;
      setEmployees(result.data);
      setMeta(result.meta);
      const current = selectedIdRef.current;
      selectEmployeeId(result.data.some((employee) => employee.id === current) ? current : result.data[0]?.id ?? "");
    } catch (cause) {
      if (!request.isCurrent()) return;
      setError(cause instanceof Error ? cause.message : t("hr.loadError"));
    } finally {
      if (request.isCurrent()) setLoading(false);
    }
  }, [canViewEmployees, departmentId, page, requestLanes.employees, search, selectEmployeeId, status, t]);

  const loadStructure = useCallback(async () => {
    const request = requestLanes.structure.begin();
    if (!canViewStructure) {
      setDepartments([]);
      setPositions([]);
      setStructureLoading(false);
      return;
    }
    setStructureLoading(true);
    setStructureError("");
    try {
      const [departmentResult, positionResult] = await Promise.all([
        api<{ data: HrStructureReference[] }>("/hr/departments", { signal: request.signal }),
        api<{ data: HrStructureReference[] }>("/hr/positions", { signal: request.signal }),
      ]);
      if (!request.isCurrent()) return;
      setDepartments(departmentResult.data);
      setPositions(positionResult.data);
    } catch (cause) {
      if (!request.isCurrent()) return;
      setStructureError(cause instanceof Error ? cause.message : t("hr.optionsError"));
    } finally {
      if (request.isCurrent()) setStructureLoading(false);
    }
  }, [canViewStructure, requestLanes.structure, t]);

  const loadSelected = useCallback(async (employeeId: string) => {
    if (employeeId !== selectedIdRef.current) return;
    const request = requestLanes.detail.begin();
    if (!employeeId || !canViewEmployees) {
      setSelected(null);
      setContracts([]);
      setDetailLoading(false);
      return;
    }
    setDetailLoading(true);
    setDetailError("");
    try {
      const [employeeResult, contractResult] = await Promise.all([
        api<{ employee: Employee }>(`/hr/employees/${employeeId}`, { signal: request.signal }),
        canViewContracts
          ? api<{ data: EmploymentContract[] }>(`/hr/employees/${employeeId}/contracts`, { signal: request.signal })
          : Promise.resolve({ data: [] }),
      ]);
      if (!request.isCurrent() || selectedIdRef.current !== employeeId) return;
      setSelected(employeeResult.employee);
      setContracts(contractResult.data);
    } catch (cause) {
      if (!request.isCurrent() || selectedIdRef.current !== employeeId) return;
      setDetailError(cause instanceof Error ? cause.message : t("hr.detailError"));
    } finally {
      if (request.isCurrent() && selectedIdRef.current === employeeId) setDetailLoading(false);
    }
  }, [canViewContracts, canViewEmployees, requestLanes.detail, t]);

  useEffect(() => {
    void loadEmployees();
    return requestLanes.employees.cancel;
  }, [loadEmployees, requestLanes.employees]);
  useEffect(() => {
    void loadStructure();
    return requestLanes.structure.cancel;
  }, [loadStructure, requestLanes.structure]);
  useEffect(() => {
    void loadSelected(selectedId);
    return requestLanes.detail.cancel;
  }, [loadSelected, requestLanes.detail, selectedId]);

  async function refresh() {
    await Promise.all([loadEmployees(), loadStructure()]);
    await loadSelected(selectedIdRef.current);
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    selectEmployeeId("");
    setSearch(searchInput.trim());
    setPage(1);
  }

  async function createEmployee(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManageEmployees) return;
    const data = new FormData(event.currentTarget);
    setWorking(true);
    try {
      const result = await api<{ employee: Employee }>("/hr/employees", {
        method: "POST",
        idempotencyKey: idempotencyKey("hr-employee", crypto.randomUUID()),
        body: JSON.stringify({
          nameAr: String(data.get("nameAr") ?? "").trim(),
          nameEn: String(data.get("nameEn") ?? "").trim() || null,
          departmentId: String(data.get("departmentId") ?? "") || null,
          positionId: String(data.get("positionId") ?? "") || null,
          managerEmployeeId: String(data.get("managerEmployeeId") ?? "") || null,
          employmentType: String(data.get("employmentType") ?? "FULL_TIME"),
          hireDate: String(data.get("hireDate") ?? ""),
          workLocation: String(data.get("workLocation") ?? "").trim() || null,
          ...employeeBranchBody(data),
        }),
      });
      setCreateEmployeeOpen(false);
      setSearchInput("");
      setSearch("");
      setStatus("");
      setDepartmentId("");
      setPage(1);
      selectEmployeeId(result.employee.id);
      notify(t("hr.employeeCreated"));
      await refresh();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("hr.employeeError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function editEmployee(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || selected.id !== selectedId || !canManageEmployees) return;
    const data = new FormData(event.currentTarget);
    setWorking(true);
    try {
      await api(`/hr/employees/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          version: selected.version,
          nameAr: String(data.get("nameAr") ?? "").trim(),
          nameEn: String(data.get("nameEn") ?? "").trim() || null,
          departmentId: String(data.get("departmentId") ?? "") || null,
          positionId: String(data.get("positionId") ?? "") || null,
          managerEmployeeId: String(data.get("managerEmployeeId") ?? "") || null,
          employmentType: String(data.get("employmentType") ?? "FULL_TIME"),
          hireDate: String(data.get("hireDate") ?? ""),
          workLocation: String(data.get("workLocation") ?? "").trim() || null,
          ...employeeBranchBody(data),
        }),
      });
      setEditEmployeeOpen(false);
      notify(t("hr.employeeUpdated"));
      await refresh();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("hr.employeeError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function transition(next: HrEmploymentStatus) {
    if (!selected || selected.id !== selectedId || !canManageEmployees) return;
    const answer = await askAction({
      title: t("peopleAdminAction.employeeStatus.title", { value1: localizedReferenceName(selected), value2: t(`hr.status.${next}`) }),
      message: t("peopleAdminAction.employeeStatus.message"),
      confirmLabel: t("peopleAdminAction.employeeStatus.confirm"),
      danger: next === "TERMINATED",
      reason: { label: t("actionDialog.reason") },
      ...(next === "TERMINATED" ? { date: { label: t("peopleAdminAction.terminationDate"), initial: companyCalendarDate(selectedCompany?.timezone) } } : {}),
    });
    if (!answer) return;
    const reason = answer.reason;
    const effectiveDate = next === "TERMINATED" ? answer.date : null;
    setWorking(true);
    try {
      await api(`/hr/employees/${selected.id}/transition`, {
        method: "POST",
        idempotencyKey: idempotencyKey("hr-transition", crypto.randomUUID()),
        body: JSON.stringify({ version: selected.version, status: next, effectiveDate, reason }),
      });
      notify(t("hr.transitionSuccess"));
      await refresh();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("hr.transitionError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function createContract(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || selected.id !== selectedId || !canManageContracts) return;
    const data = new FormData(event.currentTarget);
    setWorking(true);
    try {
      await api(`/hr/employees/${selected.id}/contracts`, {
        method: "POST",
        idempotencyKey: idempotencyKey("hr-contract", crypto.randomUUID()),
        body: JSON.stringify({
          contractType: String(data.get("contractType") ?? "PERMANENT"),
          titleAr: String(data.get("titleAr") ?? "").trim(),
          titleEn: String(data.get("titleEn") ?? "").trim() || null,
          startDate: String(data.get("startDate") ?? ""),
          endDate: String(data.get("endDate") ?? "") || null,
          notes: String(data.get("notes") ?? "").trim() || null,
        }),
      });
      setContractOpen(false);
      notify(t("hr.contractCreated"));
      await refresh();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("hr.contractError"), "error");
    } finally {
      setWorking(false);
    }
  }

  async function endContract(contract: EmploymentContract) {
    if (!selected || selected.id !== selectedId || !canManageContracts) return;
    const answer = await askAction({
      title: t("peopleAdminAction.endEmploymentContract.title", { value1: localizedReferenceName(selected) }),
      message: t("peopleAdminAction.endEmploymentContract.message"),
      confirmLabel: t("peopleAdminAction.endEmploymentContract.confirm"),
      danger: true,
      reason: { label: t("actionDialog.reason") },
      date: { label: t("peopleAdminAction.endDate"), initial: companyCalendarDate(selectedCompany?.timezone) },
    });
    if (!answer) return;
    const reason = answer.reason;
    const endDate = answer.date;
    setWorking(true);
    try {
      await api(`/hr/employees/${selected.id}/contracts/${contract.id}/end`, {
        method: "POST",
        idempotencyKey: idempotencyKey("hr-contract-end", crypto.randomUUID()),
        body: JSON.stringify({ version: contract.version, endDate, reason }),
      });
      notify(t("hr.contractEnded"));
      await refresh();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("hr.contractError"), "error");
    } finally {
      setWorking(false);
    }
  }

  const { createStructure, deactivateStructure } = useHrStructureActions({
    askAction, canManageStructure, loadStructure, notify, setWorking, t,
  });

  const activeDepartments = useMemo(() => departments.filter((item) => item.isActive), [departments]);
  const activePositions = useMemo(() => positions.filter((item) => item.isActive), [positions]);
  const availableManagers = employees.filter((item) => item.status !== "TERMINATED");
  const managerOptions = availableManagers.filter((item) => item.id !== selected?.id);
  const filtered = Boolean(search || status || departmentId);
  const selectedIsCurrent = selected?.id === selectedId;
  const visibleTabs = [
    ...(canViewEmployees ? [{ id: "employees" as const, label: t("hr.tab.employees") }] : []),
    ...(canViewStructure ? [{ id: "structure" as const, label: t("hr.tab.structure") }] : []),
    ...(canViewLeave ? [{ id: "leave" as const, label: hrCopy["hr.tab.leave"] }] : []),
  ];

  function focusTab(next: Tab) {
    setTab(next);
    queueMicrotask(() => document.getElementById(`hr-${next}-tab`)?.focus());
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, current: Tab) {
    if (!visibleTabs.length || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const currentIndex = Math.max(0, visibleTabs.findIndex((item) => item.id === current));
    let nextIndex: number;
    if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = visibleTabs.length - 1;
    else {
      const visualStep = event.key === "ArrowRight" ? 1 : -1;
      const step = dir === "rtl" ? -visualStep : visualStep;
      nextIndex = (currentIndex + step + visibleTabs.length) % visibleTabs.length;
    }
    focusTab(visibleTabs[nextIndex]!.id);
  }


  return {
    actionDialog, activeDepartments, activePositions, availableManagers, canManageContracts,
    canManageEmployees, canManageLeave, canManageStructure, canViewContracts, canViewEmployees,
    canViewLeave, canViewStructure, contractOpen, contracts, createContract, createEmployee,
    createEmployeeOpen, createStructure, deactivateStructure, departmentId, departments,
    detailError, detailLoading, dir, editEmployee, editEmployeeOpen, employees, endContract,
    error, filtered, formatNumber, handleTabKeyDown, hrCopy, intlLocale, loadEmployees,
    loadSelected, loadStructure, loading, managerOptions, meta, page, positions, searchInput,
    selectEmployeeId, selected, selectedId, selectedIdRef, selectedIsCurrent, setContractOpen,
    setCreateEmployeeOpen, setDepartmentId, setEditEmployeeOpen, setPage, setSearchInput,
    setStatus, setTab, status, structureError, structureLoading, submitSearch, t, tab,
    transition, visibleTabs, working,
  };
}
