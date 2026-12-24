import { useState } from "react";
import { storageKey } from "./branding";
import { useI18n } from "./i18n";
import { readLocalStorageItem, writeLocalStorageItem } from "./safe-local-storage";
import { groupNavigationItems, navigationGroups, type NavigationGroup, type NavigationItem, type View } from "./app-navigation";
import { Icon } from "./ui";

export const sidebarGroupsPreferenceKey = (userId: string) =>
  storageKey(`app-sidebar-groups.v1.${encodeURIComponent(userId)}`);

const knownGroups = new Set<string>(navigationGroups.map((group) => group.id));

export function readCollapsedGroups(key: string): Set<NavigationGroup> {
  try {
    const parsed: unknown = JSON.parse(readLocalStorageItem(key) ?? "[]");
    return new Set(Array.isArray(parsed)
      ? parsed.filter((value): value is NavigationGroup => typeof value === "string" && knownGroups.has(value))
      : []);
  } catch {
    return new Set();
  }
}

/** ADR-130: company modules grouped by area. A group can be folded by its heading;
 * the group that holds the open page always stays unfolded so the active item is visible. */
export function SidebarNavigation({ items, activeView, userId, onNavigate }: {
  items: readonly NavigationItem[];
  activeView: View;
  userId: string;
  onNavigate: (view: View) => void;
}) {
  const { t } = useI18n();
  const preferenceKey = sidebarGroupsPreferenceKey(userId);
  const [collapsed, setCollapsed] = useState(() => readCollapsedGroups(preferenceKey));
  const sections = groupNavigationItems(items);
  const activeGroup = items.find((item) => item.view === activeView)?.group;

  function toggle(group: NavigationGroup) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(group)) next.delete(group); else next.add(group);
      writeLocalStorageItem(preferenceKey, JSON.stringify([...next]));
      return next;
    });
  }

  return <>{sections.map((section) => {
    const open = !collapsed.has(section.id) || section.id === activeGroup;
    const listId = `sidebar-group-${section.id}`;
    return <div className="sidebar-group" key={section.id} role="group" aria-labelledby={`${listId}-label`}>
      <button type="button" className="sidebar-group-toggle" aria-expanded={open} aria-controls={listId}
        disabled={section.id === activeGroup} onClick={() => toggle(section.id)}>
        <span id={`${listId}-label`}>{t(section.label)}</span>
        <span className="sidebar-group-chevron" aria-hidden="true"><Icon name="arrowDown" size={14} /></span>
      </button>
      <div id={listId} className="sidebar-group-items" hidden={!open}>
        {section.items.map((item) => (
          <button type="button" key={item.view} data-view={item.view} className={activeView === item.view ? "active" : ""}
            aria-current={activeView === item.view ? "page" : undefined} onClick={() => onNavigate(item.view)}>
            <Icon name={item.icon} /><span>{t(item.label)}</span>
          </button>
        ))}
      </div>
    </div>;
  })}</>;
}
