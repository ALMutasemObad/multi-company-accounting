import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { translate as t } from "../i18n";
import { api } from "../api";
import { actionPermissionPolicies } from "../action-permissions";
import { allows } from "../authorization";
import { useAuthorization } from "../authorization-context";
import { exchangeRateForDocumentDate, missingDatedRateMessage } from "../currency-rates";
import {
  defaultManualJournalPeriod,
  manualJournalCalendarDate,
  pendingManualJournalDefaults,
} from "../manual-journal-date-defaults";
import { exchangeRateForCurrency, journalTotals, toMoney, toRate, validateJournalDraft } from "../domain";
import type { JournalEntry, JournalLine, ManualJournal } from "../types";
import { entry } from "./manual-journals-shared";
import type { References } from "./manual-journals-shared";

export function useManualJournalForm({
  journal,
  references,
  policy,
  companyTimeZone,
  onSaved,
}: {
  journal: ManualJournal | null;
  references: References;
  policy: typeof actionPermissionPolicies.manualJournals.create | typeof actionPermissionPolicies.manualJournals.update;
  companyTimeZone?: string;
  onSaved: (value: ManualJournal) => void;
}) {
  const { permissionSet } = useAuthorization();
  const defaultCurrency = references.currencies.find((currency) => currency.isBase) ?? references.currencies[0];
  const defaultCurrencyId = defaultCurrency?.id ?? "";
  const defaultExchangeRate = exchangeRateForCurrency(defaultCurrency);
  const [companyDate] = useState(() => manualJournalCalendarDate(companyTimeZone));
  const [initialDefaults] = useState(() => defaultManualJournalPeriod(references.periods, companyDate));
  const touched = useRef({ period: false, documentDate: false, entryDates: false });
  const [periodId, setPeriodId] = useState(
    journal?.document.fiscalPeriodId ?? initialDefaults?.fiscalPeriodId ?? "",
  );
  const [documentDate, setDocumentDate] = useState(
    journal?.document.documentDate ?? initialDefaults?.documentDate ?? companyDate,
  );
  const [description, setDescription] = useState(
    journal?.document.description ?? "",
  );
  const [entries, setEntries] = useState<JournalEntry[]>(
    journal?.entries ?? [entry(1, defaultCurrencyId, defaultExchangeRate, initialDefaults?.documentDate ?? companyDate)],
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const defaults = pendingManualJournalDefaults(references.periods, companyDate, documentDate, {
      persistedDraft: Boolean(journal),
      userTouchedPeriod: touched.current.period,
      userTouchedDocumentDate: touched.current.documentDate,
      userTouchedEntryDate: touched.current.entryDates,
    });
    if (!defaults) return;
    if (defaults.fiscalPeriodId !== null) setPeriodId(defaults.fiscalPeriodId);
    if (defaults.documentDate !== null) setDocumentDate(defaults.documentDate);
    const entryDate = defaults.entryDate;
    if (entryDate !== null)
      setEntries((items) => items.map((item) => ({ ...item, entryDate })));
  }, [companyDate, documentDate, journal, references.periods]);
  useEffect(() => {
    if (!journal && defaultCurrencyId)
      setEntries((items) =>
        items.map((item) => ({
          ...item,
          lines: item.lines.map((row) =>
            row.currencyId ? row : { ...row, currencyId: defaultCurrencyId, exchangeRate: defaultExchangeRate },
          ),
        })),
      );
  }, [defaultCurrencyId, defaultExchangeRate, journal]);
  function updateEntry(index: number, patch: Partial<JournalEntry>) {
    setEntries((items) =>
      items.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  }
  function updateLine(
    entryIndex: number,
    lineIndex: number,
    patch: Partial<JournalLine>,
  ) {
    setEntries((items) =>
      items.map((item, i) =>
        i === entryIndex
          ? {
              ...item,
              lines: item.lines.map((row, j) =>
                j === lineIndex ? { ...row, ...patch } : row,
              ),
            }
          : item,
      ),
    );
  }
  async function selectLineCurrency(entryIndex: number, lineIndex: number, currencyId: string) {
    const selected = references.currencies.find((currency) => currency.id === currencyId);
    const entryDate = entries[entryIndex]?.entryDate ?? documentDate;
    updateLine(entryIndex, lineIndex, { currencyId });
    try {
      updateLine(entryIndex, lineIndex, { exchangeRate: await exchangeRateForDocumentDate(selected, entryDate) });
      setError((current) => current === missingDatedRateMessage() ? "" : current);
    } catch {
      updateLine(entryIndex, lineIndex, { exchangeRate: "" });
      setError(missingDatedRateMessage());
    }
  }
  async function changeEntryDate(entryIndex: number, entryDate: string) {
    updateEntry(entryIndex, { entryDate });
    const current = entries[entryIndex];
    if (!current) return;
    const resolved = await Promise.all(current.lines.map(async (row) => {
      const currency = references.currencies.find((item) => item.id === row.currencyId);
      try { return { exchangeRate: await exchangeRateForDocumentDate(currency, entryDate), missing: false }; }
      catch { return { exchangeRate: "", missing: true }; }
    }));
    setEntries((items) => items.map((item, index) => index === entryIndex ? {
      ...item,
      entryDate,
      lines: item.lines.map((row, lineIndex) => ({ ...row, exchangeRate: resolved[lineIndex]?.exchangeRate ?? row.exchangeRate })),
    } : item));
    if (resolved.some((value) => value.missing)) setError(missingDatedRateMessage());
    else setError((current) => current === missingDatedRateMessage() ? "" : current);
  }
  const totals = useMemo(() => journalTotals(entries), [entries]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!allows(permissionSet, policy)) return;
    const errors = validateJournalDraft(entries);
    if (!periodId) errors.unshift(t("pages.manual-journals.040"));
    if (!description.trim()) errors.unshift(t("pages.manual-journals.041"));
    if (errors.length) {
      setError(errors.join(" "));
      return;
    }
    setSaving(true);
    setError("");
    const normalized = entries.map((item, i) => ({
      entryNumber: i + 1,
      entryDate: item.entryDate,
      description: item.description.trim(),
      lines: item.lines.map((row, j) => ({
        lineNumber: j + 1,
        accountId: row.accountId,
        costCenterId: row.costCenterId || null,
        customerId: row.customerId || null,
        supplierId: row.supplierId || null,
        description: row.description?.trim() || null,
        currencyId: row.currencyId,
        exchangeRate: toRate(row.exchangeRate),
        debitAmount: toMoney(row.debitAmount),
        creditAmount: toMoney(row.creditAmount),
      })),
    }));
    try {
      const value = await api<ManualJournal>(
        journal
          ? `/manual-journals/${journal.document.id}`
          : "/manual-journals",
        {
          method: journal ? "PATCH" : "POST",
          body: JSON.stringify({
            fiscalPeriodId: periodId,
            documentDate,
            description: description.trim(),
            entries: normalized,
            ...(journal ? { version: journal.document.version } : {}),
          }),
        },
      );
      onSaved(value);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("pages.manual-journals.042"));
    } finally {
      setSaving(false);
    }
  }
  return {
    markPeriodTouched: () => { touched.current.period = true; },
    markDocumentDateTouched: () => { touched.current.documentDate = true; },
    markEntryDatesTouched: () => { touched.current.entryDates = true; },
    periodId,
    setPeriodId,
    documentDate,
    setDocumentDate,
    description,
    setDescription,
    entries,
    setEntries,
    error,
    saving,
    defaultCurrencyId,
    defaultExchangeRate,
    updateEntry,
    updateLine,
    selectLineCurrency,
    changeEntryDate,
    totals,
    submit,
  };
}
