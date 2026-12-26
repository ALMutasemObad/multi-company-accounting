import { Button } from "../ui";
import type { ProfessionalAccessActions } from "./professional-access-actions";
import type { ProfessionalProjectsData } from "./use-professional-projects-data";

type ProfessionalAccessSectionProps = Pick<ProfessionalProjectsData,
  "access" | "accessUnavailable" | "detail" | "people" | "t" | "working">
  & Pick<ProfessionalAccessActions, "grantProjectAccess" | "revokeProjectAccess" | "updateAccessMode">;

export function ProfessionalAccessSection(props: ProfessionalAccessSectionProps) {
  const {
    access, accessUnavailable, detail, people, t, working, grantProjectAccess, revokeProjectAccess,
    updateAccessMode,
  } = props;
  return <>
    {detail && !accessUnavailable && access && <article className="panel professional-access-panel">
      <header><div><h2>{t("professional.accessTitle")}</h2><p>{t("professional.accessDescription")}</p></div><span className={`status-chip ${access.accessMode.toLowerCase()}`}>{t(`professional.accessMode.${access.accessMode}`)}</span></header>
      <div className="professional-access-grid">
        <section>
          <h3>{t("professional.accessPolicy")}</h3>
          <form key={`access-${access.accessVersion}`} className="professional-access-form" onSubmit={updateAccessMode}>
            <label><span>{t("professional.accessMode")}</span><select name="accessMode" defaultValue={access.accessMode}><option value="COMPANY">{t("professional.accessMode.COMPANY")}</option><option value="RESTRICTED">{t("professional.accessMode.RESTRICTED")}</option></select></label>
            <label><span>{t("professional.changeReason")}</span><input name="reason" minLength={3} maxLength={500} required /></label>
            <Button type="submit" disabled={working}>{t("professional.saveAccess")}</Button>
          </form>
        </section>
        <section>
          <h3>{t("professional.explicitGrant")}</h3>
          <form className="professional-access-form" onSubmit={grantProjectAccess}>
            <label><span>{t("professional.person")}</span><select name="userId" required defaultValue=""><option value="" />{people.map((person) => <option key={person.id} value={person.id}>{person.displayName}</option>)}</select></label>
            <label><span>{t("professional.grantReason")}</span><input name="reason" minLength={3} maxLength={500} required /></label>
            <Button type="submit" icon="plus" disabled={working}>{t("professional.grantAccess")}</Button>
          </form>
        </section>
      </div>
      {access.grants.length === 0 ? <p className="muted professional-access-empty">{t("professional.noAccessGrants")}</p> : <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("professional.person")}</th><th>{t("professional.grantReason")}</th><th>{t("professional.statusLabel")}</th><th>{t("professional.actions")}</th></tr></thead><tbody>{access.grants.map((grant) => <tr key={grant.id}><td>{grant.user.displayName}<small>{grant.grantedAt.slice(0, 10)}</small></td><td>{grant.grantReason}{grant.revocationReason && <small>{grant.revocationReason}</small>}</td><td><span className={`status-chip ${grant.isActive ? "active" : "ended"}`}>{grant.isActive ? t("professional.grantActive") : t("professional.grantRevoked")}</span></td><td>{grant.isActive ? <Button variant="ghost" disabled={working} onClick={() => void revokeProjectAccess(grant)}>{t("professional.revokeAccess")}</Button> : <span className="muted">{grant.revokedAt?.slice(0, 10)}</span>}</td></tr>)}</tbody></table></div>}
    </article>}
  </>;
}
