import { resolveAuthorizedView, views, visibleProjectKinds, type NavigationAccess, type ProjectKind, type View } from './app-navigation';

export type InventorySection = 'warehouses' | 'balances' | 'movements' | 'units' | 'items' | 'barcode-settings';
export type InventoryTab = InventorySection | 'valuation-report' | 'external-stock' | 'inventory-count' | 'fixed-assets' | 'reorder-levels' | 'bin-locations' | 'abc-report';
export type TreasurySection = 'accounts' | 'methods';
export type PageRoute =
  | { view: 'inventory'; section?: InventorySection }
  | { view: 'treasury'; section?: TreasurySection }
  | { view: 'projects'; section?: ProjectKind }
  | { view: Exclude<View, 'inventory' | 'treasury' | 'projects'>; section?: never };

const inventorySections: readonly InventorySection[] = ['warehouses', 'balances', 'movements', 'units', 'items', 'barcode-settings'];
const treasurySections: readonly TreasurySection[] = ['accounts', 'methods'];
const projectSections: readonly ProjectKind[] = ['internal', 'client'];

/** ADR-182: saved links to the two former project pages open the one workspace, filtered by type. */
const legacyProjectLinks: ReadonlyMap<string, ProjectKind> = new Map([
  ['professionalProjects', 'client'],
  ['generalProjects', 'internal'],
]);

export function visibleInventorySections(permissions: ReadonlySet<string>): InventorySection[] {
  return inventorySections.filter(section => {
    if (!permissions.has('warehouses.view')) return false;
    if (section === 'warehouses') return true;
    if (!permissions.has('inventory_catalog.view')) return false;
    if (section === 'barcode-settings') return permissions.has('inventory_barcodes.view');
    return section === 'units' || section === 'items' || permissions.has('inventory_movements.view');
  });
}

/** The current address of a former page link, or null when the link is already current. */
export function replacementForLegacyLink(hash: string): string | null {
  return legacyProjectLinks.has(hash.replace(/^#/, '').split('?')[0] ?? '') ? pageRouteHash(parsePageRoute(hash)) : null;
}

/** Only known local pages and sections are accepted. No IDs, tenant context or redirect URLs. */
export function parsePageRoute(hash: string): PageRoute {
  const [name, query = '', ...extra] = hash.replace(/^#/, '').split('?');
  const legacyProjectKind = legacyProjectLinks.get(name ?? '');
  if (legacyProjectKind) return { view: 'projects', section: legacyProjectKind };
  if (!views.has(name as View)) return { view: 'home' };
  const view = name as View;
  const plain = { view } as PageRoute;
  const params = new URLSearchParams(query);
  if (extra.length || [...params.keys()].some(key => key !== 'section') || params.getAll('section').length !== 1) return plain;
  const section = params.get('section');
  if (view === 'inventory' && inventorySections.includes(section as InventorySection)) return { view, section: section as InventorySection };
  if (view === 'treasury' && treasurySections.includes(section as TreasurySection)) return { view, section: section as TreasurySection };
  if (view === 'projects' && projectSections.includes(section as ProjectKind)) return { view, section: section as ProjectKind };
  return plain;
}

export function pageRouteHash(route: PageRoute): string {
  return route.section ? `${route.view}?section=${route.section}` : route.view;
}

export function authorizedPageRoute(requested: PageRoute, access: NavigationAccess): PageRoute {
  const view = resolveAuthorizedView(requested.view, access);
  if (view !== requested.view) return { view } as PageRoute;
  if (requested.view === 'inventory' && requested.section
    && !visibleInventorySections(access.permissionSet).includes(requested.section)) return { view: 'inventory' };
  if (requested.view === 'projects' && requested.section
    && !visibleProjectKinds(access).includes(requested.section)) return { view: 'projects' };
  return requested;
}

/** The inventory tabs people open daily; the rest are specialist sections. */
const primaryInventoryTabs: ReadonlySet<InventoryTab> = new Set(['warehouses', 'balances', 'movements', 'items']);

/**
 * Task 56 (walkthrough item 8): eleven-plus tabs in one strip were clipped
 * with no sign more existed. With more than six tabs the specialist ones go
 * under "More"; a small permission set keeps every tab visible, and the
 * selected tab is always promoted into the visible row so a deep link to a
 * specialist section never lands on a hidden active tab.
 */
export function groupInventoryTabs(tabs: readonly InventoryTab[], selected: InventoryTab | undefined): { primary: InventoryTab[]; overflow: InventoryTab[] } {
  if (tabs.length <= 6) return { primary: [...tabs], overflow: [] };
  const primary = tabs.filter((tab) => primaryInventoryTabs.has(tab) || tab === selected);
  const overflow = tabs.filter((tab) => !primary.includes(tab));
  return overflow.length ? { primary, overflow } : { primary: [...tabs], overflow: [] };
}
