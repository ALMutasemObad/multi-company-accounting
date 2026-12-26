import { arHumanResources, enHumanResources, hiHumanResources, urHumanResources } from "../i18n/locales/human-resources";
import type { HrEmploymentStatus } from "../types";

export type Notice = (message: string, tone?: "success" | "error") => void;
export type Tab = "employees" | "structure" | "leave";

export const today = () => new Date().toISOString().slice(0, 10);
export const employeePermissions = {
  view: { permission: "hr.employees.view" },
  manage: { permission: "hr.employees.manage" },
  viewContracts: { permission: "hr.contracts.view" },
  manageContracts: { permission: "hr.contracts.manage" },
  viewStructure: { permission: "hr.structure.view" },
  manageStructure: { permission: "hr.structure.manage" },
  viewLeave: { permission: "hr.leave.view" },
  manageLeave: { permission: "hr.leave.manage" },
} as const;
type HrCopyKey = keyof typeof arHumanResources;
export const hrCopyByLocale: Record<string, Record<HrCopyKey, string>> = {
  ar: arHumanResources,
  en: enHumanResources,
  hi: hiHumanResources,
  ur: urHumanResources,
};

export function employeePath(input: {
  page: number;
  pageSize: number;
  search?: string;
  status?: HrEmploymentStatus;
  departmentId?: string;
}) {
  const query = new URLSearchParams({ page: String(input.page), pageSize: String(input.pageSize) });
  if (input.search) query.set("search", input.search);
  if (input.status) query.set("status", input.status);
  if (input.departmentId) query.set("departmentId", input.departmentId);
  return `/hr/employees?${query}`;
}

/** ADR-035 phase 3b-3: the branch field is sent only when the form shows it; empty means the head office. */
export function employeeBranchBody(data: FormData) {
  return data.has("branchId") ? { branchId: String(data.get("branchId") ?? "") || null } : {};
}

export function dateLabel(value: string, locale: string) {
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return value;
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month - 1, day)));
}
