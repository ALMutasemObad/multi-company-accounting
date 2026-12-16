import { useEffect, useState } from "react";
import { api } from "./api";
import { localizedReferenceName, translate as t } from "./i18n";
import type { BranchContext } from "./types";

/**
 * ADR-035 phase 1b: the session's working branch. Shown only when the user
 * may work in more than one branch; "all my branches" clears the choice.
 * The shell mounts it only for users who can see branches (branches.view).
 */
export function BranchSwitcher() {
  const [context, setContext] = useState<BranchContext | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    api<BranchContext>("/branch-context")
      .then((result) => { if (active && Array.isArray(result?.branches)) setContext(result); })
      .catch(() => { if (active) setContext(null); });
    return () => { active = false; };
  }, []);

  if (!context || context.branches.length < 2) return null;

  async function choose(value: string) {
    setSaving(true);
    setError("");
    try {
      setContext(await api<BranchContext>("/branch-context", {
        method: "POST",
        body: JSON.stringify({ branchId: value || null }),
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("branches.contextError"));
    } finally {
      setSaving(false);
    }
  }

  return <label className="branch-switcher" title={error || t("branches.context")}>
    <span className="sr-only">{t("branches.context")}</span>
    <select value={context.selectedBranchId ?? ""} disabled={saving} aria-invalid={error ? true : undefined}
      onChange={(event) => void choose(event.target.value)}>
      <option value="">{t("branches.allMyBranches")}</option>
      {context.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.code} — {localizedReferenceName(branch)}</option>)}
    </select>
  </label>;
}
