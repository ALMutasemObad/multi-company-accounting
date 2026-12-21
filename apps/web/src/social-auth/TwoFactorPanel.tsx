import { useEffect, useState, type FormEvent } from "react";
import {
  ApiError,
  confirmTotpSetup,
  disableTotp,
  mfaStatus,
  regenerateRecoveryCodes,
  startTotpSetup,
  type MfaStatus,
} from "../api";
import { useI18n } from "../i18n";
import { assertRequestActive } from "../request-scope";
import { Button, Spinner } from "../ui";

type Notify = (message: string, tone?: "success" | "error") => void;
type Busy = "setup" | "confirm" | "regenerate" | "disable" | null;

/** Groups a base32 secret in fours so it is easier to type into an app. */
export function groupedSecret(secret: string) {
  return secret.match(/.{1,4}/g)?.join(" ") ?? secret;
}

/** ADR-073: authenticator-app setup, recovery codes, and turning it off. */
export function TwoFactorPanel({ notify }: { notify: Notify }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<Busy>(null);

  const failure = (error: unknown) => {
    if (error instanceof ApiError && error.code === "INVALID_MFA_CODE") notify(t("twoFactor.invalidCode"), "error");
    else if (error instanceof ApiError && error.code === "MFA_UNAVAILABLE") notify(t("twoFactor.unavailable"), "error");
    else notify(error instanceof Error ? error.message : t("twoFactor.failed"), "error");
  };

  async function refresh(signal?: AbortSignal) {
    const result = await mfaStatus({ signal });
    assertRequestActive(signal);
    setStatus(result);
  }

  useEffect(() => {
    const controller = new AbortController();
    mfaStatus({ signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setStatus(result); })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) notify(error instanceof Error ? error.message : t("twoFactor.failed"), "error");
      });
    return () => controller.abort();
  }, [notify, t]);

  async function run(kind: Exclude<Busy, null>, work: () => Promise<void>) {
    setBusy(kind);
    try { await work(); }
    catch (error) { failure(error); }
    finally { setBusy(null); }
  }

  const codeFrom = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const code = String(new FormData(form).get("code") ?? "");
    form.reset();
    return code;
  };

  if (!status) return <article className="social-account-card two-factor-card"><Spinner label={t("twoFactor.loading")} /></article>;

  if (recoveryCodes) {
    return (
      <article className="social-account-card two-factor-card">
        <h2>{t("twoFactor.recoveryTitle")}</h2>
        <p>{t("twoFactor.recoveryDescription")}</p>
        <ol className="two-factor-codes" dir="ltr">{recoveryCodes.map((code) => <li key={code}><code>{code}</code></li>)}</ol>
        <Button type="button" onClick={() => setRecoveryCodes(null)}>{t("twoFactor.recoverySaved")}</Button>
      </article>
    );
  }

  return (
    <article className="social-account-card two-factor-card">
      <div>
        <h2>{t("twoFactor.title")}</h2>
        <p>{status.enabled ? t("twoFactor.enabled") : t("twoFactor.disabled")}</p>
        {status.enabled && <p>{t("twoFactor.remaining", { count: status.recoveryCodesRemaining })}</p>}
      </div>
      {!status.available && !status.enabled && <p role="status">{t("twoFactor.unavailable")}</p>}
      {status.available && !status.enabled && !setup && (
        <Button type="button" disabled={busy !== null} onClick={() => void run("setup", async () => setSetup(await startTotpSetup()))}>
          {busy === "setup" ? t("twoFactor.working") : t("twoFactor.start")}
        </Button>
      )}
      {!status.enabled && setup && (
        <form className="two-factor-form" onSubmit={(event) => {
          const code = codeFrom(event);
          void run("confirm", async () => {
            const result = await confirmTotpSetup(code);
            setSetup(null);
            setRecoveryCodes(result.recoveryCodes);
            await refresh();
            notify(t("twoFactor.turnedOn"));
          });
        }}>
          <p>{t("twoFactor.setupStep")}</p>
          <p className="two-factor-secret" dir="ltr"><code>{groupedSecret(setup.secret)}</code></p>
          <a href={setup.otpauthUri}>{t("twoFactor.openApp")}</a>
          <label><span>{t("twoFactor.code")}</span><input name="code" type="text" inputMode="numeric" dir="ltr" autoComplete="one-time-code" required minLength={6} maxLength={7} disabled={busy !== null} /></label>
          <Button type="submit" disabled={busy !== null}>{busy === "confirm" ? t("twoFactor.working") : t("twoFactor.confirm")}</Button>
        </form>
      )}
      {status.enabled && (
        <form className="two-factor-form" onSubmit={(event) => {
          const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
          const code = codeFrom(event);
          if (action === "disable") {
            void run("disable", async () => { await disableTotp(code); await refresh(); notify(t("twoFactor.turnedOff")); });
          } else {
            void run("regenerate", async () => { setRecoveryCodes((await regenerateRecoveryCodes(code)).recoveryCodes); await refresh(); });
          }
        }}>
          <label><span>{t("twoFactor.codeOrRecovery")}</span><input name="code" type="text" dir="ltr" autoComplete="one-time-code" required minLength={6} maxLength={20} disabled={busy !== null} /></label>
          <div className="two-factor-actions">
            <Button type="submit" variant="secondary" value="regenerate" disabled={busy !== null}>{busy === "regenerate" ? t("twoFactor.working") : t("twoFactor.regenerate")}</Button>
            <Button type="submit" variant="danger" value="disable" disabled={busy !== null}>{busy === "disable" ? t("twoFactor.working") : t("twoFactor.turnOff")}</Button>
          </div>
        </form>
      )}
    </article>
  );
}
