import { useI18n } from "./i18n";
import { Button, Modal } from "./ui";

/** Key labels are literal key names, shown as-is in every language. */
const SHORTCUT_ROWS = [
  { keys: "F2", labelKey: "pos.shortcuts.search" },
  { keys: "F9", labelKey: "pos.shortcuts.checkout" },
  { keys: "Esc", labelKey: "pos.shortcuts.closeDialog" },
  { keys: "+", labelKey: "pos.shortcuts.increase" },
  { keys: "-", labelKey: "pos.shortcuts.decrease" },
  { keys: "Delete", labelKey: "pos.shortcuts.removeLine" },
  { keys: "؟", labelKey: "pos.shortcuts.open" },
] as const;

export function PosShortcutsButton({ onOpen }: { onOpen: () => void }) {
  const { t } = useI18n();
  return <Button type="button" variant="secondary" className="pos-experience-shortcuts-toggle"
    aria-label={t("pos.shortcuts.open")} aria-haspopup="dialog" title={t("pos.shortcuts.open")}
    onClick={onOpen}>؟</Button>;
}

export function PosShortcutsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  return <Modal title={t("pos.shortcuts.title")} description={t("pos.shortcuts.help")} onClose={onClose}>
    <ul className="pos-shortcuts-list">
      {SHORTCUT_ROWS.map((row) => <li key={row.labelKey}>
        <kbd dir="ltr">{row.keys}</kbd><span>{t(row.labelKey)}</span>
      </li>)}
      <li><kbd dir="ltr">⏎</kbd><span>{t("pos.shortcuts.barcode")}</span></li>
    </ul>
  </Modal>;
}
