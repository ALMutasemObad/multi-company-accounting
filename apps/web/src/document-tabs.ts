export type DocumentTab =
  | "invoices"
  | "purchase-requests"
  | "purchase-orders"
  | "sales-orders"
  | "recurring-invoices"
  | "aging"
  | "collections"
  | "taxes";
export type DocumentTabScope = "sales" | "purchases";
export type DocumentTabDirection = "ltr" | "rtl";

export type DocumentTabPermissions = {
  aging?: boolean;
  collections?: boolean;
  purchaseRequests?: boolean;
  purchaseOrders?: boolean;
  salesOrders?: boolean;
  recurringInvoices?: boolean;
};

// ADR-078: the collections tab exists on the sales side only, beside aging.
// Task 51: purchase requests/orders and sales orders/recurring invoices are
// tabs beside invoices instead of folded sections under the invoice table;
// each keeps the permission that used to gate its section.
export function availableDocumentTabs(permissions: DocumentTabPermissions = {}): DocumentTab[] {
  return [
    "invoices",
    ...(permissions.purchaseRequests ? (["purchase-requests"] as const) : []),
    ...(permissions.purchaseOrders ? (["purchase-orders"] as const) : []),
    ...(permissions.salesOrders ? (["sales-orders"] as const) : []),
    ...(permissions.recurringInvoices ? (["recurring-invoices"] as const) : []),
    ...(permissions.aging ? (["aging"] as const) : []),
    ...(permissions.collections ? (["collections"] as const) : []),
    "taxes",
  ];
}

export function resolveDocumentTab(tab: DocumentTab, available: readonly DocumentTab[]): DocumentTab {
  return available.includes(tab) ? tab : available[0] ?? "invoices";
}

export function nextDocumentTab(
  current: DocumentTab,
  available: readonly DocumentTab[],
  key: string,
  direction: DocumentTabDirection,
) {
  const currentIndex = available.indexOf(current);
  if (currentIndex < 0 || available.length === 0) return null;
  if (key === "Home") return available[0] ?? null;
  if (key === "End") return available.at(-1) ?? null;
  const delta = key === "ArrowRight" ? (direction === "rtl" ? -1 : 1)
    : key === "ArrowLeft" ? (direction === "rtl" ? 1 : -1)
      : null;
  if (delta == null) return null;
  return available[(currentIndex + delta + available.length) % available.length] ?? null;
}

export const documentTabId = (scope: DocumentTabScope, tab: DocumentTab) => `${scope}-documents-tab-${tab}`;
export const documentPanelId = (scope: DocumentTabScope) => `${scope}-documents-panel`;
