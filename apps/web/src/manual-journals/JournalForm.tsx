import { localizedReferenceName, translate as t } from "../i18n";
import { actionPermissionPolicies } from "../action-permissions";
import { formatMoney } from "../domain";
import type { ManualJournal } from "../types";
import { Button, Modal } from "../ui";
import { entry, line } from "./manual-journals-shared";
import type { References } from "./manual-journals-shared";
import { useManualJournalForm } from "./use-manual-journal-form";

export function JournalForm({
  journal,
  references,
  policy,
  companyTimeZone,
  onClose,
  onSaved,
}: {
  journal: ManualJournal | null;
  references: References;
  policy: typeof actionPermissionPolicies.manualJournals.create | typeof actionPermissionPolicies.manualJournals.update;
  companyTimeZone?: string;
  onClose: () => void;
  onSaved: (value: ManualJournal) => void;
}) {
  const {
    markPeriodTouched,
    markDocumentDateTouched,
    markEntryDatesTouched,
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
  } = useManualJournalForm({ journal, references, policy, companyTimeZone, onSaved });
  return (
    <Modal
      title={
        journal
          ? t("pages.manual-journals.043", { value1: journal.document.documentNumber })
          : t("pages.manual-journals.044")
      }
      description={t("pages.manual-journals.045")}
      onClose={onClose}
      wide
    >
      <form className="journal-form" onSubmit={submit}>
        {error && <div className="form-error" role="alert">{error}</div>}
        <div className="form-grid">
          <label>
            <span>{t("pages.manual-journals.046")}</span>
            <select
              value={periodId}
              onChange={(e) => {
                markPeriodTouched();
                setPeriodId(e.target.value);
              }}
              required
            >
              <option value="">{t("pages.manual-journals.047")}</option>
              {references.periods.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} — {x.status === "REOPENED" ? t("pages.fiscal.016") : t("pages.fiscal.015")}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>{t("pages.manual-journals.050")}</span>
            <input
              type="date"
              value={documentDate}
              onChange={(e) => {
                markDocumentDateTouched();
                setDocumentDate(e.target.value);
              }}
              required
            />
          </label>
          <label className="full">
            <span>{t("pages.manual-journals.051")}</span>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={500}
              required
            />
          </label>
        </div>
        <div className="journal-entries">
          {entries.map((item, entryIndex) => (
            <section className="journal-entry-card" key={entryIndex}>
              <header>
                <h3>{t("pages.manual-journals.052")}{entryIndex + 1}</h3>
                {entries.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    icon="trash"
                    onClick={() =>
                      setEntries((items) =>
                        items.filter((_, i) => i !== entryIndex),
                      )
                    }
                  >{t("pages.manual-journals.053")}</Button>
                )}
              </header>
              <div className="entry-meta">
                <label>
                  <span>{t("pages.manual-journals.054")}</span>
                  <input
                    type="date"
                    value={item.entryDate}
                    onChange={(e) => {
                      markEntryDatesTouched();
                      void changeEntryDate(entryIndex, e.target.value);
                    }}
                  />
                </label>
                <label>
                  <span>{t("pages.manual-journals.055")}</span>
                  <input
                    value={item.description}
                    onChange={(e) =>
                      updateEntry(entryIndex, { description: e.target.value })
                    }
                    required
                  />
                </label>
              </div>
              <div className="journal-lines">
                <div className="journal-line headings">
                  <span>{t("pages.accounts.039")}</span>
                  <span>{t("pages.manual-journals.057")}</span>
                  <span>{t("pages.dashboard.036")}</span>
                  <span>{t("pages.manual-journals.059")}</span>
                  <span>{t("pages.manual-journals.060")}</span>
                  <span>{t("pages.manual-journals.061")}</span>
                  <span>{t("pages.manual-journals.032")}</span>
                  <span></span>
                </div>
                {item.lines.map((row, lineIndex) => (
                  <div className="journal-line" key={lineIndex}>
                    <select
                      aria-label={t("pages.accounts.039")}
                      value={row.accountId}
                      onChange={(e) =>
                        updateLine(entryIndex, lineIndex, {
                          accountId: e.target.value,
                        })
                      }
                      required
                    >
                      <option value="">{t("pages.accounts.039")}</option>
                      {references.accounts.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.code} — {localizedReferenceName(x)}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={t("pages.manual-journals.057")}
                      value={row.costCenterId ?? ""}
                      onChange={(e) =>
                        updateLine(entryIndex, lineIndex, {
                          costCenterId: e.target.value || null,
                        })
                      }
                    >
                      <option value="">{t("pages.manual-journals.062")}</option>
                      {references.costCenters.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.code} — {localizedReferenceName(x)}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={t("pages.dashboard.036")}
                      value={
                        row.customerId
                          ? `c:${row.customerId}`
                          : row.supplierId
                            ? `s:${row.supplierId}`
                            : ""
                      }
                      onChange={(e) => {
                        const [kind, id] = e.target.value.split(":");
                        updateLine(entryIndex, lineIndex, {
                          customerId: kind === "c" ? id : null,
                          supplierId: kind === "s" ? id : null,
                        });
                      }}
                    >
                      <option value="">{t("pages.manual-journals.063")}</option>
                      <optgroup label={t("pages.customers.011")}>
                        {references.customers.map((x) => (
                          <option key={`c${x.id}`} value={`c:${x.id}`}>
                            {localizedReferenceName(x)}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label={t("pages.manual-journals.065")}>
                        {references.suppliers.map((x) => (
                          <option key={`s${x.id}`} value={`s:${x.id}`}>
                            {localizedReferenceName(x)}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                    <div className="currency-rate">
                      <select
                        aria-label={t("pages.manual-journals.066")}
                        value={row.currencyId}
                        onChange={(e) => void selectLineCurrency(entryIndex, lineIndex, e.target.value)}
                        required
                      >
                        {references.currencies.map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.code}
                          </option>
                        ))}
                      </select>
                      <input
                        aria-label={t("pages.manual-journals.067")}
                        type="number"
                        min="0.00000001"
                        step="0.00000001"
                        value={row.exchangeRate}
                        onChange={(e) =>
                          updateLine(entryIndex, lineIndex, {
                            exchangeRate: e.target.value,
                          })
                        }
                      />
                    </div>
                    <input
                      aria-label={t("pages.manual-journals.060")}
                      className="money-input"
                      type="number"
                      min="0"
                      step="0.0001"
                      value={row.debitAmount}
                      onChange={(e) =>
                        updateLine(entryIndex, lineIndex, {
                          debitAmount: e.target.value,
                          ...(Number(e.target.value) > 0
                            ? { creditAmount: "" }
                            : {}),
                        })
                      }
                    />
                    <input
                      aria-label={t("pages.manual-journals.061")}
                      className="money-input"
                      type="number"
                      min="0"
                      step="0.0001"
                      value={row.creditAmount}
                      onChange={(e) =>
                        updateLine(entryIndex, lineIndex, {
                          creditAmount: e.target.value,
                          ...(Number(e.target.value) > 0
                            ? { debitAmount: "" }
                            : {}),
                        })
                      }
                    />
                    <input
                      aria-label={t("pages.manual-journals.068")}
                      value={row.description ?? ""}
                      onChange={(e) =>
                        updateLine(entryIndex, lineIndex, {
                          description: e.target.value,
                        })
                      }
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      icon="trash"
                      aria-label={t("pages.manual-journals.069")}
                      disabled={item.lines.length <= 2}
                      onClick={() =>
                        updateEntry(entryIndex, {
                          lines: item.lines.filter((_, i) => i !== lineIndex),
                        })
                      }
                    />
                  </div>
                ))}
              </div>
              <Button
                type="button"
                variant="secondary"
                icon="plus"
                onClick={() =>
                  updateEntry(entryIndex, {
                    lines: [
                      ...item.lines,
                      line(item.lines.length + 1, defaultCurrencyId, defaultExchangeRate),
                    ],
                  })
                }
              >{t("pages.manual-journals.070")}</Button>
            </section>
          ))}
        </div>
        <div
          className={`journal-balance ${Math.abs(totals.debit - totals.credit) < 0.00005 ? "balanced" : "unbalanced"}`}
        >
          <span>{t("pages.manual-journals.071")}<strong>{formatMoney(totals.debit)}</strong>
          </span>
          <span>{t("pages.manual-journals.072")}<strong>{formatMoney(totals.credit)}</strong>
          </span>
          <span>{t("pages.manual-journals.073")}{" "}
            <strong>
              {formatMoney(Math.abs(totals.debit - totals.credit))}
            </strong>
          </span>
        </div>
        <div className="form-actions">
          <Button
            type="button"
            variant="secondary"
            icon="plus"
            onClick={() => {
              markEntryDatesTouched();
              setEntries((items) => [
                ...items,
                entry(items.length + 1, defaultCurrencyId, defaultExchangeRate, documentDate),
              ]);
            }}
          >{t("pages.manual-journals.074")}</Button>
          <span className="form-spacer" />
          <Button type="button" variant="ghost" onClick={onClose}>{t("pages.manual-journals.075")}</Button>
          <Button type="submit" disabled={saving}>
            {saving ? t("pages.accounts.066") : t("pages.manual-journals.077")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
