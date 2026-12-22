import { useEffect, useRef, useState, type FormEvent } from "react";
import { idempotencyKey } from "./api";
import { localizedReferenceName, useI18n } from "./i18n";
import { posContextOptionsPath, type PosContextOption } from "./pos-context-reader";
import type { PosRequest } from "./pos-scope-transport";
import { posTerminalLabel, type PosTerminal } from "./PosTerminalPicker";
import { ReferenceCombobox } from "./ReferenceCombobox";
import { Button, Spinner } from "./ui";

type Draft = { terminal: PosTerminal | null; nameAr: string; nameEn: string; warehouseId: string; cashBankAccountId: string; isActive: boolean };
const draftOf = (terminal: PosTerminal | null): Draft => ({ terminal, nameAr: terminal?.nameAr ?? "", nameEn: terminal?.nameEn ?? "",
  warehouseId: terminal?.warehouse.id ?? "", cashBankAccountId: terminal?.cashBankAccount.id ?? "", isActive: terminal?.isActive ?? true });

// ADR-107: the company's tills. The branch always follows the warehouse, so it is shown and never typed.
export function PosTerminalAdmin({ request, notify }: { request: PosRequest; notify: (message: string) => void }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [terminals, setTerminals] = useState<PosTerminal[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [reload, setReload] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const attempt = useRef<{ body: string; key: string } | null>(null);

  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    request<{ data: PosTerminal[] }>("/pos/terminals", { signal: controller.signal, timeoutMs: 10_000 })
      .then((page) => { if (!controller.signal.aborted) { setTerminals(page.data); setLoadError(false); } })
      .catch(() => { if (!controller.signal.aborted) setLoadError(true); });
    return () => controller.abort();
  }, [request, expanded, reload]);

  const edit = (terminal: PosTerminal | null) => { setError(""); setDraft(draftOf(terminal)); };
  const patch = (value: Partial<Draft>) => setDraft((current) => current && { ...current, ...value });

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    if (!draft.warehouseId || !draft.cashBankAccountId) { setError(t("posTerminal.incomplete")); return; }
    const { terminal } = draft;
    const path = terminal ? `/pos/terminals/${encodeURIComponent(terminal.id)}` : "/pos/terminals";
    const body = JSON.stringify({ nameAr: draft.nameAr.trim(), nameEn: draft.nameEn.trim() || null, warehouseId: draft.warehouseId,
      cashBankAccountId: draft.cashBankAccountId, ...(terminal ? { isActive: draft.isActive, version: terminal.version } : {}) });
    // A retry of the same change keeps its key.
    if (attempt.current?.body !== path + body) attempt.current = { body: path + body, key: idempotencyKey("pos-terminal", crypto.randomUUID()) };
    setBusy(true); setError("");
    try {
      await request<PosTerminal>(path, { method: terminal ? "PUT" : "POST", body, idempotencyKey: attempt.current.key, timeoutMs: 20_000 });
      attempt.current = null;
      setDraft(null);
      notify(t("posTerminal.saved"));
      setReload((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("posTerminal.error"));
    } finally {
      setBusy(false);
    }
  }

  const picker = (field: "warehouseId" | "cashBankAccountId", label: string, selected: PosTerminal["warehouse"] | undefined) =>
    <label><span>{label}</span><ReferenceCombobox<PosContextOption> endpoint={posContextOptionsPath(field)} reader={request} value={draft?.[field] ?? ""}
      selectedLabel={selected ? posTerminalLabel(selected) : ""} optionLabel={(row) => row.label} optionDisabled={(row) => row.isAvailable !== true}
      onChange={(row) => patch({ [field]: row?.id ?? "" })} placeholder={label} searchLabel={label} required disabled={busy} /></label>;

  return <details className="panel pos-terminal-admin" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>{t("posTerminal.title")}</summary>
    <p>{t("posTerminal.description")}</p>
    {loadError ? <div role="alert"><p>{t("pos.loadError")}</p><Button variant="secondary" onClick={() => setReload((value) => value + 1)}>{t("common.retry")}</Button></div>
      : terminals === null ? expanded && <Spinner label={t("common.loading")} />
      : terminals.length === 0 ? <p>{t("posTerminal.empty")}</p>
      : <ul className="pos-terminal-list">{terminals.map((row) => <li key={row.id}>
          <div><strong><bdi>{posTerminalLabel(row)}</bdi></strong>{!row.isActive && <span> · {t("posTerminal.stopped")}</span>}
            <p>{localizedReferenceName(row.branch)} · {localizedReferenceName(row.warehouse)} · {localizedReferenceName(row.cashBankAccount)}</p></div>
          <Button type="button" variant="secondary" disabled={busy} aria-label={`${t("posTerminal.edit")} ${row.code}`} onClick={() => edit(row)}>{t("posTerminal.edit")}</Button>
        </li>)}</ul>}
    {draft ? <form className="document-form" onSubmit={(event) => void save(event)}>
      <h3>{draft.terminal ? posTerminalLabel(draft.terminal) : t("posTerminal.add")}</h3>
      {error && <div className="form-error" role="alert">{error}</div>}
      <fieldset key={draft.terminal?.id ?? "new"} disabled={busy}>
        <label><span>{t("posTerminal.nameAr")}</span><input minLength={2} maxLength={160} value={draft.nameAr} onChange={(event) => patch({ nameAr: event.target.value })} required /></label>
        <label><span>{t("posTerminal.nameEn")}</span><input dir="ltr" maxLength={160} value={draft.nameEn} onChange={(event) => patch({ nameEn: event.target.value })} /></label>
        {picker("warehouseId", t("pos.warehouse"), draft.terminal?.warehouse)}
        {picker("cashBankAccountId", t("posTerminal.drawer"), draft.terminal?.cashBankAccount)}
        {draft.terminal && <label className="check-field"><input type="checkbox" checked={draft.isActive} onChange={(event) => patch({ isActive: event.target.checked })} /><span>{t("posTerminal.active")}</span></label>}
        <div className="form-actions"><Button type="button" variant="ghost" onClick={() => setDraft(null)}>{t("common.cancel")}</Button>
          <Button type="submit">{busy ? t("common.saving") : t("common.save")}</Button></div>
      </fieldset>
    </form> : <div className="form-actions"><Button type="button" onClick={() => edit(null)}>{t("posTerminal.add")}</Button></div>}
  </details>;
}
