import { type FormEvent, useEffect, useState } from "react";
import { api, idempotencyKey } from "../api";
import { localizedReferenceName, useI18n } from "../i18n";
import type { HrLeaveCopyKey } from "../i18n/locales/hr-leave";
import type { HrCompanyHoliday } from "../types";
import { Button } from "../ui";

type Notice = (message: string, tone?: "success" | "error") => void;

/** ADR-050 public holidays of the company, for the calendar year on screen. */
export function HrHolidays({ year, copy, canManage, notify }: { year: number; copy: Record<HrLeaveCopyKey, string>; canManage: boolean; notify: Notice }) {
  const { formatNumber } = useI18n();
  const [rows, setRows] = useState<HrCompanyHoliday[]>([]);
  const [revision, setRevision] = useState(0);
  const [working, setWorking] = useState(false);
  const [startDate, setStartDate] = useState("");

  useEffect(() => {
    if (!(year >= 2000 && year <= 2100)) return;
    const controller = new AbortController();
    void api<{ data: HrCompanyHoliday[] }>(`/hr/leave/holidays?year=${year}`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setRows(result.data); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) notify(cause instanceof Error ? cause.message : copy["hrLeave.loadError"], "error"); });
    return () => controller.abort();
  }, [copy, notify, revision, year]);

  async function run(work: () => Promise<string>) {
    setWorking(true);
    try {
      notify(await work());
      setRevision((value) => value + 1);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : copy["hrLeave.holidays.error"], "error");
    }
    setWorking(false);
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? "").trim();
    void run(async () => {
      const { sentRequests } = await api<{ sentRequests: number }>("/hr/leave/holidays", {
        method: "POST", idempotencyKey: idempotencyKey("hr-holiday", crypto.randomUUID()),
        body: JSON.stringify({ startDate, endDate: text("endDate"), nameAr: text("nameAr"), nameEn: text("nameEn") || null }),
      });
      form.reset();
      setStartDate("");
      return sentRequests > 0 ? `${copy["hrLeave.holidays.sentRequests"]} ${formatNumber(sentRequests)}` : copy["hrLeave.holidays.saved"];
    });
  }

  return <article className="panel hr-structure-panel">
    <header><div><h2>{copy["hrLeave.holidays"]} <bdi>{year}</bdi></h2><p>{copy["hrLeave.holidays.description"]}</p></div></header>
    {canManage && <form className="compact-form" onSubmit={add}>
      <label><span>{copy["hrLeave.holidays.from"]}</span><input type="date" required value={startDate} onChange={(event) => setStartDate(event.target.value)} /></label>
      <label><span>{copy["hrLeave.holidays.to"]}</span><input type="date" name="endDate" required min={startDate || undefined} /></label>
      <label><span>{copy["hrLeave.holidays.nameAr"]}</span><input name="nameAr" required maxLength={160} /></label>
      <label><span>{copy["hrLeave.holidays.nameEn"]}</span><input name="nameEn" maxLength={160} dir="ltr" /></label>
      <Button type="submit" disabled={working}>{copy["hrLeave.holidays.add"]}</Button>
    </form>}
    {rows.length === 0 ? <p className="muted">{copy["hrLeave.holidays.empty"]}</p> : <ul className="hr-reference-list">
      {rows.map((row) => <li key={row.id}>
        <div><strong>{localizedReferenceName(row)}</strong><bdi>{row.date}</bdi></div>
        {canManage && <div><Button variant="ghost" disabled={working} aria-label={`${copy["hrLeave.holidays.remove"]} ${row.date}`}
          onClick={() => void run(async () => { await api(`/hr/leave/holidays/${row.id}`, { method: "DELETE" }); return copy["hrLeave.holidays.removed"]; })}>{copy["hrLeave.holidays.remove"]}</Button></div>}
      </li>)}
    </ul>}
  </article>;
}
