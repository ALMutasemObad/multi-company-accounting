import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./ui", () => ({
  Modal: ({ children, title }: { children: React.ReactNode; title: string }) =>
    <section role="dialog" aria-label={title}>{children}</section>,
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) =>
    <button {...props}>{children}</button>,
}));
vi.mock("./i18n", () => ({
  useI18n: () => ({ t: (key: string) => key }),
  localizedReferenceName: (row: { name?: string }) => row.name ?? "",
}));
vi.mock("./ReferenceCombobox", () => ({ ReferenceCombobox: () => <span /> }));

import { PosCart } from "./PosCart";
import { PosShortcutsButton, PosShortcutsDialog } from "./PosShortcuts";
import { createPosBarcodeWedge, resolvePosShortcut } from "./pos-shortcuts";
import type { PosDraftLine } from "./pos-experience-cart";

const page = { editable: false, dialogOpen: false };
const typing = { editable: true, dialogOpen: false };
const dialog = { editable: false, dialogOpen: true };

describe("POS keyboard shortcuts (task 274)", () => {
  it("F2 focuses search, also while typing in a field", () => {
    expect(resolvePosShortcut({ key: "F2" }, page)).toBe("focus-search");
    expect(resolvePosShortcut({ key: "F2" }, typing)).toBe("focus-search");
    expect(resolvePosShortcut({ key: "F2", shiftKey: true }, page)).toBeNull();
    expect(resolvePosShortcut({ key: "F2", repeat: true }, page)).toBeNull();
  });

  it("F9 checks out, also while typing in a field, never on key repeat", () => {
    expect(resolvePosShortcut({ key: "F9" }, page)).toBe("checkout");
    expect(resolvePosShortcut({ key: "F9" }, typing)).toBe("checkout");
    expect(resolvePosShortcut({ key: "F9", repeat: true }, page)).toBeNull();
  });

  it("Esc closes the open window and nothing else is stolen from a dialog", () => {
    expect(resolvePosShortcut({ key: "Escape" }, dialog)).toBe("close-dialog");
    expect(resolvePosShortcut({ key: "Escape" }, { editable: true, dialogOpen: true })).toBe("close-dialog");
    expect(resolvePosShortcut({ key: "Escape" }, page)).toBeNull();
    expect(resolvePosShortcut({ key: "F9" }, dialog)).toBeNull();
    expect(resolvePosShortcut({ key: "F2" }, dialog)).toBeNull();
    expect(resolvePosShortcut({ key: "+", shiftKey: true }, dialog)).toBeNull();
    expect(resolvePosShortcut({ key: "Delete" }, dialog)).toBeNull();
  });

  it("+ and - change the selected line quantity only outside typing fields", () => {
    expect(resolvePosShortcut({ key: "+", shiftKey: true }, page)).toBe("increase-quantity");
    expect(resolvePosShortcut({ key: "-" }, page)).toBe("decrease-quantity");
    expect(resolvePosShortcut({ key: "−" }, page)).toBe("decrease-quantity");
    expect(resolvePosShortcut({ key: "+", shiftKey: true }, typing)).toBeNull();
    expect(resolvePosShortcut({ key: "-" }, typing)).toBeNull();
  });

  it("Delete removes the selected line only outside typing fields; Backspace never does", () => {
    expect(resolvePosShortcut({ key: "Delete" }, page)).toBe("remove-line");
    expect(resolvePosShortcut({ key: "Delete" }, typing)).toBeNull();
    expect(resolvePosShortcut({ key: "Delete", repeat: true }, page)).toBeNull();
    expect(resolvePosShortcut({ key: "Backspace" }, page)).toBeNull();
  });

  it("? and ؟ open the shortcuts list only outside typing fields", () => {
    expect(resolvePosShortcut({ key: "?", shiftKey: true }, page)).toBe("open-shortcuts");
    expect(resolvePosShortcut({ key: "؟", shiftKey: true }, page)).toBe("open-shortcuts");
    expect(resolvePosShortcut({ key: "?", shiftKey: true }, typing)).toBeNull();
  });

  it("never claims browser shortcuts or plain typing", () => {
    for (const event of [
      { key: "f", ctrlKey: true }, { key: "r", ctrlKey: true }, { key: "t", ctrlKey: true },
      { key: "F2", ctrlKey: true }, { key: "F9", metaKey: true }, { key: "Delete", altKey: true },
      { key: "F5" }, { key: "F12" }, { key: "a" }, { key: "5" }, { key: "Enter" }, { key: "Tab" },
    ]) expect(resolvePosShortcut(event, page)).toBeNull();
  });
});

describe("barcode reader burst (task 274)", () => {
  function burst(wedge: ReturnType<typeof createPosBarcodeWedge>, value: string, start: number, gap: number) {
    [...value].forEach((char, index) => wedge.feed(char, start + index * gap));
    return wedge.feed("Enter", start + value.length * gap);
  }

  it("a fast scan ending in Enter is captured whole, dashes included", () => {
    const wedge = createPosBarcodeWedge();
    expect(burst(wedge, "6291041500213", 0, 10)).toBe("6291041500213");
    expect(burst(wedge, "ABC-123+45", 1_000, 15)).toBe("ABC-123+45");
  });

  it("slow human typing and short bursts are not scans", () => {
    const wedge = createPosBarcodeWedge();
    expect(burst(wedge, "6291041500213", 0, 250)).toBeNull();
    expect(burst(wedge, "12", 10_000, 10)).toBeNull();
  });

  it("Enter long after the burst does not submit it, and bursting is visible mid-scan", () => {
    const wedge = createPosBarcodeWedge();
    wedge.feed("6", 0); wedge.feed("2", 10); wedge.feed("9", 20);
    expect(wedge.isBursting(50)).toBe(true);
    expect(wedge.isBursting(500)).toBe(false);
    expect(wedge.feed("Enter", 500)).toBeNull();
  });
});

describe("shortcuts list and selected line rendering (task 274)", () => {
  it("the ؟ button is labelled and the dialog lists every shortcut", () => {
    const button = renderToStaticMarkup(<PosShortcutsButton onOpen={() => undefined} />);
    expect(button).toContain("؟");
    expect(button).toContain('aria-label="pos.shortcuts.open"');
    const dialogHtml = renderToStaticMarkup(<PosShortcutsDialog onClose={() => undefined} />);
    for (const text of ["F2", "F9", "Esc", "Delete", "pos.shortcuts.search", "pos.shortcuts.checkout",
      "pos.shortcuts.closeDialog", "pos.shortcuts.increase", "pos.shortcuts.decrease",
      "pos.shortcuts.removeLine", "pos.shortcuts.barcode"]) {
      expect(dialogHtml).toContain(text);
    }
  });

  it("only the selected cart line is marked as the shortcut target", () => {
    const line = (key: string, description: string): PosDraftLine => ({
      key, inventoryItemId: key, inventoryItemLabel: description, description,
      quantity: "1.000000", unitPrice: "10.0000", discountAmount: "0.0000",
      revenueAccountId: "a", revenueAccountLabel: "Sales", taxRateId: "", taxRateLabel: "",
      priceSource: "profile", profileVersion: 1, profileCurrencyId: "c",
    });
    const html = renderToStaticMarkup(<PosCart lines={[line("1", "Milk"), line("2", "Bread")]}
      blocked={false} currencyCode="SAR" onChange={() => undefined} onRemove={() => undefined}
      selectedKey="2" onSelect={() => undefined} />);
    expect(html.match(/data-selected="true"/g)).toHaveLength(1);
    expect(html).toContain('aria-current="true"');
    expect(html).toContain("pos.shortcuts.selectedLine");
  });

  it("the page wires F2 to the search input, F9 to checkout and scans to the scanner", () => {
    const experience = readFileSync(new URL("./pos-page/PosExperience.tsx", import.meta.url), "utf8");
    const catalog = readFileSync(new URL("./PosCatalog.tsx", import.meta.url), "utf8");
    expect(catalog).toContain('data-pos-search=""');
    expect(catalog).toContain('aria-keyshortcuts="F2"');
    expect(experience).toContain('data-pos-checkout=""');
    expect(experience).toContain('aria-keyshortcuts="F9"');
    expect(experience).toContain("scanner.current?.scan(scanned)");
    expect(experience).toContain("<PosShortcutsButton");
  });
});
