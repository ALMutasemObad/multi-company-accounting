import { FormEvent, useEffect, useState } from "react";
import { api } from "./api";
import { useI18n } from "./i18n";
import type { BankReconciliationRolloutStage, BankReconciliationSettings } from "./types";
import { Button } from "./ui";

type Notice = (message: string, tone?: "success" | "error") => void;

export const bankReconciliationSettingStages: readonly BankReconciliationRolloutStage[] = ["OFF", "SHADOW", "REVIEW", "CLOSE"];

// Marks a load failure without a server message; translated at render time.
const loadFailed = "\u0000load-failed";

const stageRank: Record<BankReconciliationRolloutStage, number> = { OFF: 0, SHADOW: 1, REVIEW: 2, CLOSE: 3 };

/** ADR-122: the environment note shows only when the server opens the company at a higher stage. */
export function environmentRaisesBankReconciliationStage(settings: Pick<BankReconciliationSettings, "stage" | "environmentStage">) {
  return stageRank[settings.environmentStage] > stageRank[settings.stage];
}

/**
 * ADR-122: the company's own bank reconciliation stage. Shown only to users with
 * settings.manage, who may also change it; every company starts OFF.
 */
export function BankReconciliationSettingsPanel({ notify }: { notify: Notice }) {
  const { t } = useI18n();
  const [settings, setSettings] = useState<BankReconciliationSettings | null>(null);
  const [stage, setStage] = useState<BankReconciliationRolloutStage>("OFF");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void api<BankReconciliationSettings>("/bank-reconciliation/settings")
      .then((loaded) => {
        setSettings(loaded);
        setStage(loaded.stage);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : loadFailed));
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!settings) return;
    setSaving(true);
    setError("");
    try {
      const saved = await api<BankReconciliationSettings>("/bank-reconciliation/settings", {
        method: "PUT",
        body: JSON.stringify({ stage, expectedVersion: settings.version }),
      });
      setSettings(saved);
      setStage(saved.stage);
      notify(t("settings.bankReconciliation.saved"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.bankReconciliation.saveError"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="settings-card currency-settings-card bank-reconciliation-settings-card" onSubmit={save}>
      <div className="card-heading">
        <div>
          <h2>{t("settings.bankReconciliation.title")}</h2>
          <p>{t("settings.bankReconciliation.description")}</p>
        </div>
      </div>
      {error && <div className="form-error" role="alert">{error === loadFailed ? t("settings.bankReconciliation.loadError") : error}</div>}
      {settings && <>
        <fieldset className="form-grid" disabled={saving}>
          <legend className="sr-only">{t("settings.bankReconciliation.legend")}</legend>
          {bankReconciliationSettingStages.map((option) => (
            <label className="check-field full setting-switch" key={option}>
              <input
                type="radio"
                name="bank-reconciliation-stage"
                value={option}
                checked={stage === option}
                onChange={() => setStage(option)}
              />
              <span>
                <strong>{t(`settings.bankReconciliation.stage.${option}`)}</strong>
                <small>{t(`settings.bankReconciliation.stageHelp.${option}`)}</small>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="settings-note">
          {t("settings.bankReconciliation.effective", { stage: t(`settings.bankReconciliation.stage.${settings.effectiveStage}`) })}
        </p>
        {environmentRaisesBankReconciliationStage(settings) && (
          <p className="settings-note">
            {t("settings.bankReconciliation.environmentNote", { stage: t(`settings.bankReconciliation.stage.${settings.environmentStage}`) })}
          </p>
        )}
        <div className="form-actions">
          <Button type="submit" disabled={saving || stage === settings.stage}>
            {saving ? t("common.saving") : t("settings.bankReconciliation.save")}
          </Button>
        </div>
      </>}
    </form>
  );
}
