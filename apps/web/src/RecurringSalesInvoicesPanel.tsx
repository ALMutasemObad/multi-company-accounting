import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { useActionDialog } from "./ActionDialog";
import { api, idempotencyKey } from "./api";
import { useAuthorization } from "./authorization-context";
import { formatMoney, statusLabel } from "./domain";
import { localizedReferenceName, translate as t, type TranslationKey } from "./i18n";
import { ReferenceCombobox } from "./ReferenceCombobox";
import type { Account, Customer, ListResponse, TaxRate } from "./types";
import { Button, Modal, Spinner } from "./ui";

type Frequency = "MONTHLY" | "QUARTERLY" | "YEARLY";
type TemplateStatus = "ACTIVE" | "PAUSED" | "ENDED";
export type RecurringSalesInvoice = {
  id: string;
  name: string;
  customer: { id: string; code: string; nameAr: string };
  description: string;
  notes: string | null;
  dueDays: number;
  frequency: Frequency;
  startDate: string;
  endDate: string | null;
  nextRunDate: string | null;
  due: boolean;
  runCount: number;
  status: TemplateStatus;
  version: number;
  subtotal: string;
  lines: Array<{ lineNumber: number; description: string; quantity: string; unitPrice: string; discountAmount: string; revenueAccountId: string; costCenterId: string | null; taxRateId: string | null }>;
  runs: Array<{ runDate: string; salesInvoiceId: string; documentNumber: string; status: string; total: string }>;
};

export type DraftLine = { description: string; quantity: string; unitPrice: string; discountAmount: string; revenueAccountId: string; taxRateId: string };
const blankLine = (): DraftLine => ({ description: "", quantity: "1", unitPrice: "", discountAmount: "", revenueAccountId: "", taxRateId: "" });
const frequencies: Frequency[] = ["MONTHLY", "QUARTERLY", "YEARLY"];

const scale4 = (value: string) => {
  const trimmed = value.trim();
  if (!/^\d{1,15}(\.\d{1,4})?$/u.test(trimmed)) return null;
  const [whole = "0", fraction = ""] = trimmed.split(".");
  return BigInt(whole) * 10_000n + BigInt((fraction + "0000").slice(0, 4));
};
const fixed4 = (value: bigint) => `${value / 10_000n}.${(value % 10_000n).toString().padStart(4, "0")}`;

/** The amount of one line before tax, at four places, or null when the line is not valid. */
export function recurringLineAmount(line: Pick<DraftLine, "quantity" | "unitPrice" | "discountAmount">) {
  const quantity = scale4(line.quantity);
  const price = scale4(line.unitPrice);
  const discount = scale4(line.discountAmount || "0");
  if (quantity === null || price === null || discount === null || quantity === 0n) return null;
  const gross = (quantity * price + 5_000n) / 10_000n;
  return discount > gross ? null : gross - discount;
}

/** Checks the lines the way the server does before anything is sent. */
export function recurringSalesLinesProblem(lines: DraftLine[]): "incomplete" | "amount" | null {
  if (lines.length < 1 || lines.some((line) => !line.description.trim() || !line.revenueAccountId)) return "incomplete";
  return lines.every((line) => recurringLineAmount(line) !== null) ? null : "amount";
}

/** The request body for a template, with amounts at four places. */
export function recurringSalesInvoiceBody(form: { name: string; customerId: string; description: string; notes: string; dueDays: string; frequency: Frequency; startDate: string; endDate: string }, lines: DraftLine[]) {
  return {
    name: form.name.trim(),
    customerId: form.customerId,
    description: form.description.trim(),
    notes: form.notes.trim() || null,
    dueDays: Number(form.dueDays || "0"),
    frequency: form.frequency,
    startDate: form.startDate,
    endDate: form.endDate || null,
    lines: lines.map((line) => ({
      description: line.description.trim(),
      quantity: fixed4(scale4(line.quantity)!),
      unitPrice: fixed4(scale4(line.unitPrice)!),
      discountAmount: fixed4(scale4(line.discountAmount || "0")!),
      revenueAccountId: line.revenueAccountId,
      taxRateId: line.taxRateId || null,
    })),
  };
}

const frequencyLabel = (frequency: Frequency) => t(`recurringJournals.frequency.${frequency}` as TranslationKey);
const templateStatus = (status: TemplateStatus) => t(`recurringJournals.status.${status}` as TranslationKey);
const reasonMessage = (cause: unknown) => cause instanceof Error ? cause.message : t("recurringSalesInvoices.error");

type Props = { notify: (message: string, tone?: "success" | "error") => void; onDrafted: () => void };

// ADR-079: a template writes nothing to the ledger. On a due date a person drafts the sales invoice, then posts it as usual.
export function RecurringSalesInvoicesPanel({ notify, onDrafted }: Props) {
  const { dialog, ask } = useActionDialog();
  const { permissionSet } = useAuthorization();
  const canManage = permissionSet.has("recurring_sales_invoices.manage");
  const canDraft = canManage && permissionSet.has("sales_invoices.create");
  const [dueOnly, setDueOnly] = useState(false);
  const [templates, setTemplates] = useState<RecurringSalesInvoice[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<RecurringSalesInvoice | null>(null);
  const attempts = useRef(new Map<string, string>());

  useEffect(() => {
    let active = true;
    api<ListResponse<RecurringSalesInvoice>>(`/recurring-sales-invoices?page=1&pageSize=50${dueOnly ? "&dueOnly=true" : ""}`)
      .then((page) => { if (active) { setTemplates(page.data); setFailed(false); } })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [dueOnly, revision]);

  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  async function command(template: RecurringSalesInvoice, action: "pause" | "resume" | "end") {
    if (action === "end" && !(await ask({ title: t("recurringSalesInvoices.endDialog.title"), message: t("recurringSalesInvoices.endConfirm"), confirmLabel: t("recurringSalesInvoices.endDialog.confirm"), danger: true }))) return;
    try {
      setSelected(await api<RecurringSalesInvoice>(`/recurring-sales-invoices/${template.id}/${action}`, { method: "POST", body: JSON.stringify({ version: template.version }) }));
      refresh(); notify(t("recurringSalesInvoices.saved"), "success");
    } catch (cause) { notify(reasonMessage(cause), "error"); }
  }

  async function draft(template: RecurringSalesInvoice) {
    // A retry for the same due date keeps its key, so a lost response cannot draft twice.
    const attempt = `${template.id}:${template.nextRunDate}`;
    const key = attempts.current.get(attempt) ?? idempotencyKey("recurring-sales-invoice", crypto.randomUUID());
    attempts.current.set(attempt, key);
    try {
      const result = await api<{ salesInvoiceId: string; documentNumber: string; template: RecurringSalesInvoice }>(`/recurring-sales-invoices/${template.id}/generate`, { method: "POST", body: "{}", idempotencyKey: key });
      attempts.current.delete(attempt);
      setSelected(result.template); refresh(); onDrafted();
      notify(t("recurringSalesInvoices.drafted", { value1: result.documentNumber }), "success");
    } catch (cause) { notify(reasonMessage(cause), "error"); }
  }

  return <article className="panel recurring-sales-invoices-panel">
    <header><div><h2>{t("recurringSalesInvoices.title")}</h2><p>{t("recurringSalesInvoices.description")}</p></div></header>
    <div className="toolbar">
      {canManage && <Button icon="plus" onClick={() => setCreating(true)}>{t("recurringSalesInvoices.new")}</Button>}
      <label className="checkbox"><input type="checkbox" checked={dueOnly} onChange={(event) => setDueOnly(event.target.checked)} /> {t("recurringJournals.dueOnly")}</label>
    </div>
    {failed ? <div role="alert"><p>{t("recurringSalesInvoices.loadError")}</p><Button variant="secondary" onClick={refresh}>{t("common.retry")}</Button></div>
      : !templates ? <Spinner label={t("common.loading")} />
      : templates.length === 0 ? <p>{t(dueOnly ? "recurringSalesInvoices.noneDue" : "recurringSalesInvoices.empty")}</p>
      : <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
        <thead><tr><th>{t("recurringJournals.name")}</th><th>{t("recurringSalesInvoices.customer")}</th><th>{t("recurringJournals.frequencyLabel")}</th><th>{t("recurringJournals.nextRunDate")}</th><th>{t("recurringJournals.statusLabel")}</th><th>{t("recurringSalesInvoices.subtotal")}</th><th>{t("recurringJournals.open")}</th></tr></thead>
        <tbody>{templates.map((template) => <tr key={template.id}><td>{template.name}</td><td>{template.customer.code} — {template.customer.nameAr}</td><td>{frequencyLabel(template.frequency)}</td>
          <td><bdi>{template.nextRunDate ?? "—"}</bdi>{template.due && <small> · {t("recurringJournals.dueNow")}</small>}</td><td>{templateStatus(template.status)}</td><td><bdi>{formatMoney(template.subtotal)}</bdi></td>
          <td><Button variant="secondary" onClick={() => setSelected(template)}>{t("recurringJournals.open")}</Button></td></tr>)}</tbody>
      </table></div>}
    {creating && <TemplateForm onClose={() => setCreating(false)} onSaved={(template) => { setCreating(false); setSelected(template); refresh(); notify(t("recurringSalesInvoices.saved"), "success"); }} />}
    {selected && <Modal title={selected.name} description={`${selected.customer.code} — ${selected.customer.nameAr} · ${frequencyLabel(selected.frequency)} · ${templateStatus(selected.status)} · ${selected.startDate}${selected.endDate ? ` → ${selected.endDate}` : ""}`} onClose={() => setSelected(null)} wide>
      <p>{selected.description}</p>
      <p>{t("recurringSalesInvoices.dueDaysHint", { value1: String(selected.dueDays) })}</p>
      <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table">
        <thead><tr><th>#</th><th>{t("recurringSalesInvoices.lineDescription")}</th><th>{t("recurringSalesInvoices.quantity")}</th><th>{t("recurringSalesInvoices.unitPrice")}</th><th>{t("recurringSalesInvoices.discount")}</th></tr></thead>
        <tbody>{selected.lines.map((line) => <tr key={line.lineNumber}><td>{line.lineNumber}</td><td>{line.description}</td><td><bdi>{line.quantity}</bdi></td><td><bdi>{formatMoney(line.unitPrice)}</bdi></td><td><bdi>{formatMoney(line.discountAmount)}</bdi></td></tr>)}</tbody>
      </table></div>
      <p>{selected.nextRunDate ? t("recurringSalesInvoices.nextHint", { value1: selected.nextRunDate }) : t("recurringJournals.noNext")}</p>
      {selected.runs.length > 0 && <section aria-labelledby="rsi-runs"><h3 id="rsi-runs">{t("recurringSalesInvoices.runs")}</h3><ul>{selected.runs.map((run) => <li key={run.salesInvoiceId}><bdi>{run.runDate}</bdi> · <bdi>{run.documentNumber}</bdi> · <bdi>{formatMoney(run.total)}</bdi> · {statusLabel(run.status as Parameters<typeof statusLabel>[0])}</li>)}</ul></section>}
      {canManage && <div className="form-actions">
        {canDraft && selected.due && <Button onClick={() => void draft(selected)}>{t("recurringSalesInvoices.draftNext")}</Button>}
        {selected.status === "ACTIVE" && <Button variant="secondary" onClick={() => void command(selected, "pause")}>{t("recurringJournals.pause")}</Button>}
        {selected.status === "PAUSED" && <Button variant="secondary" onClick={() => void command(selected, "resume")}>{t("recurringJournals.resume")}</Button>}
        {selected.status !== "ENDED" && <Button variant="ghost" onClick={() => void command(selected, "end")}>{t("recurringJournals.end")}</Button>}
      </div>}
    </Modal>}
    {dialog}
  </article>;
}

function TemplateForm({ onClose, onSaved }: { onClose: () => void; onSaved: (template: RecurringSalesInvoice) => void }) {
  const [form, setForm] = useState({ name: "", customerId: "", description: "", notes: "", dueDays: "30", frequency: "MONTHLY" as Frequency, startDate: "", endDate: "" });
  const [lines, setLines] = useState<DraftLine[]>([blankLine()]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));
  const setLine = (index: number, patch: Partial<DraftLine>) => setLines((current) => current.map((line, position) => position === index ? { ...line, ...patch } : line));
  const subtotal = lines.reduce((sum, line) => sum + (recurringLineAmount(line) ?? 0n), 0n);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problem = recurringSalesLinesProblem(lines);
    if (!form.name.trim() || !form.description.trim() || !form.customerId || !form.startDate || problem) { setError(t(`recurringSalesInvoices.problem.${problem ?? "incomplete"}` as TranslationKey)); return; }
    setSaving(true); setError("");
    try {
      onSaved(await api<RecurringSalesInvoice>("/recurring-sales-invoices", { method: "POST", body: JSON.stringify(recurringSalesInvoiceBody(form, lines)) }));
    } catch (cause) { setError(reasonMessage(cause)); } finally { setSaving(false); }
  }

  return <Modal title={t("recurringSalesInvoices.new")} description={t("recurringSalesInvoices.formHint")} onClose={onClose} wide><form className="form-grid" onSubmit={(event) => void submit(event)}>
    {error && <div className="form-error full" role="alert">{error}</div>}
    <label><span>{t("recurringJournals.name")}</span><input maxLength={200} value={form.name} onChange={(event) => set({ name: event.target.value })} required /></label>
    <label><span>{t("recurringSalesInvoices.customer")}</span><ReferenceCombobox<Customer> endpoint="/customers?active=true" value={form.customerId} onChange={(customer) => set({ customerId: customer?.id ?? "" })} optionLabel={(customer) => `${customer.code} — ${localizedReferenceName(customer)}`} placeholder={t("recurringSalesInvoices.chooseCustomer")} searchLabel={t("recurringSalesInvoices.customer")} required /></label>
    <label className="full"><span>{t("recurringSalesInvoices.invoiceDescription")}</span><input maxLength={500} value={form.description} onChange={(event) => set({ description: event.target.value })} required /></label>
    <label><span>{t("recurringJournals.frequencyLabel")}</span><select value={form.frequency} onChange={(event) => set({ frequency: event.target.value as Frequency })}>{frequencies.map((value) => <option key={value} value={value}>{frequencyLabel(value)}</option>)}</select></label>
    <label><span>{t("recurringSalesInvoices.dueDays")}</span><input type="number" min={0} max={365} value={form.dueDays} onChange={(event) => set({ dueDays: event.target.value })} required /></label>
    <label><span>{t("recurringJournals.startDate")}</span><input type="date" value={form.startDate} onChange={(event) => set({ startDate: event.target.value })} required /></label>
    <label><span>{t("recurringJournals.endDate")}</span><input type="date" value={form.endDate} min={form.startDate} onChange={(event) => set({ endDate: event.target.value })} /></label>
    <label className="full"><span>{t("recurringSalesInvoices.notes")}</span><input maxLength={1000} value={form.notes} onChange={(event) => set({ notes: event.target.value })} /></label>
    <fieldset className="full"><legend>{t("recurringJournals.lines")}</legend>{lines.map((line, index) => <div className="invoice-line-editor" key={index}>
      <span className="line-index">{index + 1}</span>
      <label><span>{t("recurringSalesInvoices.lineDescription")}</span><input maxLength={500} value={line.description} onChange={(event) => setLine(index, { description: event.target.value })} required /></label>
      <label><span>{t("recurringSalesInvoices.quantity")}</span><input dir="ltr" inputMode="decimal" value={line.quantity} onChange={(event) => setLine(index, { quantity: event.target.value })} required /></label>
      <label><span>{t("recurringSalesInvoices.unitPrice")}</span><input dir="ltr" inputMode="decimal" value={line.unitPrice} onChange={(event) => setLine(index, { unitPrice: event.target.value })} required /></label>
      <label><span>{t("recurringSalesInvoices.discount")}</span><input dir="ltr" inputMode="decimal" value={line.discountAmount} onChange={(event) => setLine(index, { discountAmount: event.target.value })} /></label>
      <label><span>{t("recurringSalesInvoices.revenueAccount")}</span><ReferenceCombobox<Account> endpoint="/accounts?active=true&allowsPosting=true&accountClasses=REVENUE" value={line.revenueAccountId} onChange={(account) => setLine(index, { revenueAccountId: account?.id ?? "" })} optionLabel={(account) => `${account.code} — ${localizedReferenceName(account)}`} placeholder={t("recurringJournals.chooseAccount")} searchLabel={t("recurringSalesInvoices.revenueAccount")} required /></label>
      <label><span>{t("recurringSalesInvoices.taxRate")}</span><ReferenceCombobox<TaxRate> endpoint="/tax-rates?activeOnly=true" value={line.taxRateId} onChange={(tax) => setLine(index, { taxRateId: tax?.id ?? "" })} optionLabel={(tax) => `${tax.code} — ${localizedReferenceName(tax)}`} placeholder={t("recurringSalesInvoices.noTax")} searchLabel={t("recurringSalesInvoices.taxRate")} optionalLabel={t("recurringSalesInvoices.noTax")} /></label>
      <Button type="button" variant="ghost" icon="trash" disabled={lines.length <= 1} onClick={() => setLines((current) => current.filter((_, position) => position !== index))}>{t("recurringJournals.removeLine")}</Button>
    </div>)}
      <Button type="button" variant="secondary" icon="plus" disabled={lines.length >= 200} onClick={() => setLines((current) => [...current, blankLine()])}>{t("recurringJournals.addLine")}</Button>
      <p role="status">{t("recurringSalesInvoices.subtotalHint", { value1: formatMoney(fixed4(subtotal)) })}</p>
    </fieldset>
    <div className="form-actions full"><Button type="button" variant="secondary" onClick={onClose}>{t("recurringJournals.close")}</Button><Button type="submit" disabled={saving}>{saving ? t("common.saving") : t("recurringJournals.save")}</Button></div>
  </form></Modal>;
}
