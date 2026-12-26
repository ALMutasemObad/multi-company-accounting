import { useEffect, useState } from "react";
import { localizedBrand } from "../branding";
import { LanguageSwitcher, localizedCopyFor, useI18n } from "../i18n";
import { costingCopy } from "../i18n/locales/costing";
import { CostingCalculator } from "./CostingPage";
import { emptyForm, type CostingForm } from "./costing-form";
import { publicCostingPreview } from "./costing-preview";
import "./public-costing.css";

// ADR-170: the costing calculator for visitors who are not signed in. It runs
// on what the visitor types only, through the session-free preview; nothing is
// saved and no company data is read. Saving cost cards stays behind sign-in.
export const PUBLIC_COSTING_PATH = "/cost-calculator";
export const isPublicCostingLocation = (pathname: string) => /^\/cost-calculator\/?$/u.test(pathname);

export function PublicCostingPage() {
  const { dir, locale, t } = useI18n();
  const brand = localizedBrand(t);
  const base = localizedCopyFor(costingCopy, locale, "ar");
  const [form, setForm] = useState<CostingForm>(() => emptyForm(base.defaultUnit));

  useEffect(() => { document.title = `${base.title} | ${brand.shortName}`; }, [base.title, brand.shortName]);

  return <div className="public-costing" dir={dir}>
    <header className="public-costing-nav">
      <a className="public-costing-brand" href={PUBLIC_COSTING_PATH} aria-label={brand.name}><span className="brand-mark">{brand.mark}</span><strong>{brand.shortName}</strong></a>
      <div className="public-costing-actions"><LanguageSwitcher /><a className="public-costing-login" href="/#login">{base.publicSignIn}</a></div>
    </header>
    <main className="workspace-page costing-page public-costing-main">
      <h1>{base.title}</h1>
      <p className="muted">{base.publicDescription}</p>
      <CostingCalculator copy={base} notice={base.publicNotice} form={form} setForm={setForm} editing={null} setEditing={() => undefined} notify={() => undefined} canSave={false} preview={publicCostingPreview} />
      <p className="muted public-costing-hint">{base.publicSaveHint}</p>
    </main>
  </div>;
}
