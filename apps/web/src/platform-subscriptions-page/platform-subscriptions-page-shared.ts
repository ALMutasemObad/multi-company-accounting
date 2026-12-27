import type { PageMeta, SubscriptionPlanVersion } from "../types";

export type Notice = (message: string, tone?: "success" | "error") => void;
export type CatalogModule = { id: string; code: string; displayName: string; active: boolean; dependencies: Array<{ id: string; code: string; active: boolean }> };
export type PlanRow = { id: string; code: string; active: boolean; version: number; latestVersion: SubscriptionPlanVersion | null; updatedAt: string };
export type PlanDetail = { id: string; code: string; active: boolean; version: number; versions: SubscriptionPlanVersion[] };
export type SubscriptionRow = { company: { id: string; code: string; name: string; active: boolean }; status: string; version: number; recordedPlan: { displayName: string; code: string }; updatedAt: string };

export const emptyMeta: PageMeta = { page: 1, pageSize: 20, total: 0, totalPages: 0 };
export const localDateTime = () => {
  const date = new Date(Date.now() + 5 * 60_000);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
};
export const localDateTimeFrom = (value: string) => {
  const date = new Date(value);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
};
export const optionalMoney = (value: string) => value.trim() === "" ? null : value.trim();
export const optionalLimit = (value: string) => value.trim() === "" ? null : Number(value);

export function availableCatalogModuleIds(modules: CatalogModule[]) {
  const byId = new Map(modules.map((module) => [module.id, module]));
  const resolved = new Map<string, boolean>();
  const visiting = new Set<string>();
  const available = (id: string): boolean => {
    const cached = resolved.get(id);
    if (cached !== undefined) return cached;
    const module = byId.get(id);
    if (!module?.active || visiting.has(id)) return false;
    visiting.add(id);
    const valid = module.dependencies.every((dependency) => dependency.active && available(dependency.id));
    visiting.delete(id);
    resolved.set(id, valid);
    return valid;
  };
  return new Set(modules.filter((module) => available(module.id)).map((module) => module.id));
}

export function catalogClosure(modules: CatalogModule[], roots: string[]) {
  const byId = new Map(modules.map((module) => [module.id, module]));
  const available = availableCatalogModuleIds(modules);
  if (roots.some((id) => !available.has(id))) return new Set<string>();
  const result = new Set<string>();
  const visit = (id: string) => {
    if (result.has(id)) return;
    byId.get(id)?.dependencies.forEach((dependency) => visit(dependency.id));
    result.add(id);
  };
  roots.forEach(visit);
  return result;
}

export function removableCatalogModules(modules: CatalogModule[], selected: Set<string>, root: string) {
  const removed = new Set([root]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const module of modules) {
      if (selected.has(module.id) && !removed.has(module.id)
        && module.dependencies.some((dependency) => removed.has(dependency.id))) {
        removed.add(module.id); changed = true;
      }
    }
  }
  return removed;
}

export function toggleOptionalClosure(plan: SubscriptionPlanVersion, current: string[], id: string) {
  const selected = new Set(current);
  if (!selected.has(id)) {
    const byId = new Map(plan.modules.map((module) => [module.id, module]));
    const visit = (moduleId: string) => {
      const module = byId.get(moduleId);
      if (!module?.active || module.selectionMode !== "OPTIONAL" || selected.has(moduleId)) return;
      selected.add(moduleId);
      module.dependencyIds.forEach((dependencyId) => {
        if (byId.get(dependencyId)?.selectionMode === "OPTIONAL") visit(dependencyId);
      });
    };
    visit(id);
  } else {
    const removed = new Set([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const module of plan.modules) {
        if (module.selectionMode === "OPTIONAL" && selected.has(module.id) && !removed.has(module.id)
          && module.dependencyIds.some((dependencyId) => removed.has(dependencyId))) {
          removed.add(module.id); changed = true;
        }
      }
    }
    removed.forEach((moduleId) => selected.delete(moduleId));
  }
  return [...selected];
}
