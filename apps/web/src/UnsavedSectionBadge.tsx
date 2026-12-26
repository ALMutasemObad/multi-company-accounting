import { useI18n } from "./i18n";

/**
 * "Unsaved" tag shown beside a settings section title while that section
 * holds an unsaved edit. It sits outside the heading element so the
 * heading's accessible name never changes.
 */
export function UnsavedSectionBadge() {
  const { t } = useI18n();
  return <span className="settings-unsaved-badge">{t("settings.unsavedBadge")}</span>;
}
