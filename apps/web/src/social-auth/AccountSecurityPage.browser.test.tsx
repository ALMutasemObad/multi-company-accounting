import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, expect as browserExpect, type Browser } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import { fileURLToPath } from "node:url";
import { localeManifestPlugin } from "../../vite.config";

const enabled = process.env.RUN_SOCIAL_ACCOUNT_BROWSER_TESTS === "true";
const locales = ["ar", "en", "ur", "hi"] as const;
const titles = {
  ar: "أمان الحساب ووسائل الدخول",
  en: "Account security and sign-in methods",
  ur: "اکاؤنٹ سیکیورٹی اور لاگ اِن طریقے",
  hi: "खाता सुरक्षा और साइन-इन तरीके",
};

describe.runIf(enabled)("social account security browser journey", () => {
  let server: ViteDevServer;
  let browser: Browser;
  let origin: string;

  beforeAll(async () => {
    server = await createServer({
      configFile: false,
      root: fileURLToPath(new URL("../..", import.meta.url)),
      cacheDir: fileURLToPath(new URL("../../node_modules/.vite/account-security", import.meta.url)),
      server: { host: "127.0.0.1", port: 0 },
      optimizeDeps: { entries: [], include: ["react", "react-dom/client", "react/jsx-runtime"] },
      esbuild: { jsx: "automatic" },
      plugins: [localeManifestPlugin(), {
        name: "social-account-security-test-harness",
        configureServer(vite) {
          vite.middlewares.use("/__social-account-security-test", async (request, response, next) => {
            if (request.url?.includes("html-proxy")) { next(); return; }
            response.setHeader("Content-Type", "text/html");
            response.end(await vite.transformIndexHtml("/__social-account-security-test", `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module">
              import React from 'react';
              import { createRoot } from 'react-dom/client';
              import { I18nProvider, loadLocale } from '/src/i18n/index.ts';
              import { AccountSecurityPage } from '/src/social-auth/AccountSecurityPage.tsx';
              import '/src/styles.css';
              const locale = new URLSearchParams(location.search).get('locale') || 'en';
              await Promise.all(['ar', 'en', 'ur', 'hi'].map(loadLocale));
              createRoot(document.getElementById('root')).render(React.createElement(I18nProvider, {initialLocale: locale}, React.createElement(AccountSecurityPage, {notify: (message, tone) => {document.body.dataset.notice = message; document.body.dataset.tone = tone || 'success'}})));
            </script></body></html>`));
          });
        },
      }],
    });
    await server.listen();
    const address = server.httpServer!.address();
    if (!address || typeof address === "string") throw new Error("Missing browser test server");
    origin = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({ headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await server?.close();
  }, 30_000);

  for (const locale of locales) {
    it(`renders configured providers only in ${locale} with the correct direction`, async () => {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.route("**/api/v1/auth/mfa", (route) => route.fulfill({ json: { available: true, enabled: false, pendingSetup: false, recoveryCodesRemaining: 0 } }));
      await page.route("**/api/v1/auth/social/accounts", (route) => route.fulfill({ json: {
        data: [{ provider: "GOOGLE", status: "LINKED", linkedAt: "2026-09-06T12:00:00.000Z" }],
        recentAuthenticationRequired: false,
      } }));
      await page.goto(`${origin}/__social-account-security-test?locale=${locale}`);
      await browserExpect(page.getByRole("heading", { name: titles[locale] })).toBeVisible();
      await browserExpect(page.getByRole("heading", { name: "Google" })).toBeVisible();
      await browserExpect(page.getByRole("heading", { name: "Apple" })).toHaveCount(0);
      await browserExpect(page.locator("section.social-account-security")).toHaveAttribute("dir", locale === "ar" || locale === "ur" ? "rtl" : "ltr");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.close();
    }, 60_000);
  }

  it("requires explicit confirmation and refreshes after unlink", async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
    let linked = true;
    let deletes = 0;
    await page.route("**/api/v1/auth/mfa", (route) => route.fulfill({ json: { available: false, enabled: false, pendingSetup: false, recoveryCodesRemaining: 0 } }));
    await page.route("**/api/v1/auth/social/accounts/*", (route) => {
      linked = false; deletes += 1;
      return route.fulfill({ status: 204, body: "" });
    });
    await page.route("**/api/v1/auth/social/accounts", (route) => {
      return route.fulfill({ headers: { "cache-control": "no-store" }, json: {
        data: [{ provider: "GOOGLE", status: linked ? "LINKED" : "NOT_LINKED", linkedAt: linked ? "2026-09-06T12:00:00.000Z" : null }],
        recentAuthenticationRequired: false,
      } });
    });
    await page.goto(`${origin}/__social-account-security-test?locale=en`);
    const unlink = page.getByRole("button", { name: "Disconnect" });
    await browserExpect(unlink).toBeDisabled();
    await page.getByRole("checkbox").check();
    await unlink.click();
    await browserExpect(page.getByRole("button", { name: "Connect provider" })).toBeVisible();
    expect(deletes).toBe(1);
    await browserExpect(page.locator("body")).toHaveAttribute("data-tone", "success");
    await page.close();
  }, 60_000);

  it("sets up the authenticator app and shows the recovery codes once", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    let enabled = false;
    const confirmed: string[] = [];
    await page.route("**/api/v1/auth/social/accounts", (route) => route.fulfill({ json: { data: [], recentAuthenticationRequired: false } }));
    await page.route("**/api/v1/auth/mfa", (route) => route.fulfill({ headers: { "cache-control": "no-store" }, json: { available: true, enabled, pendingSetup: false, recoveryCodesRemaining: enabled ? 10 : 0 } }));
    await page.route("**/api/v1/auth/mfa/totp/setup", (route) => route.fulfill({ json: { secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/MCAP:user%40example.test?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP" } }));
    await page.route("**/api/v1/auth/mfa/totp/confirm", (route) => {
      confirmed.push(JSON.parse(route.request().postData() ?? "{}").code);
      enabled = true;
      return route.fulfill({ json: { recoveryCodes: Array.from({ length: 10 }, (_, index) => `abcde-fgh${String(index).padStart(2, "2")}`.slice(0, 11)) } });
    });
    await page.goto(`${origin}/__social-account-security-test?locale=ar`);
    await page.getByRole("button", { name: "ابدأ الإعداد" }).click();
    await browserExpect(page.getByText("JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP")).toBeVisible();
    await page.getByLabel("الرمز من التطبيق").fill("123456");
    await page.getByRole("button", { name: "تأكيد وتفعيل" }).click();
    await browserExpect(page.getByRole("heading", { name: "احفظ رموز الاسترداد الآن" })).toBeVisible();
    await browserExpect(page.locator(".two-factor-codes li")).toHaveCount(10);
    expect(confirmed).toEqual(["123456"]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole("button", { name: "حفظتها" }).click();
    await browserExpect(page.getByText("رموز الاسترداد المتبقية: 10")).toBeVisible();
    await page.close();
  }, 60_000);
});
