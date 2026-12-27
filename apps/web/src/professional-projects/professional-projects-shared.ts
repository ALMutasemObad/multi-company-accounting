import { useEffect } from "react";
import { api } from "../api";
import type { ConflictCheck } from "../ConflictChecksPanel";
import type { ListResponse, ProfessionalProject, ProfessionalProjectMember } from "../types";

export type Notice = (message: string, tone?: "success" | "error") => void;
export type ProjectDetail = { project: ProfessionalProject; members: ProfessionalProjectMember[] };
export const today = () => new Date().toISOString().slice(0, 10);
export const currentWeekStart = () => {
  const value = new Date();
  value.setHours(12, 0, 0, 0);
  value.setDate(value.getDate() - value.getDay());
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};
export const noop = () => undefined;

/** ADR-081: loads the cleared, fresh and unused conflict checks when the new-matter form opens. */
export function ClearedChecksLoader({ onLoaded }: { onLoaded: (checks: ConflictCheck[]) => void }) {
  useEffect(() => {
    let active = true;
    api<ListResponse<ConflictCheck>>("/professional-conflict-checks?page=1&pageSize=100&available=true")
      .then((page) => { if (active) onLoaded(page.data); })
      .catch(() => { if (active) onLoaded([]); });
    return () => { active = false; };
  }, [onLoaded]);
  return null;
}
