/**
 * Keyboard shortcuts for the POS screen (task 274).
 *
 * Deliberately small and browser-safe: no Ctrl/Meta/Alt combination is ever
 * claimed, so browser shortcuts (find, reload, tab switching, ...) keep
 * working. Plain keys that would collide with typing (+, -, Delete, ?) only
 * act outside editable fields, and while a modal dialog is open only Escape
 * is recognised — the dialog itself owns closing, this module just reports
 * the intent so the page never steals keys from a dialog.
 */
export type PosShortcutAction =
  | "focus-search"
  | "checkout"
  | "close-dialog"
  | "increase-quantity"
  | "decrease-quantity"
  | "remove-line"
  | "open-shortcuts";

export type PosShortcutEvent = {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
};

export type PosShortcutContext = {
  /** Focus is in an input, textarea, select or contentEditable element. */
  editable: boolean;
  /** A modal dialog (session wizard, return panel, shortcuts list) is open. */
  dialogOpen: boolean;
};

export function resolvePosShortcut(
  event: PosShortcutEvent,
  context: PosShortcutContext,
): PosShortcutAction | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (context.dialogOpen) {
    return event.key === "Escape" && !event.shiftKey ? "close-dialog" : null;
  }
  switch (event.key) {
    case "F2":
      return event.shiftKey || event.repeat ? null : "focus-search";
    case "F9":
      return event.shiftKey || event.repeat ? null : "checkout";
    case "Escape":
      return null;
    case "+":
      return context.editable ? null : "increase-quantity";
    case "-":
    case "−":
      return context.editable ? null : "decrease-quantity";
    case "Delete":
      return context.editable || event.shiftKey || event.repeat ? null : "remove-line";
    case "?":
    case "؟":
      return context.editable || event.repeat ? null : "open-shortcuts";
    default:
      return null;
  }
}

/** True when keyboard input belongs to the field, not to POS shortcuts. */
export function isPosEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Barcode readers that act as keyboards type the whole code in a burst and
 * finish with Enter. When focus is not in a field (the cashier clicked a
 * product or a cart line), that burst would otherwise be lost, so it is
 * recognised here by timing: characters arriving within
 * `maxGapMs` of each other form a candidate, and Enter submits it as a scan
 * once it is at least `minLength` characters. Slow human typing never
 * accumulates, and Enter after slow typing keeps its normal meaning.
 */
export const POS_BARCODE_WEDGE_MAX_GAP_MS = 100;
export const POS_BARCODE_WEDGE_MIN_LENGTH = 3;

export type PosBarcodeWedge = {
  /** Feed one key; returns the scanned value when Enter completes a burst. */
  feed: (key: string, now: number) => string | null;
  /** A burst is in progress, so shortcut-looking characters belong to it. */
  isBursting: (now: number) => boolean;
  reset: () => void;
};

export function createPosBarcodeWedge(): PosBarcodeWedge {
  let buffer = "";
  let lastAt = Number.NEGATIVE_INFINITY;
  const reset = () => {
    buffer = "";
    lastAt = Number.NEGATIVE_INFINITY;
  };
  return {
    feed(key, now) {
      if (key === "Enter") {
        const value = buffer.length >= POS_BARCODE_WEDGE_MIN_LENGTH
          && now - lastAt <= POS_BARCODE_WEDGE_MAX_GAP_MS ? buffer : null;
        reset();
        return value;
      }
      if (key.length !== 1) {
        reset();
        return null;
      }
      buffer = now - lastAt <= POS_BARCODE_WEDGE_MAX_GAP_MS ? buffer + key : key;
      lastAt = now;
      return null;
    },
    isBursting(now) {
      return buffer.length > 0 && now - lastAt <= POS_BARCODE_WEDGE_MAX_GAP_MS;
    },
    reset,
  };
}
