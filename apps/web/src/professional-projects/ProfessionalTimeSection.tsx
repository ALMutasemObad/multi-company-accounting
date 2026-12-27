import { localizedReferenceName } from "../i18n";
import { Button, EmptyState, Pagination } from "../ui";
import { currentWeekStart, today } from "./professional-projects-shared";
import type { ProfessionalTimeActions } from "./professional-time-actions";
import type { ProfessionalProjectsData } from "./use-professional-projects-data";

type ProfessionalTimeSectionProps = Pick<ProfessionalProjectsData,
  "detail" | "formatDuration" | "planningTasks" | "setTimePage" | "t" | "taskName" | "timeEntries" |
  "timeMeta" | "timePage" | "timeSummary" | "working">
  & Pick<ProfessionalTimeActions, "deleteTime" | "logTime">;

export function ProfessionalTimeSection(props: ProfessionalTimeSectionProps) {
  const {
    detail, formatDuration, planningTasks, setTimePage, t, taskName, timeEntries, timeMeta, timePage,
    timeSummary, working, deleteTime, logTime,
  } = props;
  return <>
    {detail && <article className="panel professional-time-panel">
      <header><div><h2>{t("professional.timeEntries")}</h2><p>{t("professional.timeDescription")}</p></div><div className="professional-time-summary"><span>{t("professional.totalTime")} <strong>{formatDuration(timeSummary.trackedMinutes)}</strong></span><span>{t("professional.billableTime")} <strong>{formatDuration(timeSummary.billableMinutes)}</strong></span></div></header>
      {detail.project.status === "ACTIVE" && <form className="professional-time-form" onSubmit={logTime}>
        <label><span>{t("professional.workDate")}</span><input name="workDate" type="date" defaultValue={today()} required /></label>
        <label><span>{t("professional.minutes")}</span><input name="minutes" type="number" min={1} max={1440} defaultValue={60} required /></label>
        <label><span>{t("professional.taskOptional")}</span><select name="taskId" defaultValue=""><option value="">{t("professional.unallocatedTask")}</option>{planningTasks.filter((task) => task.status === "TODO" || task.status === "IN_PROGRESS").map((task) => <option key={task.id} value={task.id}>{taskName(task)}</option>)}</select></label>
        <label className="professional-time-description"><span>{t("professional.workDescription")}</span><input name="description" minLength={1} maxLength={1000} required /></label>
        <label className="checkbox-row"><input name="isBillable" type="checkbox" defaultChecked={detail.project.billingModel !== "NON_BILLABLE"} disabled={detail.project.billingModel === "NON_BILLABLE"} /><span>{t("professional.billable")}</span></label>
        <Button type="submit" icon="plus" disabled={working}>{t("professional.logTime")}</Button>
      </form>}
      {timeEntries.length === 0 ? <EmptyState title={t("professional.timeEmptyTitle")} description={t("professional.timeEmptyDescription")} /> : <><div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}><table className="data-table"><thead><tr><th>{t("professional.workDate")}</th><th>{t("professional.person")}</th><th>{t("professional.task")}</th><th>{t("professional.workDescription")}</th><th>{t("professional.time")}</th><th>{t("professional.billable")}</th><th>{t("professional.actions")}</th></tr></thead><tbody>{timeEntries.map((entry) => <tr key={entry.id}><td>{entry.workDate}</td><td>{entry.user.displayName}</td><td>{entry.task ? localizedReferenceName({ nameAr: entry.task.titleAr, nameEn: entry.task.titleEn }) : t("professional.unallocatedTask")}</td><td>{entry.description}</td><td>{formatDuration(entry.minutes)}</td><td>{entry.isBillable ? t("professional.yes") : t("professional.no")}</td><td>{entry.editable ? <Button variant="ghost" icon="trash" disabled={working} onClick={() => void deleteTime(entry)}>{t("professional.deleteTime")}</Button> : <span className="muted">{t("professional.readOnly")}</span>}</td></tr>)}</tbody></table></div><Pagination {...timeMeta} page={timePage} onChange={setTimePage} /></>}
    </article>}
  </>;
}

type ProfessionalTimesheetSectionProps = Pick<ProfessionalProjectsData,
  "formatDuration" | "setTimesheetPage" | "t" | "timesheetMeta" | "timesheetPage" | "timesheets" |
  "working">
  & Pick<ProfessionalTimeActions, "createTimesheet" | "submitTimesheet">;

export function ProfessionalTimesheetSection(props: ProfessionalTimesheetSectionProps) {
  const {
    formatDuration, setTimesheetPage, t, timesheetMeta, timesheetPage, timesheets, working, createTimesheet,
    submitTimesheet,
  } = props;
  return <>
    <article className="panel professional-timesheet-panel">
      <header><div><h2>{t("professional.timesheets")}</h2><p>{t("professional.timesheetsDescription")}</p></div></header>
      <form className="professional-timesheet-form" onSubmit={createTimesheet}>
        <label><span>{t("professional.weekStart")}</span><input name="periodStart" type="date" defaultValue={currentWeekStart()} required /></label>
        <Button type="submit" icon="plus" disabled={working}>{t("professional.createTimesheet")}</Button>
        <small>{t("professional.sundayHint")}</small>
      </form>
      {timesheets.length === 0 ? <EmptyState title={t("professional.timesheetEmptyTitle")} description={t("professional.timesheetEmptyDescription")} /> : <>
        <div className="data-table-wrap flat" role="region" tabIndex={0} aria-label={t("common.scrollableTable")}>
          <table className="data-table"><thead><tr><th>{t("professional.week")}</th><th>{t("professional.statusLabel")}</th><th>{t("professional.entries")}</th><th>{t("professional.time")}</th><th>{t("professional.billable")}</th><th>{t("professional.actions")}</th></tr></thead>
            <tbody>{timesheets.map((timesheet) => <tr key={timesheet.id}>
              <td><strong>{timesheet.periodStart}</strong><small>{t("professional.toDate", { date: timesheet.periodEnd })}</small></td>
              <td><span className={`status-chip ${timesheet.status.toLowerCase()}`}>{t(`professional.timesheetStatus.${timesheet.status}`)}</span></td>
              <td>{timesheet.entryCount}</td>
              <td>{formatDuration(timesheet.trackedMinutes)}</td>
              <td>{formatDuration(timesheet.billableMinutes)}</td>
              <td>{timesheet.editable && timesheet.entryCount > 0
                ? <Button disabled={working} onClick={() => void submitTimesheet(timesheet)}>{t("professional.submitTimesheet")}</Button>
                : <span className="muted">{timesheet.status === "OPEN" ? t("professional.timesheetNeedsEntries") : t("professional.readOnly")}</span>}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <Pagination {...timesheetMeta} page={timesheetPage} onChange={setTimesheetPage} />
      </>}
    </article>
  </>;
}
