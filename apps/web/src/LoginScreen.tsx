import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, login, loginSecondFactor, socialAuthProviders, startSocialSignIn, type SocialAuthProviders } from "./api";
import type { CurrentAuthorization } from "./types";
import { AUTH_TIMEOUT_MS, uncertainAuthResult } from "./auth-resilience";
import { AuthFeedback } from "./AuthFeedback";
import { localizedBrand } from "./branding";
import { LanguageSwitcher, useI18n } from "./i18n";
import { assertRequestActive, withinRequest } from "./request-scope";
import { Button } from "./ui";
import { useAuthAction } from "./use-auth-action";
import "./social-auth/social-auth.css";

export function LoginScreen({ onLoggedIn, onRegister, onForgotPassword, sessionExpired = false }: {
  sessionExpired?: boolean;
  onLoggedIn: (signal: AbortSignal) => Promise<void>;
  onRegister: () => void;
  onForgotPassword: () => void;
}) {
  const { dir, t } = useI18n();
  const brand = localizedBrand(t);
  const action = useAuthAction();
  const [sessionReady, setSessionReady] = useState(false);
  const [sessionFound, setSessionFound] = useState(false);
  const [socialProviders, setSocialProviders] = useState<SocialAuthProviders>({ google: false, apple: false });
  // The provider result is read once and then removed from the address, so
  // coming back to this screen (or a reload) never shows it again.
  const [socialResult] = useState(() => new URLSearchParams(location.search).get('social'));
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (!params.has('social')) return;
    params.delete('social');
    history.replaceState(history.state, '', `${location.pathname}${params.size ? `?${params}` : ''}${location.hash}`);
  }, []);
  // ADR-073: the password (or provider) was accepted and a code is still due.
  const [secondFactor, setSecondFactor] = useState(socialResult === 'mfa_required');
  useEffect(() => { const controller = new AbortController(); void socialAuthProviders({ signal: controller.signal }).then(setSocialProviders).catch(() => setSocialProviders({ google: false, apple: false })); return () => controller.abort(); }, []);
  const onError = (cause: unknown) => {
    if (cause instanceof ApiError && cause.status === 401) {
      setSessionReady(false);
      // An expired or burned code step starts again from the password.
      if (cause.code !== "INVALID_MFA_CODE" && cause.code !== "MFA_REQUIRED") setSecondFactor(false);
    }
  };
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setSessionFound(false);
    const data = new FormData(form);
    void action.run(async (signal) => {
      const passwordField = form.elements.namedItem("password");
      try {
        await login(String(data.get("email")), String(data.get("password")), { signal, timeoutMs: AUTH_TIMEOUT_MS });
      } catch (cause) {
        if (!(cause instanceof ApiError && cause.code === "MFA_REQUIRED")) throw cause;
        if (passwordField instanceof HTMLInputElement) passwordField.value = "";
        setSecondFactor(true);
        return;
      }
      assertRequestActive(signal);
      // Never store credentials for shell recovery or replay them on a read failure.
      if (passwordField instanceof HTMLInputElement) passwordField.value = "";
      setSessionReady(true);
      await withinRequest(onLoggedIn, { signal, timeoutMs: AUTH_TIMEOUT_MS });
    }, { timeoutMs: AUTH_TIMEOUT_MS * 2, onError });
  }
  function submitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const code = String(new FormData(form).get("code") ?? "");
    void action.run(async (signal) => {
      await loginSecondFactor(code, { signal, timeoutMs: AUTH_TIMEOUT_MS });
      assertRequestActive(signal);
      const codeField = form.elements.namedItem("code");
      if (codeField instanceof HTMLInputElement) codeField.value = "";
      setSecondFactor(false);
      setSessionReady(true);
      await withinRequest(onLoggedIn, { signal, timeoutMs: AUTH_TIMEOUT_MS });
    }, { timeoutMs: AUTH_TIMEOUT_MS * 2, onError });
  }
  function continueWorkspace() {
    if (sessionReady) void action.run(onLoggedIn, { onError });
    else void action.run((signal) => api<CurrentAuthorization>("/auth/me", { signal }), {
      onSuccess: () => setSessionFound(true), onError,
    });
  }
  function socialSignIn(provider: 'google' | 'apple') {
    void action.run(async (signal) => {
      const result = await startSocialSignIn(provider, { signal, timeoutMs: AUTH_TIMEOUT_MS });
      assertRequestActive(signal);
      location.assign(result.authorizationUrl);
    }, { timeoutMs: AUTH_TIMEOUT_MS, onError });
  }
  return (
    <main className="auth-layout auth-resilient" dir={dir}>
      <div className="auth-language"><LanguageSwitcher /></div>
      <section className="auth-story">
        <div className="auth-brand"><div className="brand-mark">{brand.mark}</div><span>{brand.name}</span></div>
        <div><h1>{t("login.headlineFirst")}<br />{t("login.headlineSecond")}</h1><p>{t("login.storyDescription")}</p></div>
      </section>
      <section className="auth-panel">
        {secondFactor && !sessionReady ? <form className="login-card" onSubmit={submitCode}>
          <div className="mobile-auth-brand"><div className="brand-mark">{brand.mark}</div><strong>{brand.shortName}</strong></div>
          <h2>{t("login.mfaTitle")}</h2>
          <p>{t("login.mfaDescription")}</p>
          <AuthFeedback {...action} hint={uncertainAuthResult(action.error) ? "authResilience.loginUncertain" : undefined} />
          <label><span>{t("login.mfaCode")}</span><input name="code" type="text" inputMode="text" dir="ltr" autoComplete="one-time-code" autoFocus required minLength={6} maxLength={20} disabled={action.busy} /></label>
          <p>{t("login.mfaRecoveryHint")}</p>
          <Button type="submit" disabled={action.busy}>{action.busy ? t("login.checking") : t("login.mfaSubmit")}</Button>
          <button className="auth-text-link" type="button" disabled={action.busy} onClick={() => setSecondFactor(false)}>{t("login.mfaBack")}</button>
        </form> : <form className="login-card" onSubmit={submit}>
          <div className="mobile-auth-brand"><div className="brand-mark">{brand.mark}</div><strong>{brand.shortName}</strong></div>
          <h2>{t("login.title")}</h2>
          <p>{t("login.description")}</p>
          {sessionExpired && <p role="alert">{t("authResilience.sessionExpired")}</p>}
          {socialResult && socialResult !== 'mfa_required' && <p role="alert">{t(socialResult === 'success' || socialResult === 'linked' ? "authResilience.socialSessionLost" : socialResult === 'account_proof_required' ? "authResilience.socialAccountProof" : socialResult === 'registration_closed' ? "authResilience.socialNotRegistered" : socialResult === 'contact_verification_required' ? "authResilience.socialEmailUnverified" : socialResult === 'cancelled' ? "authResilience.socialCancelled" : "authResilience.socialError")}</p>}
          {sessionReady && <p role="status">{t(action.busy ? "authResilience.workspace" : "authResilience.workspaceHint")}</p>}
          {sessionFound && <p role="status">{t("authResilience.sessionFound")}</p>}
          <AuthFeedback {...action} hint={uncertainAuthResult(action.error) ? (sessionReady ? "authResilience.workspaceHint" : "authResilience.loginUncertain") : undefined} />
          {!sessionReady && <>
            <label><span>{t("login.email")}</span><input name="email" type="email" dir="ltr" autoComplete="username" required disabled={action.busy} /></label>
            <label><span>{t("login.password")}</span><input name="password" type="password" dir="ltr" autoComplete="current-password" required disabled={action.busy} /></label>
            <Button type="submit" disabled={action.busy}>{action.busy ? t("login.checking") : t("login.submit")}</Button>
            {(socialProviders.google || socialProviders.apple) && <div className="social-auth-actions" aria-label={t("authResilience.socialOptions")}>
              {socialProviders.google && <Button type="button" variant="secondary" disabled={action.busy} onClick={() => socialSignIn('google')}>{t("authResilience.continueGoogle")}</Button>}
              {socialProviders.apple && <Button type="button" variant="secondary" disabled={action.busy} onClick={() => socialSignIn('apple')}>{t("authResilience.continueApple")}</Button>}
            </div>}
          </>}
          {(sessionReady || uncertainAuthResult(action.error)) && <div className="auth-recovery">
            <Button type="button" variant="secondary" disabled={action.busy} onClick={continueWorkspace}>{t(sessionReady ? "authResilience.continueWorkspace" : "authResilience.checkSession")}</Button>
          </div>}
          <button className="auth-text-link" type="button" onClick={onForgotPassword}>{t("login.forgotPassword")}</button>
          <button className="auth-text-link" type="button" onClick={onRegister}>{t("login.createAccount")}</button>
          <a className="auth-text-link" href="/plans">{t("publicPlans.viewPage")}</a>
        </form>}
      </section>
    </main>
  );
}
