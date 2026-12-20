import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { activeIntlLocale, translate as t } from "./i18n";
import type { TranslationKey } from "./i18n";
import { Icon } from "./ui";

export type NotificationKind = "APPROVAL_REQUESTED" | "APPROVAL_APPROVED" | "APPROVAL_REJECTED";

export type AppNotification = {
  id: string;
  kind: NotificationKind;
  subjectType: string;
  approvalRequestId: string | null;
  readAt: string | null;
  createdAt: string;
};

type NotificationList = { data: AppNotification[]; unreadCount: number };

const POLL_MS = 60_000;

const kindKeys: Record<NotificationKind, TranslationKey> = {
  APPROVAL_REQUESTED: "notifications.kind.APPROVAL_REQUESTED",
  APPROVAL_APPROVED: "notifications.kind.APPROVAL_APPROVED",
  APPROVAL_REJECTED: "notifications.kind.APPROVAL_REJECTED",
};

const subjectKeys: Record<string, TranslationKey> = {
  FINANCIAL_CLOSE_RUN: "approvals.subject.FINANCIAL_CLOSE_RUN",
  PROFESSIONAL_TIMESHEET: "approvals.subject.PROFESSIONAL_TIMESHEET",
  EMPLOYEE_EXPENSE_CLAIM: "approvals.subject.EMPLOYEE_EXPENSE_CLAIM",
  PAYROLL_RUN: "payroll.title",
  STOCK_COUNT_SESSION: "approvals.subject.STOCK_COUNT_SESSION",
  FIXED_ASSET_DISPOSAL: "approvals.subject.FIXED_ASSET_DISPOSAL",
};

export function unreadBadge(count: number) {
  if (count <= 0) return "";
  return count > 9 ? "9+" : String(count);
}

export function notificationMessage(notification: Pick<AppNotification, "kind" | "subjectType">) {
  const subjectKey = subjectKeys[notification.subjectType];
  const subject = subjectKey ? t(subjectKey) : t("notifications.subjectFallback");
  return t(kindKeys[notification.kind], { subject });
}

/**
 * ADR-072: the signed-in user's approval notifications for the selected
 * company. Polls once a minute while the tab is visible; opening an item marks
 * it read and, when the user may see approvals, opens the approvals inbox.
 */
export function NotificationBell({ onOpenApprovals }: { onOpenApprovals?: (() => void) | undefined }) {
  const [list, setList] = useState<NotificationList | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const panel = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    if (document.visibilityState === "hidden") return Promise.resolve();
    return api<NotificationList>("/notifications?pageSize=10")
      .then((result) => {
        if (Array.isArray(result?.data)) {
          setList(result);
          setError("");
        }
      })
      .catch(() => setError(t("notifications.loadError")));
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !panel.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  async function openItem(item: AppNotification) {
    if (!item.readAt) {
      await api(`/notifications/${encodeURIComponent(item.id)}/read`, { method: "POST" }).catch(() => undefined);
      await load();
    }
    setOpen(false);
    onOpenApprovals?.();
  }

  async function markAll() {
    setBusy(true);
    try {
      await api("/notifications/read-all", { method: "POST" });
      await load();
    } catch {
      setError(t("notifications.loadError"));
    } finally {
      setBusy(false);
    }
  }

  const unread = list?.unreadCount ?? 0;
  const badge = unreadBadge(unread);
  const label = unread ? t("notifications.unreadCount", { count: unread }) : t("notifications.title");

  return <div className="notification-bell" ref={panel}>
    <button type="button" className="notification-bell-button" aria-label={label} title={label}
      aria-haspopup="true" aria-expanded={open} onClick={() => { setOpen((value) => !value); if (!open) void load(); }}>
      <Icon name="bell" size={19} />
      {badge && <span className="notification-badge" aria-hidden="true">{badge}</span>}
    </button>
    {open && <div className="notification-panel" role="region" aria-label={t("notifications.title")}>
      <div className="notification-panel-head">
        <strong>{t("notifications.title")}</strong>
        {unread > 0 && <button type="button" className="notification-mark-all" disabled={busy} onClick={() => void markAll()}>{t("notifications.markAllRead")}</button>}
      </div>
      {error && <p className="notification-error" role="alert">{error}</p>}
      {!error && (!list || list.data.length === 0) && <p className="notification-empty">{t("notifications.empty")}</p>}
      {list && list.data.length > 0 && <ul className="notification-list">
        {list.data.map((item) => <li key={item.id}>
          <button type="button" className={item.readAt ? "notification-item" : "notification-item unread"} onClick={() => void openItem(item)}>
            <span>{notificationMessage(item)}</span>
            <small>{new Date(item.createdAt).toLocaleString(activeIntlLocale())}</small>
          </button>
        </li>)}
      </ul>}
    </div>}
  </div>;
}
