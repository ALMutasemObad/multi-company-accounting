import { describe, expect, it } from "vitest";
import { availableDocumentTabs, documentPanelId, documentTabId, nextDocumentTab, resolveDocumentTab } from "./document-tabs";

describe("sales and purchase document tabs", () => {
  it("omits aging and falls back to the first allowed tab", () => {
    const available = availableDocumentTabs();
    expect(available).toEqual(["invoices", "taxes"]);
    expect(resolveDocumentTab("aging", available)).toBe("invoices");
  });

  it("moves in visual direction for LTR and RTL while skipping unavailable tabs", () => {
    const all = availableDocumentTabs({ aging: true });
    const restricted = availableDocumentTabs();
    expect(nextDocumentTab("invoices", all, "ArrowRight", "ltr")).toBe("aging");
    expect(nextDocumentTab("invoices", all, "ArrowLeft", "rtl")).toBe("aging");
    expect(nextDocumentTab("invoices", restricted, "ArrowRight", "ltr")).toBe("taxes");
    expect(nextDocumentTab("invoices", restricted, "ArrowLeft", "rtl")).toBe("taxes");
  });

  it("supports wrapping, Home and End with stable ids", () => {
    const available = availableDocumentTabs({ aging: true });
    expect(nextDocumentTab("taxes", available, "ArrowRight", "ltr")).toBe("invoices");
    expect(nextDocumentTab("aging", available, "Home", "rtl")).toBe("invoices");
    expect(nextDocumentTab("aging", available, "End", "ltr")).toBe("taxes");
    expect(nextDocumentTab("aging", available, "Enter", "ltr")).toBeNull();
    expect(documentTabId("sales", "aging")).toBe("sales-documents-tab-aging");
    expect(documentPanelId("purchases")).toBe("purchases-documents-panel");
  });

  it("adds the collections tab after aging when allowed (ADR-078)", () => {
    expect(availableDocumentTabs({ aging: true, collections: true })).toEqual(["invoices", "aging", "collections", "taxes"]);
    expect(availableDocumentTabs({ collections: true })).toEqual(["invoices", "collections", "taxes"]);
    expect(resolveDocumentTab("collections", availableDocumentTabs({ aging: true }))).toBe("invoices");
  });

  it("puts purchase requests and orders beside invoices, each behind its own permission (task 51)", () => {
    expect(availableDocumentTabs({ purchaseRequests: true, purchaseOrders: true, aging: true }))
      .toEqual(["invoices", "purchase-requests", "purchase-orders", "aging", "taxes"]);
    expect(availableDocumentTabs({ purchaseOrders: true })).toEqual(["invoices", "purchase-orders", "taxes"]);
    expect(resolveDocumentTab("purchase-requests", availableDocumentTabs({ purchaseOrders: true }))).toBe("invoices");
    const available = availableDocumentTabs({ purchaseRequests: true, purchaseOrders: true });
    expect(nextDocumentTab("invoices", available, "ArrowRight", "ltr")).toBe("purchase-requests");
    expect(nextDocumentTab("purchase-requests", available, "ArrowLeft", "rtl")).toBe("purchase-orders");
    expect(documentTabId("purchases", "purchase-orders")).toBe("purchases-documents-tab-purchase-orders");
  });

  it("puts sales orders and recurring invoices beside invoices, each behind its own permission (task 51)", () => {
    expect(availableDocumentTabs({ salesOrders: true, recurringInvoices: true, aging: true, collections: true }))
      .toEqual(["invoices", "sales-orders", "recurring-invoices", "aging", "collections", "taxes"]);
    expect(availableDocumentTabs({ recurringInvoices: true })).toEqual(["invoices", "recurring-invoices", "taxes"]);
    expect(resolveDocumentTab("sales-orders", availableDocumentTabs({ recurringInvoices: true }))).toBe("invoices");
    const available = availableDocumentTabs({ salesOrders: true, recurringInvoices: true });
    expect(nextDocumentTab("sales-orders", available, "ArrowRight", "ltr")).toBe("recurring-invoices");
    expect(nextDocumentTab("recurring-invoices", available, "ArrowRight", "ltr")).toBe("taxes");
    expect(documentTabId("sales", "recurring-invoices")).toBe("sales-documents-tab-recurring-invoices");
  });
});
