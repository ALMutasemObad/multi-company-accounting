import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { useI18n } from "./i18n";
import { Button, Spinner } from "./ui";

type SalesOrderSettings = {
  blockConfirmOnShortage: boolean;
  version: number;
  updatedAt: string | null;
  updatedBy: { id: string; displayName: string } | null;
};

/** ADR-181: the company's opt-in to refusing a sales order that is short of stock. Off by default. */
export function SalesOrderShortageSettingsPanel({ notify }: { notify: (message: string, tone?: "success" | "error") => void }) {
  const { t, formatDateTime } = useI18n();
  const [settings, setSettings] = useState<SalesOrderSettings | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    let active = true;
    api<SalesOrderSettings>("/sales-order-settings")
      .then((value) => { if (active) { setSettings(value); setFailed(false); } })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [revision]);

  async function toggle() {
    if (!settings) return;
    setSaving(true);
    try {
      const saved = await api<SalesOrderSettings>("/sales-order-settings", {
        method: "PUT",
        body: JSON.stringify({ blockConfirmOnShortage: !settings.blockConfirmOnShortage, version: settings.version }),
      });
      setSettings(saved);
      notify(t(saved.blockConfirmOnShortage ? "settings.salesShortage.turnedOn" : "settings.salesShortage.turnedOff"));
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("settings.salesShortage.loadError"), "error");
      reload();
    } finally {
      setSaving(false);
    }
  }

  const on = settings?.blockConfirmOnShortage ?? false;
  return <section className="settings-card currency-settings-card sales-shortage-settings-card" aria-label={t("settings.salesShortage.title")}>
    <div className="card-heading"><div>
      <h2>{t("settings.salesShortage.title")}</h2>
      <p>{t("settings.salesShortage.description")}</p>
    </div></div>
    {failed
      ? <div className="form-error" role="alert">{t("settings.salesShortage.loadError")} <Button variant="ghost" onClick={reload}>{t("common.retry")}</Button></div>
      : !settings ? <Spinner label={t("common.loading")} />
      : <>
        <p className="settings-note">
          <span className={`status-chip ${on ? "active" : "draft"}`}>{t(on ? "settings.salesShortage.on" : "settings.salesShortage.off")}</span>
          {settings.updatedBy && settings.updatedAt && <small> {t("settings.salesShortage.lastChange", { name: settings.updatedBy.displayName, date: formatDateTime(settings.updatedAt) })}</small>}
        </p>
        <div className="form-actions">
          <Button variant={on ? "secondary" : "primary"} disabled={saving} onClick={() => void toggle()}>{t(on ? "settings.salesShortage.turnOff" : "settings.salesShortage.turnOn")}</Button>
        </div>
      </>}
  </section>;
}
