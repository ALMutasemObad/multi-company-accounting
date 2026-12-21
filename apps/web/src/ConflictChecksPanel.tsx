import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, idempotencyKey } from "./api";
import { useAuthorization } from "./authorization-context";
import { localizedReferenceName, translate as t, type TranslationKey } from "./i18n";
import type { ListResponse, ProfessionalCustomerOption } from "./types";
import { Button, Modal, Spinner } from "./ui";

type Role = "CLIENT" | "ADVERSE" | "RELATED";
type Status = "PENDING" | "CLEARED" | "DECLINED";
export type ConflictCheck = {
  id: string;
  code: string;
  subject: string;
  status: Status;
  customer: { id: string; code: string; nameAr: string } | null;
  searchedAt: string;
  matchesCapped: boolean;
  decisionReason: string | null;
  decidedAt: string | null;
  validUntil: string | null;
  project: { id: string; code: string } | null;
  version: number;
  parties: Array<{ partyNumber: number; role: Role; name: string; isAlias: boolean }>;
  matches: Array<{
    partyNumber: number;
    source: "PARTY" | "CUSTOMER";
    kind: "EXACT" | "CONTAINS";
    matchedName: string;
    sourceRole: Role | null;
    sourceConflictCheck: { id: string; code: string; subject: string; status: Status } | null;
    sourceCustomer: { id: string; code: string } | null;
  }>;
};

type DraftParty = { role: Role; name: string; aliases: string };
const blankParty = (role: Role): DraftParty => ({ role, name: "", aliases: "" });

/** Aliases typed one per line or separated by commas, without blanks or repeats. */
export function parseAliases(text: string) {
  const seen = new Set<string>();
  return text.split(/[\n,،]+/u).map((value) => value.trim()).filter((value) => value && !seen.has(value) && seen.add(value));
}
/** The party a match was found for, by its main name. */
export function partyLabel(check: Pick<ConflictCheck, "parties">, partyNumber: number) {
  return check.parties.find((party) => party.partyNumber === partyNumber && !party.isAlias)?.name ?? String(partyNumber);
}

const statusLabel = (status: Status) => t(`conflictChecks.status.${status}` as TranslationKey);
const roleLabel = (role: Role) => t(`conflictChecks.role.${role}` as TranslationKey);
const message = (cause: unknown) => cause instanceof Error ? cause.message : t("conflictChecks.error");

type Props = { customers: ProfessionalCustomerOption[]; notify: (message: string, tone?: "success" | "error") => void; onChanged: () => void };

// ADR-081 (F2): conflict-of-interest checks. The search lists candidates; a person decides with a reason.
export function ConflictChecksPanel({ customers, notify, onChanged }: Props) {
  const { permissionSet } = useAuthorization();
  const canManage = permissionSet.has("professional_conflict_checks.manage");
  const canDecide = permissionSet.has("professional_conflict_checks.decide");
  const [expanded, setExpanded] = useState(false);
  const [rows, setRows] = useState<ConflictCheck[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<ConflictCheck | null>(null);

  useEffect(() => {
    if (!expanded) return;
    let active = true;
    api<ListResponse<ConflictCheck>>("/professional-conflict-checks?page=1&pageSize=25")
      .then((page) => { if (active) { setRows(page.data); setFailed(false); } })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [expanded, revision]);
  const refresh = useCallback(() => { setRevision((value) => value + 1); onChanged(); }, [onChanged]);
  const updated = (check: ConflictCheck, text: string) => { setSelected(check); refresh(); notify(text); };

  return <details className="panel conflict-checks-panel" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>{t("conflictChecks.title")}</summary>
    <p>{t("conflictChecks.description")}</p>
    {canManage && <Button icon="plus" onClick={() => setCreating(true)}>{t("conflictChecks.new")}</Button>}
    {failed ? <div role="alert"><p>{t("conflictChecks.loadError")}</p><Button variant="secondary" onClick={() => setRevision((value) => value + 1)}>{t("common.retry")}</Button></div>
      : !rows ? (expanded ? <Spinner label={t("common.loading")} /> : null)
      : rows.length === 0 ? <p>{t("conflictChecks.empty")}</p>
      : <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
        <thead><tr><th>{t("conflictChecks.code")}</th><th>{t("conflictChecks.subject")}</th><th>{t("conflictChecks.statusLabel")}</th><th>{t("conflictChecks.matches")}</th><th>{t("conflictChecks.open")}</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.id}><td><bdi>{row.code}</bdi></td><td>{row.subject}</td>
          <td>{statusLabel(row.status)}{row.project && <small> · <bdi>{row.project.code}</bdi></small>}</td><td><bdi>{row.matches.length}{row.matchesCapped ? "+" : ""}</bdi></td>
          <td><Button variant="secondary" onClick={() => setSelected(row)}>{t("conflictChecks.open")}</Button></td></tr>)}</tbody>
      </table></div>}
    {creating && <CreateCheck customers={customers} onClose={() => setCreating(false)} onCreated={(check) => { setCreating(false); updated(check, t("conflictChecks.created")); }} />}
    {selected && <CheckDetails check={selected} canManage={canManage} canDecide={canDecide} onClose={() => setSelected(null)} onUpdated={updated} notifyError={(text) => notify(text, "error")} />}
  </details>;
}

function CreateCheck({ customers, onClose, onCreated }: { customers: ProfessionalCustomerOption[]; onClose: () => void; onCreated: (check: ConflictCheck) => void }) {
  const [subject, setSubject] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [parties, setParties] = useState<DraftParty[]>([blankParty("CLIENT"), blankParty("ADVERSE")]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const setParty = (index: number, patch: Partial<DraftParty>) => setParties((current) => current.map((party, position) => position === index ? { ...party, ...patch } : party));

  async function submit(event: FormEvent) {
    event.preventDefault();
    const filled = parties.filter((party) => party.name.trim());
    if (!subject.trim() || !filled.some((party) => party.role === "CLIENT")) { setError(t("conflictChecks.clientRequired")); return; }
    const body = JSON.stringify({
      subject: subject.trim(),
      customerId: customerId || null,
      parties: filled.map((party) => ({ role: party.role, name: party.name.trim(), aliases: parseAliases(party.aliases) })),
    });
    // A retry of the same request keeps its key; any change makes a new attempt.
    if (attempt.current?.body !== body) attempt.current = { body, key: idempotencyKey("conflict-check", crypto.randomUUID()) };
    setSaving(true); setError("");
    try {
      onCreated(await api<ConflictCheck>("/professional-conflict-checks", { method: "POST", body, idempotencyKey: attempt.current.key }));
    } catch (cause) { setError(message(cause)); } finally { setSaving(false); }
  }

  return <Modal title={t("conflictChecks.new")} description={t("conflictChecks.formHint")} onClose={onClose} wide><form className="form-grid" onSubmit={(event) => void submit(event)}>
    {error && <div className="form-error full" role="alert">{error}</div>}
    <label className="full"><span>{t("conflictChecks.subject")}</span><input value={subject} maxLength={200} onChange={(event) => setSubject(event.target.value)} required /></label>
    <label className="full"><span>{t("conflictChecks.customer")}</span><select value={customerId} onChange={(event) => setCustomerId(event.target.value)}>
      <option value="">{t("conflictChecks.newClient")}</option>
      {customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.code} — {localizedReferenceName(customer)}</option>)}
    </select></label>
    <fieldset className="full"><legend>{t("conflictChecks.parties")}</legend>
      {parties.map((party, index) => <div className="form-grid" key={index}>
        <label><span>{t("conflictChecks.roleLabel")}</span><select value={party.role} onChange={(event) => setParty(index, { role: event.target.value as Role })}>
          {(["CLIENT", "ADVERSE", "RELATED"] as const).map((role) => <option key={role} value={role}>{roleLabel(role)}</option>)}</select></label>
        <label><span>{t("conflictChecks.partyName")}</span><input value={party.name} maxLength={200} onChange={(event) => setParty(index, { name: event.target.value })} /></label>
        <label className="full"><span>{t("conflictChecks.aliases")}</span><textarea rows={2} value={party.aliases} onChange={(event) => setParty(index, { aliases: event.target.value })} /></label>
        <Button type="button" variant="ghost" icon="trash" disabled={parties.length === 1} onClick={() => setParties((current) => current.filter((_, position) => position !== index))}>{t("conflictChecks.removeParty")}</Button>
      </div>)}
      <Button type="button" variant="secondary" icon="plus" disabled={parties.length >= 50} onClick={() => setParties((current) => [...current, blankParty("RELATED")])}>{t("conflictChecks.addParty")}</Button>
    </fieldset>
    <div className="form-actions full"><Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" disabled={saving}>{saving ? t("common.saving") : t("conflictChecks.runSearch")}</Button></div>
  </form></Modal>;
}

type DetailsProps = { check: ConflictCheck; canManage: boolean; canDecide: boolean; onClose: () => void; onUpdated: (check: ConflictCheck, text: string) => void; notifyError: (text: string) => void };

function CheckDetails({ check, canManage, canDecide, onClose, onUpdated, notifyError }: DetailsProps) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = check.status === "PENDING";

  async function post(path: string, body: object, text: string) {
    setBusy(true);
    try { onUpdated(await api<ConflictCheck>(`/professional-conflict-checks/${check.id}/${path}`, { method: "POST", body: JSON.stringify(body) }), text); }
    catch (cause) { notifyError(message(cause)); } finally { setBusy(false); }
  }
  function decide(decision: "CLEARED" | "DECLINED") {
    if (reason.trim().length < 10) { notifyError(t("conflictChecks.reasonRequired")); return; }
    void post("decide", { version: check.version, decision, reason: reason.trim() }, t(decision === "CLEARED" ? "conflictChecks.cleared" : "conflictChecks.declined"));
  }

  return <Modal title={`${check.code} — ${check.subject}`} description={`${statusLabel(check.status)} · ${t("conflictChecks.searchedAt")} ${check.searchedAt.slice(0, 16).replace("T", " ")}`} onClose={onClose} wide>
    {check.customer && <p>{t("conflictChecks.customer")}: <bdi>{check.customer.code}</bdi> — {check.customer.nameAr}</p>}
    <section aria-labelledby="cc-parties"><h3 id="cc-parties">{t("conflictChecks.parties")}</h3>
      <ul>{check.parties.map((party) => <li key={`${party.partyNumber}-${party.name}`}>{party.isAlias ? `↳ ${t("conflictChecks.alias")}: ` : `${roleLabel(party.role)}: `}{party.name}</li>)}</ul></section>
    <section aria-labelledby="cc-matches"><h3 id="cc-matches">{t("conflictChecks.matches")}</h3>
      <p className="inline-notice neutral">{t("conflictChecks.matchesHint")}</p>
      {check.matchesCapped && <p role="status">{t("conflictChecks.capped")}</p>}
      {check.matches.length === 0 ? <p>{t("conflictChecks.noMatches")}</p>
        : <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
          <thead><tr><th>{t("conflictChecks.searchedParty")}</th><th>{t("conflictChecks.found")}</th><th>{t("conflictChecks.where")}</th><th>{t("conflictChecks.kindLabel")}</th></tr></thead>
          <tbody>{check.matches.map((match, index) => <tr key={index}><td>{partyLabel(check, match.partyNumber)}</td><td>{match.matchedName}</td>
            <td>{match.sourceConflictCheck ? <><bdi>{match.sourceConflictCheck.code}</bdi> · {match.sourceRole ? roleLabel(match.sourceRole) : ""} · {match.sourceConflictCheck.subject}</>
              : <>{t("conflictChecks.sourceCustomer")} <bdi>{match.sourceCustomer?.code}</bdi></>}</td>
            <td>{t(`conflictChecks.kind.${match.kind}` as TranslationKey)}</td></tr>)}</tbody>
        </table></div>}
    </section>
    {check.decisionReason && <p role="status"><strong>{t("conflictChecks.decisionReason")}:</strong> {check.decisionReason}</p>}
    {check.validUntil && !check.project && <p>{t("conflictChecks.validUntil")}: <bdi>{check.validUntil.slice(0, 10)}</bdi></p>}
    {check.project && <p>{t("conflictChecks.linkedMatter")}: <bdi>{check.project.code}</bdi></p>}
    {pending && canDecide && <div className="form-grid">
      <label className="full"><span>{t("conflictChecks.decisionReason")}</span><textarea rows={3} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <div className="form-actions full">
        <Button disabled={busy} onClick={() => decide("CLEARED")}>{t("conflictChecks.clear")}</Button>
        <Button variant="danger" disabled={busy} onClick={() => decide("DECLINED")}>{t("conflictChecks.decline")}</Button>
      </div>
    </div>}
    {pending && canManage && <div className="form-actions"><Button variant="secondary" disabled={busy} onClick={() => void post("search", { version: check.version }, t("conflictChecks.searched"))}>{t("conflictChecks.searchAgain")}</Button></div>}
  </Modal>;
}
