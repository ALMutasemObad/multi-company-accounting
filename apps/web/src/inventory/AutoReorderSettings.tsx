import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useAuthorization } from "../authorization-context";
import { activeIntlLocale, translate as t } from "../i18n";
import { Button, Spinner } from "../ui";

type AutoReorderSettingsValue = {
  enabled: boolean;
  version: number;
  updatedAt: string | null;
  updatedBy: { id: string; displayName: string } | null;
};

/**
 * ADR-123: the company's opt-in to automatic reorder. While it is on, the system keeps
 * one draft purchase request per warehouse with the items that reach their minimum.
 * Changing it needs both the reorder-level and the purchase-request permissions.
 */
export function AutoReorderSettings({ notify }: { notify: (message: string, tone?: "success" | "error") => void }) {
  const { permissionSet } = useAuthorization();
  const canChange = permissionSet.has("inventory_catalog.manage") && permissionSet.has("purchase_requests.manage");
  const [settings, setSettings] = useState<AutoReorderSettingsValue | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    api<AutoReorderSettingsValue>("/inventory-auto-reorder-settings")
      .then((value) => { if (active) { setSettings(value); setFailed(false); } })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [revision]);
  const retry = useCallback(() => setRevision((value) => value + 1), []);

  const toggle = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      const saved = await api<AutoReorderSettingsValue>("/inventory-auto-reorder-settings", {
        method: "PUT",
        body: JSON.stringify({ enabled: !settings.enabled, version: settings.version }),
      });
      setSettings(saved);
      notify(t(saved.enabled ? "autoReorder.turnedOn" : "autoReorder.turnedOff"));
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : t("autoReorder.loadError"), "error");
      retry();
    } finally {
      setSaving(false);
    }
  };

  return <section className="auto-reorder-settings" aria-label={t("autoReorder.title")}>
    <div className="subsection-heading">
      <div>
        <h3>{t("autoReorder.title")}</h3>
        <p>{t("autoReorder.description")}</p>
      </div>
      {settings && canChange && <div className="inline-actions">
        <Button variant={settings.enabled ? "secondary" : "primary"} onClick={() => void toggle()} disabled={saving}>
          {t(settings.enabled ? "autoReorder.turnOff" : "autoReorder.turnOn")}
        </Button>
      </div>}
    </div>
    {failed
      ? <div className="form-error" role="alert">{t("autoReorder.loadError")} <Button variant="ghost" onClick={retry}>{t("common.retry")}</Button></div>
      : !settings
        ? <Spinner label={t("common.loading")} />
        : <p>
          <span className={`status-chip ${settings.enabled ? "active" : "draft"}`}>{t(settings.enabled ? "autoReorder.on" : "autoReorder.off")}</span>
          {settings.updatedBy && settings.updatedAt && <small> {t("autoReorder.lastChange", {
            name: settings.updatedBy.displayName,
            date: new Date(settings.updatedAt).toLocaleString(activeIntlLocale()),
          })}</small>}
          {!canChange && <small> {t("autoReorder.needsPermissions")}</small>}
        </p>}
  </section>;
}
