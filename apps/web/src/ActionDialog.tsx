import { useCallback, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useI18n } from "./i18n";
import { Button, Modal } from "./ui";

/** ADR-131: the in-app replacement for window.confirm and window.prompt.
 * One dialog asks to confirm an action and, when the action needs them, for a reason
 * and a date, in the interface language, with a visible message instead of a silent stop. */
export type ActionDialogOptions = {
  title: string;
  /** What will happen and to which document, in one or two sentences. */
  message: string;
  confirmLabel: string;
  danger?: boolean;
  reason?: { label: string; minLength?: number; maxLength?: number; placeholder?: string; initial?: string };
  date?: { label: string; initial: string; min?: string; max?: string };
};

export type ActionDialogValues = { reason: string; date: string };

type Pending = { options: ActionDialogOptions; resolve: (values: ActionDialogValues | null) => void };

export const DEFAULT_REASON_MIN_LENGTH = 3;

export function validateActionDialog(options: ActionDialogOptions, values: ActionDialogValues):
  { field: "reason" | "date"; minLength?: number } | null {
  if (options.reason) {
    const minLength = options.reason.minLength ?? DEFAULT_REASON_MIN_LENGTH;
    if (values.reason.trim().length < minLength) return { field: "reason", minLength };
  }
  if (options.date && !/^\d{4}-\d{2}-\d{2}$/u.test(values.date)) return { field: "date" };
  return null;
}

/** Returns the dialog element to render and `ask`, which resolves with the entered values,
 * or null when the user cancels. Only one question is open at a time. */
export function useActionDialog(): { dialog: ReactNode; ask: (options: ActionDialogOptions) => Promise<ActionDialogValues | null> } {
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const ask = useCallback((options: ActionDialogOptions) => new Promise<ActionDialogValues | null>((resolve) => {
    pendingRef.current?.resolve(null);
    const next = { options, resolve };
    pendingRef.current = next;
    setPending(next);
  }), []);
  const finish = useCallback((values: ActionDialogValues | null) => {
    pendingRef.current?.resolve(values);
    pendingRef.current = null;
    setPending(null);
  }, []);
  const dialog = pending ? <ActionDialog key={pending.options.title + pending.options.message} options={pending.options} onDone={finish} /> : null;
  return { dialog, ask };
}

export function ActionDialog({ options, onDone }: { options: ActionDialogOptions; onDone: (values: ActionDialogValues | null) => void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState(options.reason?.initial ?? "");
  const [date, setDate] = useState(options.date?.initial ?? "");
  const [problem, setProblem] = useState<ReturnType<typeof validateActionDialog>>(null);
  const reasonId = useId();
  const errorId = useId();

  function submit(event: FormEvent) {
    event.preventDefault();
    const values = { reason: reason.trim(), date: options.date ? date : "" };
    const found = validateActionDialog(options, values);
    setProblem(found);
    if (!found) onDone(values);
  }

  return <Modal title={options.title} description={options.message} onClose={() => onDone(null)} className="action-dialog">
    <form className="form-grid action-dialog-form" onSubmit={submit} noValidate>
      {options.reason && <label className="full" htmlFor={reasonId}>
        <span>{options.reason.label}</span>
        <textarea id={reasonId} value={reason} rows={3} autoFocus maxLength={options.reason.maxLength} placeholder={options.reason.placeholder}
          aria-invalid={problem?.field === "reason"} aria-describedby={problem?.field === "reason" ? errorId : undefined}
          onChange={(event) => setReason(event.target.value)} />
      </label>}
      {options.date && <label className="full">
        <span>{options.date.label}</span>
        <input type="date" value={date} min={options.date.min} max={options.date.max} required
          autoFocus={!options.reason}
          aria-invalid={problem?.field === "date"} aria-describedby={problem?.field === "date" ? errorId : undefined}
          onChange={(event) => setDate(event.target.value)} />
      </label>}
      {problem && <div className="form-error full" id={errorId} role="alert"><p>{problem.field === "reason"
        ? t("actionDialog.reasonTooShort", { value1: problem.minLength ?? DEFAULT_REASON_MIN_LENGTH })
        : t("actionDialog.dateRequired")}</p></div>}
      <div className="modal-actions full">
        <Button type="button" variant="secondary" onClick={() => onDone(null)} autoFocus={!options.reason && !options.date}>{t("actionDialog.back")}</Button>
        <Button type="submit" variant={options.danger ? "danger" : "primary"}>{options.confirmLabel}</Button>
      </div>
    </form>
  </Modal>;
}

type Translate = ReturnType<typeof useI18n>["t"];
export type DocumentCommand = "post" | "cancel" | "reverse";

/** The standard question before posting, cancelling or reversing a document. Cancelling and
 * reversing ask for a reason; reversing also asks for the reversal date. */
export function documentCommandDialog(t: Translate, operation: DocumentCommand, documentNumber: string, today: string): ActionDialogOptions {
  return {
    title: t(`actionDialog.${operation}.title`, { value1: documentNumber }),
    message: t(`actionDialog.${operation}.message`),
    confirmLabel: t(`actionDialog.${operation}.confirm`),
    danger: operation !== "post",
    ...(operation === "post" ? {} : { reason: { label: t("actionDialog.reason") } }),
    ...(operation === "reverse" ? { date: { label: t("actionDialog.reversalDate"), initial: today } } : {}),
  };
}
