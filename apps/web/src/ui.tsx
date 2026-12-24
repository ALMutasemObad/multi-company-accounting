import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { useI18n } from "./i18n";

export type IconName =
    | "home"
    | "bell"
    | "platform"
    | "suppliers"
    | "payments"
    | "customers"
    | "receipts"
    | "dashboard"
    | "reports"
    | "document"
    | "arrowDown"
    | "arrowUp"
    | "plus"
    | "search"
    | "edit"
    | "close"
    | "back"
    | "logout"
    | "building"
    | "wallet"
    | "check"
    | "ban"
    | "reverse"
    | "location"
    | "trash"
    | "menu"
    | "calendar"
    | "journal"
    | "accounts"
    | "treasury"
    | "inventory"
    | "users"
    | "settings"
    | "audit"
    | "history"
    | "print";

export function Icon({
  name,
  size = 20,
}: {
  name: IconName;
  size?: number;
}) {
  const paths: Record<string, ReactNode> = {
    home: <><path d="m3 11 9-8 9 8"/><path d="M5 10v11h14V10M9 21v-7h6v7"/></>,
    platform: <><rect x="3" y="4" width="18" height="14" rx="2"/><path d="M7 14v-3M12 14V8M17 14v-5M8 22h8M12 18v4"/></>,
    customers: (
      <>
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M19 8a3 3 0 0 1 0 6M22 21v-2a4 4 0 0 0-2-3.5" />
      </>
    ),
    receipts: (
      <>
        <rect x="2" y="5" width="20" height="14" rx="2" />
        <path d="M2 10h20M16 15h2M7 15h4M9 13v4" />
      </>
    ),
    dashboard: (
      <>
        <rect x="3" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" />
        <rect x="14" y="14" width="7" height="7" rx="1" />
      </>
    ),
    reports: (
      <>
        <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
      </>
    ),
    document: (
      <>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
        <path d="M14 2v6h6M8 13h8M8 17h5" />
      </>
    ),
    arrowDown: <path d="M12 3v18m7-7-7 7-7-7" />,
    arrowUp: <path d="m5 10 7-7 7 7M12 3v18" />,
    suppliers: (
      <>
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M19 8v6M22 11h-6" />
      </>
    ),
    payments: (
      <>
        <rect x="2" y="5" width="20" height="14" rx="2" />
        <path d="M2 10h20M16 15h2" />
      </>
    ),
    plus: <path d="M12 5v14M5 12h14" />,
    search: (
      <>
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-4-4" />
      </>
    ),
    edit: (
      <>
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z" />
      </>
    ),
    close: <path d="m18 6-12 12M6 6l12 12" />,
    back: <path d="m9 18 6-6-6-6" />,
    logout: (
      <>
        <path d="M10 17l5-5-5-5M15 12H3" />
        <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
      </>
    ),
    building: (
      <>
        <path d="M3 21h18M6 21V4h12v17M9 8h2M13 8h2M9 12h2M13 12h2M10 21v-5h4v5" />
      </>
    ),
    wallet: (
      <>
        <path d="M4 6h15a2 2 0 0 1 2 2v10H4a2 2 0 0 1-2-2V6a3 3 0 0 1 3-3h13" />
        <path d="M16 11h5v4h-5a2 2 0 0 1 0-4Z" />
      </>
    ),
    check: <path d="m5 12 4 4L19 6" />,
    bell: <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />,
    ban: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="m6 6 12 12" />
      </>
    ),
    reverse: (
      <>
        <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
        <path d="M3 3v5h5" />
      </>
    ),
    location: (
      <>
        <path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z" />
        <circle cx="12" cy="10" r="2" />
      </>
    ),
    trash: (
      <>
        <path d="M3 6h18M8 6V4h8v2M19 6l-1 15H6L5 6M10 11v5M14 11v5" />
      </>
    ),
    menu: <path d="M4 6h16M4 12h16M4 18h16" />,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01" /></>,
    journal: <><path d="M4 3h14a2 2 0 0 1 2 2v16H6a2 2 0 0 1-2-2Z" /><path d="M8 7h8M8 11h8M8 15h5M4 19a2 2 0 0 1 2-2h14" /></>,
    accounts: <><path d="M4 4h16v16H4zM8 8h8M8 12h3M8 16h5" /><path d="M4 9H2v11h14v2" /></>,
    treasury: <><path d="M3 7h18M5 7V5l7-3 7 3v2M5 19h14M7 10v6M12 10v6M17 10v6M3 22h18" /></>,
    inventory: <><path d="M3 21V7l9-4 9 4v14M3 9h18M7 13h3v3H7zM14 13h3v3h-3zM8 21v-3h8v3" /></>,
    users: <><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><path d="M20 8v6M23 11h-6"/></>,
    settings: <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21h-4v-.1A1.7 1.7 0 0 0 8.6 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.2 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H2v-4h.5A1.7 1.7 0 0 0 4.2 9a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 8.6 4a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V2h4v.3A1.7 1.7 0 0 0 15 4a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9a1.7 1.7 0 0 0 .6 1 1.7 1.7 0 0 0 1.1.4h.9v4h-.9a1.7 1.7 0 0 0-1.7.6Z"/></>,
    audit: <><path d="M12 3 4 6v6c0 5 3.4 8 8 9 4.6-1 8-4 8-9V6Z"/><path d="M12 8v5l3 2"/></>,
    history: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></>,
    print: <><path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/><path d="M18 12h.01"/></>,
  };
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  );
}

export function Button({
  children,
  variant = "primary",
  icon,
  className = "",
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger" | "ghost";
  icon?: Parameters<typeof Icon>[0]["name"];
}) {
  return (
    <button className={`button ${variant}${className ? ` ${className}` : ""}`} type={type} {...props}>
      {icon && <Icon name={icon} size={18} />}
      {children}
    </button>
  );
}

export function PageHeader({
  kicker,
  title,
  description,
  actions,
}: {
  kicker: string;
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <header className="page-heading">
      <div>
        <span className="section-kicker">{kicker}</span>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {actions}
    </header>
  );
}

export function Spinner({ label }: { label?: string }) {
  const { t } = useI18n();
  return (
    <div className="loading" role="status">
      <span className="spinner" />
      <span>{label ?? t("common.loading")}</span>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  icon = "document",
}: {
  title: string;
  description: string;
  action?: ReactNode;
  /** ADR-130: a picture of the missing content, not the brand letter. */
  icon?: IconName;
}) {
  return (
    <div className="empty-state">
      <div className="empty-mark" aria-hidden="true"><Icon name={icon} size={26} /></div>
      <h3>{title}</h3>
      <p>{description}</p>
      {action}
    </div>
  );
}

/** Task 54: every list filter carries a visible label above its control, so two
 * adjacent selects are distinguishable before either is opened. */
export function FilterField({
  label,
  className = "",
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label className={`filter-field${className ? ` ${className}` : ""}`}>
      <span>{label}</span>
      {children}
    </label>
  );
}

/** Task 54: the search filter is labelled once, above the field; the placeholder
 * describes what is searched (document number, party, description) without
 * repeating the word "search", and the submit control is an icon button so the
 * word does not also sit inside the field as a second, ambiguous label. */
export function SearchFilter({
  label,
  placeholder,
  value,
  onChange,
  onSubmit,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
}) {
  const { t } = useI18n();
  const labelId = useId();
  return (
    <div className="filter-field search-filter">
      <span id={labelId}>{label}</span>
      <form
        className="search-box"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <input
          aria-labelledby={labelId}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
        />
        <button type="submit" className="search-submit" aria-label={t("common.search")}>
          <Icon name="search" size={18} />
        </button>
      </form>
    </div>
  );
}

/** Task 54: a list has one create button, in the page header. The empty state
 * points to it in words instead of offering a second create button, and it
 * distinguishes "no records yet" from "no results for these filters", the
 * latter with a clear-filters action. Callers pass `createActionLabel` only
 * when the user may create; without it the description they pass stays neutral
 * and gives no instruction the user cannot carry out. */
export function ListEmptyState({
  filtered,
  title,
  description,
  createActionLabel,
  onClearFilters,
  icon,
}: {
  filtered: boolean;
  title: string;
  description: string;
  createActionLabel?: string;
  onClearFilters: () => void;
  icon?: IconName;
}) {
  const { t } = useI18n();
  if (filtered) {
    return (
      <EmptyState
        title={t("listToolbar.noResultsTitle")}
        description={t("listToolbar.noResultsDescription")}
        icon={icon}
        action={
          <Button variant="secondary" onClick={onClearFilters}>
            {t("listToolbar.clearFilters")}
          </Button>
        }
      />
    );
  }
  return (
    <EmptyState
      title={title}
      description={
        createActionLabel
          ? `${description} ${t("listToolbar.useHeaderAction", { action: createActionLabel.trim() })}`
          : description
      }
      icon={icon}
    />
  );
}

export function ErrorState({
  title,
  message,
  onRetry,
  retryLabel,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  const { t } = useI18n();
  return (
    <div className="error-panel" role="alert">
      {title && <h3>{title}</h3>}
      <p>{message}</p>
      {onRetry && <Button variant="secondary" onClick={onRetry}>{retryLabel ?? t("common.retry")}</Button>}
    </div>
  );
}

export function TableRegion({
  children,
  className = "",
  label,
}: {
  children: ReactNode;
  className?: string;
  label?: string;
}) {
  const { t } = useI18n();
  return (
    <div
      className={`data-table-wrap${className ? ` ${className}` : ""}`}
      role="region"
      tabIndex={0}
      aria-label={label ?? t("common.scrollableTable")}
    >
      {children}
    </div>
  );
}

/** Which inline edges of a scrollable table still hide content, in reading direction. */
export function tableClipState(scrollLeft: number, scrollWidth: number, clientWidth: number, rtl: boolean) {
  const max = scrollWidth - clientWidth;
  if (max <= 1) return { clippedStart: false, clippedEnd: false };
  // RTL scrollLeft runs 0 to -max in current browsers; LTR runs 0 to max.
  const offset = Math.min(max, Math.max(0, rtl ? -scrollLeft : scrollLeft));
  return { clippedStart: offset > 1, clippedEnd: offset < max - 1 };
}

function markTableClip(element: HTMLElement) {
  const { clippedStart, clippedEnd } = tableClipState(
    element.scrollLeft, element.scrollWidth, element.clientWidth,
    getComputedStyle(element).direction === "rtl",
  );
  for (const [name, clipped] of [["data-clipped-start", clippedStart], ["data-clipped-end", clippedEnd]] as const) {
    if (clipped && element.getAttribute(name) !== "true") element.setAttribute(name, "true");
    if (!clipped && element.hasAttribute(name)) element.removeAttribute(name);
  }
}

/**
 * Edge shadows for every horizontally scrollable table (.data-table-wrap),
 * including the many raw regions that do not go through TableRegion.
 * The shadow sits on the clipped edge in reading direction and leaves
 * once the reader reaches that end; styles.css draws it from the marks.
 */
export function TableScrollShadows() {
  useEffect(() => {
    let frame = 0;
    const scan = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        document.querySelectorAll<HTMLElement>(".data-table-wrap").forEach(markTableClip);
      });
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof HTMLElement && event.target.classList.contains("data-table-wrap")) {
        markTableClip(event.target);
      }
    };
    scan();
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", scan);
    const observer = new MutationObserver(scan);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", scan);
      observer.disconnect();
    };
  }, []);
  return null;
}

export function Pagination({
  page,
  totalPages,
  total,
  onChange,
}: {
  page: number;
  totalPages: number;
  total: number;
  onChange: (page: number) => void;
}) {
  const { formatNumber, t } = useI18n();
  // One page needs no navigation; the results count alone is noise on a phone.
  if (!total || totalPages <= 1) return null;
  return (
    <div className="pagination" aria-label={t("common.paginationNavigation")}>
      <span>{t("common.results", { total: formatNumber(total) })}</span>
      <div>
        <Button
          variant="ghost"
          disabled={page <= 1}
          onClick={() => onChange(page - 1)}
        >
          {t("common.previous")}
        </Button>
        <span className="page-number">
          {t("common.pagination", { page: formatNumber(page), totalPages: formatNumber(Math.max(totalPages, 1)) })}
        </span>
        <Button
          variant="ghost"
          disabled={page >= totalPages}
          onClick={() => onChange(page + 1)}
        >
          {t("common.next")}
        </Button>
      </div>
    </div>
  );
}

/** Open dialogs, innermost last. Keyboard handling belongs to the innermost dialog only,
 * so Escape in a confirmation opened over a details dialog closes just the confirmation. */
const openModals: HTMLElement[] = [];

export function Modal({
  title,
  description,
  children,
  onClose,
  wide = false,
  className = "",
  size = "default",
}: {
  title: string;
  description?: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
  className?: string;
  size?: "default" | "wide" | "large";
}) {
  const { t } = useI18n();
  const titleId = useId();
  const descriptionId = useId();
  const modalRef = useRef<HTMLElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  if (returnFocusRef.current === null && document.activeElement instanceof HTMLElement) {
    // Capture the opener during render, before a descendant's autoFocus runs during commit.
    returnFocusRef.current = document.activeElement;
  }
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const element = modalRef.current;
    if (element) openModals.push(element);
    element?.focus();

    function handleKeyDown(event: KeyboardEvent) {
      if (openModals.at(-1) !== element) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !modalRef.current) return;
      const focusable = Array.from(modalRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )).filter((element) => !element.hidden && element.getAttribute("aria-hidden") !== "true");
      if (!focusable.length) {
        event.preventDefault();
        modalRef.current.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      const index = element ? openModals.lastIndexOf(element) : -1;
      if (index >= 0) openModals.splice(index, 1);
      document.body.style.overflow = previousOverflow;
      returnFocusRef.current?.focus();
    };
  }, []);

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section
        ref={modalRef}
        className={`modal ${wide || size === "wide" ? "wide" : ""} ${size === "large" ? "large" : ""} ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <h2 id={titleId}>{title}</h2>
            {description && <p id={descriptionId}>{description}</p>}
          </div>
          <button className="icon-button" type="button" aria-label={t("common.close")} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}

export function Toast({
  message,
  tone,
  onClose,
}: {
  message: string;
  tone: "success" | "error";
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className={`toast ${tone}`} role={tone === "error" ? "alert" : "status"}>
      <span>{tone === "success" ? "✓" : "!"}</span>
      <p>{message}</p>
      <button aria-label={t("common.closeNotification")} onClick={onClose}>
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
