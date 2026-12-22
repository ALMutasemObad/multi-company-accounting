import { useEffect, useRef, useState } from "react";
import { idempotencyKey } from "./api";
import { useI18n } from "./i18n";
import type { PosRequest } from "./pos-scope-transport";

type Settings = { requireOpenShift: boolean; version: number };

// ADR-105: the company policy that cash sales and returns need an open shift.
export function PosShiftPolicy({ request, notify }: { request: PosRequest; notify: (message: string) => void }) {
  const { t } = useI18n();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const attempt = useRef<{ body: string; key: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    request<Settings>("/pos/settings", { signal: controller.signal, timeoutMs: 10_000 })
      .then((value) => { if (!controller.signal.aborted) setSettings(value); })
      .catch(() => { if (!controller.signal.aborted) setError(t("pos.loadError")); });
    return () => controller.abort();
  }, [request, reload, t]);

  async function save(requireOpenShift: boolean) {
    if (!settings) return;
    const body = JSON.stringify({ requireOpenShift, version: settings.version });
    // A retry of the same change keeps its key.
    if (attempt.current?.body !== body) attempt.current = { body, key: idempotencyKey("pos-settings", crypto.randomUUID()) };
    setBusy(true); setError("");
    try {
      setSettings(await request<Settings>("/pos/settings", { method: "PUT", body, idempotencyKey: attempt.current.key, timeoutMs: 20_000 }));
      attempt.current = null;
      notify(t("posShift.policySaved"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("posShift.error"));
      // Another supervisor may have changed it; show the stored value again.
      setReload((value) => value + 1);
    } finally {
      setBusy(false);
    }
  }

  return <div className="pos-shift-policy">
    {error && <div className="form-error" role="alert">{error}</div>}
    <label className="check-field"><input type="checkbox" checked={settings?.requireOpenShift ?? false} disabled={busy || !settings}
      onChange={(event) => void save(event.target.checked)} /><span>{t("posShift.policy")}</span></label>
    <p>{t("posShift.policyHint")}</p>
  </div>;
}
