import { type FormEvent, useCallback, useRef, useState } from "react";
import { useActionDialog } from "../ActionDialog";
import { api, downloadFile, idempotencyKey } from "../api";
import { localizedReferenceName, useI18n } from "../i18n";
import { arHrLeave, enHrLeave, hiHrLeave, urHrLeave, type HrLeaveCopyKey } from "../i18n/locales/hr-leave";
import type {
  Employee,
  HrLeaveBalance,
  HrLeaveBalanceMovement,
  HrLeaveSettings,
  HrLeaveType,
  ListResponse,
} from "../types";
import { Button, Modal, Spinner } from "../ui";
import { HrHolidays } from "./HrHolidays";
import { HrLeaveYearClosing } from "./HrLeaveYearClosing";

type Notice = (message: string, tone?: "success" | "error") => void;

const copyByLocale: Record<string, Record<HrLeaveCopyKey, string>> = {
  ar: arHrLeave,
  en: enHrLeave,
  hi: hiHrLeave,
  ur: urHrLeave,
};

const numberField = (data: FormData, name: string) => {
  const raw = String(data.get(name) ?? "").trim();
  return raw === "" ? null : Number(raw);
};

/**
 * ADR-050 foundation panel: leave types with policy settings, per-company
 * leave settings, balances with their movement ledger, grants and manual
 * adjustments. Requests live in LeaveRequestsPage.
 */
export function HrLeavePanel({ notify, canManage, canViewEmployees }: {
  notify: Notice;
  canManage: boolean;
  canViewEmployees: boolean;
}) {
  const { dialog: actionDialog, ask: askAction } = useActionDialog();
  const { formatNumber, locale, t } = useI18n();
  const copy = copyByLocale[locale] ?? arHrLeave;
  const [types, setTypes] = useState<HrLeaveType[]>([]);
  const [settings, setSettings] = useState<HrLeaveSettings | null>(null);
  const [balances, setBalances] = useState<HrLeaveBalance[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [leaveYear, setLeaveYear] = useState(() => new Date().getFullYear());
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [typeModal, setTypeModal] = useState<HrLeaveType | "new" | null>(null);
  const [closingYear, setClosingYear] = useState<number | null>(null);
  const [adjusting, setAdjusting] = useState<HrLeaveBalance | null>(null);
  const [movements, setMovements] = useState<Record<string, HrLeaveBalanceMovement[]>>({});

  const startedRef = useRef(false);
  const load = useCallback(async (year: number) => {
    try {
      const [typeResult, settingsResult, balanceResult] = await Promise.all([
        api<{ data: HrLeaveType[] }>("/hr/leave/types"),
        api<{ settings: HrLeaveSettings }>("/hr/leave/settings"),
        api<{ data: HrLeaveBalance[] }>(`/hr/leave/balances?leaveYear=${year}`),
      ]);
      setError("");
      setTypes(typeResult.data);
      setSettings(settingsResult.settings);
      setBalances(balanceResult.data);
      if (canViewEmployees) {
        const employeeResult = await api<ListResponse<Employee>>("/hr/employees?page=1&pageSize=100");
        setEmployees(employeeResult.data.filter((employee) => employee.status !== "TERMINATED"));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy["hrLeave.loadError"]);
    } finally {
      setLoading(false);
    }
  }, [canViewEmployees, copy]);

  async function run(work: () => Promise<void>, success: string, failure: string) {
    setWorking(true);
    try {
      await work();
      notify(success);
      await load(leaveYear);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : failure, "error");
    } finally {
      setWorking(false);
    }
  }

  async function download() {
    try {
      await downloadFile(`/hr/leave/balances.xlsx?leaveYear=${leaveYear}`, `leave-balances-${leaveYear}.xlsx`);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy["hrLeave.loadError"], "error");
    }
  }

  function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const weekendDays = [0, 1, 2, 3, 4, 5, 6].filter((day) => data.get(`weekend-${day}`) === "on");
    void run(async () => {
      await api("/hr/leave/settings", {
        method: "PATCH",
        body: JSON.stringify({ leaveYearStartMonth: Number(data.get("leaveYearStartMonth")), weekendDays }),
      });
    }, copy["hrLeave.settingsSaved"], copy["hrLeave.loadError"]);
  }

  function saveType(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const body = {
      nameAr: String(data.get("nameAr") ?? "").trim(),
      nameEn: String(data.get("nameEn") ?? "").trim() || null,
      countMode: String(data.get("countMode") ?? "WORKING_DAYS"),
      annualEntitlementDays: numberField(data, "annualEntitlementDays") ?? 21,
      longServiceEntitlementDays: numberField(data, "longServiceEntitlementDays") ?? 30,
      longServiceYears: numberField(data, "longServiceYears") ?? 5,
      carryOverCapDays: numberField(data, "carryOverCapDays"),
      allowNegativeBalance: data.get("allowNegativeBalance") === "on",
      negativeBalanceLimitDays: numberField(data, "negativeBalanceLimitDays") ?? 0,
      allowHalfDay: data.get("allowHalfDay") === "on",
      setsOnLeaveStatus: data.get("setsOnLeaveStatus") === "on",
      deductsBalance: data.get("deductsBalance") === "on",
    };
    const editing = typeModal !== "new" ? typeModal : null;
    void run(async () => {
      if (editing) {
        await api(`/hr/leave/types/${editing.id}`, {
          method: "PATCH",
          body: JSON.stringify({ ...body, version: editing.version }),
        });
      } else {
        await api("/hr/leave/types", {
          method: "POST",
          idempotencyKey: idempotencyKey("hr-leave-type", crypto.randomUUID()),
          body: JSON.stringify(body),
        });
      }
      setTypeModal(null);
    }, copy["hrLeave.typeSaved"], copy["hrLeave.typeError"]);
  }

  async function deactivateType(type: HrLeaveType) {
    const answer = await askAction({
      title: t("peopleAdminAction.deactivate.title", { value1: localizedReferenceName(type) }),
      message: t("peopleAdminAction.deactivate.message"),
      confirmLabel: t("peopleAdminAction.deactivate.confirm"),
      danger: true,
      reason: { label: t("actionDialog.reason") },
    });
    if (!answer) return;
    const reason = answer.reason;
    void run(async () => {
      await api(`/hr/leave/types/${type.id}`, {
        method: "PATCH",
        body: JSON.stringify({ version: type.version, isActive: false, reason }),
      });
    }, copy["hrLeave.typeSaved"], copy["hrLeave.typeError"]);
  }

  function grant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(async () => {
      await api("/hr/leave/grants", {
        method: "POST",
        idempotencyKey: idempotencyKey("hr-leave-grant", crypto.randomUUID()),
        body: JSON.stringify({
          employeeId: String(data.get("employeeId") ?? ""),
          leaveTypeId: String(data.get("leaveTypeId") ?? ""),
          leaveYear: Number(data.get("leaveYear")),
        }),
      });
    }, copy["hrLeave.granted"], copy["hrLeave.grantError"]);
  }

  function adjust(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!adjusting) return;
    const data = new FormData(event.currentTarget);
    const balance = adjusting;
    void run(async () => {
      await api(`/hr/leave/balances/${balance.id}/adjustments`, {
        method: "POST",
        idempotencyKey: idempotencyKey("hr-leave-adjust", crypto.randomUUID()),
        body: JSON.stringify({
          amountDays: Number(data.get("amountDays")),
          reason: String(data.get("reason") ?? "").trim(),
          version: balance.version,
        }),
      });
      setAdjusting(null);
      setMovements((current) => {
        const next = { ...current };
        delete next[balance.id];
        return next;
      });
    }, copy["hrLeave.adjusted"], copy["hrLeave.adjustError"]);
  }

  async function toggleMovements(balance: HrLeaveBalance) {
    if (movements[balance.id]) {
      setMovements((current) => {
        const next = { ...current };
        delete next[balance.id];
        return next;
      });
      return;
    }
    try {
      const result = await api<{ data: HrLeaveBalanceMovement[] }>(`/hr/leave/balances/${balance.id}/movements`);
      setMovements((current) => ({ ...current, [balance.id]: result.data }));
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy["hrLeave.loadError"], "error");
    }
  }

  const startLoad = (node: HTMLDivElement | null) => {
    if (node && !startedRef.current) {
      startedRef.current = true;
      void load(leaveYear);
    }
  };
  if (loading) return <div ref={startLoad}><Spinner label={copy["hrLeave.loading"]} /></div>;
  if (error) {
    return <div className="error-panel" role="alert"><p>{error}</p><Button variant="secondary" onClick={() => void load(leaveYear)}>{copy["hrLeave.loadError"]}</Button></div>;
  }

  const activeTypes = types.filter((type) => type.isActive && type.deductsBalance);
  const editingType = typeModal !== "new" ? typeModal : null;

  return <div className="hr-leave-panel" ref={startLoad}>
    <div className="hr-structure-grid">
      <article className="panel hr-structure-panel">
        <header><div><h2>{copy["hrLeave.types"]}</h2><p>{copy["hrLeave.description"]}</p></div>
          {canManage && <Button icon="plus" disabled={working} onClick={() => setTypeModal("new")}>{copy["hrLeave.addType"]}</Button>}
        </header>
        {types.length === 0 ? <p className="muted">{copy["hrLeave.noTypes"]}</p> : <ul className="hr-reference-list">
          {types.map((type) => <li key={type.id}>
            <div>
              <strong>{localizedReferenceName(type)}</strong>
              <span dir="ltr">{type.code}</span>
              <span>{copy[`hrLeave.countMode.${type.countMode}`]} · {formatNumber(type.annualEntitlementDays)}/{formatNumber(type.longServiceEntitlementDays)} {copy["hrLeave.days"]}</span>
              {type.statutoryWarnings.includes("BELOW_ARTICLE_109_ANNUAL") && <span role="alert">{copy["hrLeave.warningAnnual"]}</span>}
              {type.statutoryWarnings.includes("BELOW_ARTICLE_109_LONG_SERVICE") && <span role="alert">{copy["hrLeave.warningLongService"]}</span>}
            </div>
            <div>
              <span className={`status-chip ${type.isActive ? "active" : "inactive"}`}>{type.isActive ? copy["hrLeave.active"] : copy["hrLeave.inactive"]}</span>
              {canManage && <Button variant="ghost" disabled={working} onClick={() => setTypeModal(type)}>{copy["hrLeave.editType"]}</Button>}
              {canManage && type.isActive && <Button variant="ghost" disabled={working} onClick={() => void deactivateType(type)}>{copy["hrLeave.deactivate"]}</Button>}
            </div>
          </li>)}
        </ul>}
      </article>

      <article className="panel hr-structure-panel">
        <header><div><h2>{copy["hrLeave.settings"]}</h2><p>{copy["hrLeave.settingsDescription"]}</p></div></header>
        {settings && <form className="compact-form" onSubmit={saveSettings}>
          <label><span>{copy["hrLeave.yearStartMonth"]}</span>
            <select name="leaveYearStartMonth" defaultValue={settings.leaveYearStartMonth} disabled={!canManage}>
              {Array.from({ length: 12 }, (_, index) => index + 1).map((month) => <option key={month} value={month}>{formatNumber(month)}</option>)}
            </select>
          </label>
          <fieldset>
            <legend>{copy["hrLeave.weekendDays"]}</legend>
            {[0, 1, 2, 3, 4, 5, 6].map((day) => <label key={day}>
              <input type="checkbox" name={`weekend-${day}`} defaultChecked={settings.weekendDays.includes(day)} disabled={!canManage} />
              <span>{copy[`hrLeave.weekday.${day}` as HrLeaveCopyKey]}</span>
            </label>)}
          </fieldset>
          {canManage && <Button type="submit" disabled={working}>{copy["hrLeave.saveSettings"]}</Button>}
        </form>}
      </article>
    </div>

    <article className="panel hr-structure-panel">
      <header><div><h2>{copy["hrLeave.balances"]}</h2><p>{copy["hrLeave.grantDescription"]}</p></div>
        {balances.length > 0 && <Button variant="secondary" icon="document" onClick={() => void download()}>{copy["hrLeave.download"]}</Button>}
        {canManage && leaveYear >= 2000 && leaveYear < 2100 && <Button variant="secondary" disabled={working} onClick={() => setClosingYear(leaveYear)}>{copy["hrLeave.close"]}</Button>}
      </header>
      <label><span>{copy["hrLeave.leaveYear"]}</span>
        <input type="number" min={2000} max={2100} value={leaveYear} onChange={(event) => { const year = Number(event.target.value); setLeaveYear(year); if (year >= 2000 && year <= 2100) void load(year); }} />
      </label>
      {canManage && canViewEmployees && <form className="compact-form" onSubmit={grant}>
        <label><span>{copy["hrLeave.employee"]}</span>
          <select name="employeeId" required>{employees.map((employee) => <option key={employee.id} value={employee.id}>{employee.employeeNumber} — {localizedReferenceName(employee)}</option>)}</select>
        </label>
        <label><span>{copy["hrLeave.leaveType"]}</span>
          <select name="leaveTypeId" required>{activeTypes.map((type) => <option key={type.id} value={type.id}>{type.code} — {localizedReferenceName(type)}</option>)}</select>
        </label>
        <label><span>{copy["hrLeave.leaveYear"]}</span>
          <input name="leaveYear" type="number" min={2000} max={2100} defaultValue={leaveYear} required />
        </label>
        <Button type="submit" disabled={working || employees.length === 0 || activeTypes.length === 0}>{copy["hrLeave.grant"]}</Button>
      </form>}
      {balances.length === 0 ? <p className="muted">{copy["hrLeave.noBalances"]}</p> : <ul className="hr-reference-list">
        {balances.map((balance) => <li key={balance.id}>
          <div>
            <strong>{localizedReferenceName(balance.employee)}</strong>
            <span dir="ltr">{balance.employee.employeeNumber}</span>
            <span>{localizedReferenceName(balance.leaveType)} · {copy["hrLeave.entitlement"]}: {formatNumber(balance.entitlementDays)} · {copy["hrLeave.currentBalance"]}: {formatNumber(balance.currentBalanceDays)} {copy["hrLeave.days"]}</span>
            {movements[balance.id] && (movements[balance.id]!.length === 0
              ? <span>{copy["hrLeave.noMovements"]}</span>
              : <ul>{movements[balance.id]!.map((movement) => <li key={movement.id}>
                  <span>{copy[`hrLeave.movement.${movement.movementType}`]}{movement.grantKind ? ` (${copy[`hrLeave.grantKind.${movement.grantKind}`]})` : ""}</span>
                  <span dir="ltr">{movement.amountDays > 0 ? "+" : ""}{formatNumber(movement.amountDays)}</span>
                  <span>{copy["hrLeave.effectiveDate"]}: {movement.effectiveDate}</span>
                  {movement.reason && <span>{copy["hrLeave.reason"]}: {movement.reason}</span>}
                </li>)}</ul>)}
          </div>
          <div>
            <Button variant="ghost" disabled={working} onClick={() => void toggleMovements(balance)}>{copy["hrLeave.movements"]}</Button>
            {canManage && <Button variant="ghost" disabled={working} onClick={() => setAdjusting(balance)}>{copy["hrLeave.adjust"]}</Button>}
          </div>
        </li>)}
      </ul>}
    </article>

    <HrHolidays year={leaveYear} copy={copy} canManage={canManage} notify={notify} />

    {typeModal && canManage && <Modal
      title={editingType ? copy["hrLeave.editType"] : copy["hrLeave.addType"]}
      description={copy["hrLeave.description"]}
      onClose={() => setTypeModal(null)}
      wide
    >
      <form className="modal-form form-grid" onSubmit={saveType}>
        <label><span>{copy["hrLeave.nameAr"]}</span><input name="nameAr" maxLength={160} defaultValue={editingType?.nameAr ?? ""} required /></label>
        <label><span>{copy["hrLeave.nameEn"]}</span><input name="nameEn" maxLength={160} dir="ltr" defaultValue={editingType?.nameEn ?? ""} /></label>
        <label><span>{copy["hrLeave.countMode"]}</span>
          <select name="countMode" defaultValue={editingType?.countMode ?? "WORKING_DAYS"}>
            <option value="WORKING_DAYS">{copy["hrLeave.countMode.WORKING_DAYS"]}</option>
            <option value="CALENDAR_DAYS">{copy["hrLeave.countMode.CALENDAR_DAYS"]}</option>
          </select>
        </label>
        <label><span>{copy["hrLeave.annualEntitlement"]}</span><input name="annualEntitlementDays" type="number" min={0} max={366} step={0.5} defaultValue={editingType?.annualEntitlementDays ?? 21} required /></label>
        <label><span>{copy["hrLeave.longServiceEntitlement"]}</span><input name="longServiceEntitlementDays" type="number" min={0} max={366} step={0.5} defaultValue={editingType?.longServiceEntitlementDays ?? 30} required /></label>
        <label><span>{copy["hrLeave.longServiceYears"]}</span><input name="longServiceYears" type="number" min={1} max={50} step={1} defaultValue={editingType?.longServiceYears ?? 5} required /></label>
        <label><span>{copy["hrLeave.carryOverCap"]}</span><input name="carryOverCapDays" type="number" min={0} max={366} step={0.5} defaultValue={editingType?.carryOverCapDays ?? ""} /></label>
        <label><span>{copy["hrLeave.negativeLimit"]}</span><input name="negativeBalanceLimitDays" type="number" min={0} max={366} step={0.5} defaultValue={editingType?.negativeBalanceLimitDays ?? 0} required /></label>
        <label><input type="checkbox" name="allowNegativeBalance" defaultChecked={editingType?.allowNegativeBalance ?? false} /><span>{copy["hrLeave.allowNegative"]}</span></label>
        <label><input type="checkbox" name="allowHalfDay" defaultChecked={editingType?.allowHalfDay ?? true} /><span>{copy["hrLeave.allowHalfDay"]}</span></label>
        <label><input type="checkbox" name="setsOnLeaveStatus" defaultChecked={editingType?.setsOnLeaveStatus ?? true} /><span>{copy["hrLeave.setsOnLeave"]}</span></label>
        <label><input type="checkbox" name="deductsBalance" defaultChecked={editingType?.deductsBalance ?? true} /><span>{copy["hrLeave.deductsBalance"]}</span></label>
        <div className="modal-actions form-span-2">
          <Button variant="secondary" type="button" onClick={() => setTypeModal(null)}>{copy["hrLeave.cancel"]}</Button>
          <Button type="submit" disabled={working}>{copy["hrLeave.save"]}</Button>
        </div>
      </form>
    </Modal>}

    {closingYear !== null && canManage && <HrLeaveYearClosing leaveYear={closingYear} copy={copy} notify={notify} onClose={() => setClosingYear(null)}
      onClosed={() => { setClosingYear(null); setMovements({}); void load(leaveYear); }} />}

    {adjusting && canManage && <Modal title={copy["hrLeave.adjust"]} description={localizedReferenceName(adjusting.employee)} onClose={() => setAdjusting(null)}>
      <form className="modal-form form-grid" onSubmit={adjust}>
        <label><span>{copy["hrLeave.adjustAmount"]}</span><input name="amountDays" type="number" min={-366} max={366} step={0.5} required /></label>
        <label className="form-span-2"><span>{copy["hrLeave.adjustReason"]}</span><textarea name="reason" maxLength={500} minLength={3} required /></label>
        <div className="modal-actions form-span-2">
          <Button variant="secondary" type="button" onClick={() => setAdjusting(null)}>{copy["hrLeave.cancel"]}</Button>
          <Button type="submit" disabled={working}>{copy["hrLeave.adjust"]}</Button>
        </div>
      </form>
    </Modal>}
    {actionDialog}
  </div>;
}
