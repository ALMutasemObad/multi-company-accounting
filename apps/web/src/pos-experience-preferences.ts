import { storageKey } from "./branding";

export type PosDisplayMode = "retail" | "tiles";
export type PosContextPanelMode = "expanded" | "collapsed";
export type PosAdvancedMode = "expanded" | "collapsed";
export const posPreferenceKey = (userId: string, companyId: string) =>
  storageKey(`pos-display.v1.${encodeURIComponent(userId)}.${encodeURIComponent(companyId)}`);
export const posContextPanelPreferenceKey = (userId: string, companyId: string) =>
  storageKey(`pos-context-panel.v1.${encodeURIComponent(userId)}.${encodeURIComponent(companyId)}`);

export function readPosDisplayMode(userId: string, companyId: string): PosDisplayMode {
  try { return localStorage.getItem(posPreferenceKey(userId, companyId)) === "tiles" ? "tiles" : "retail"; }
  catch { return "retail"; }
}

export function savePosDisplayMode(userId: string, companyId: string, mode: PosDisplayMode) {
  try { localStorage.setItem(posPreferenceKey(userId, companyId), mode); } catch { /* Optional presentation preference only. */ }
}

export function readPosContextPanelMode(userId: string, companyId: string): PosContextPanelMode {
  try { return localStorage.getItem(posContextPanelPreferenceKey(userId, companyId)) === "collapsed" ? "collapsed" : "expanded"; }
  catch { return "expanded"; }
}

export function savePosContextPanelMode(userId: string, companyId: string, mode: PosContextPanelMode) {
  try { localStorage.setItem(posContextPanelPreferenceKey(userId, companyId), mode); } catch { /* Optional device layout preference only. */ }
}

/** ADR-107: the terminal this browser last sold from. A convenience only; the server checks every sale. */
export const posTerminalPreferenceKey = (userId: string, companyId: string) =>
  storageKey(`pos-terminal.v1.${encodeURIComponent(userId)}.${encodeURIComponent(companyId)}`);

export function readPosTerminal(userId: string, companyId: string) {
  try { return localStorage.getItem(posTerminalPreferenceKey(userId, companyId)); }
  catch { return null; }
}

export function savePosTerminal(userId: string, companyId: string, terminalId: string) {
  try { localStorage.setItem(posTerminalPreferenceKey(userId, companyId), terminalId); } catch { /* Optional device preference only. */ }
}

/** Task 269: advanced POS settings stay folded until this user opens them on this browser. */
export const posAdvancedPreferenceKey = (userId: string, companyId: string) =>
  storageKey(`pos-advanced.v1.${encodeURIComponent(userId)}.${encodeURIComponent(companyId)}`);

export function readPosAdvancedMode(userId: string, companyId: string): PosAdvancedMode {
  try { return localStorage.getItem(posAdvancedPreferenceKey(userId, companyId)) === "expanded" ? "expanded" : "collapsed"; }
  catch { return "collapsed"; }
}

export function savePosAdvancedMode(userId: string, companyId: string, mode: PosAdvancedMode) {
  try { localStorage.setItem(posAdvancedPreferenceKey(userId, companyId), mode); } catch { /* Optional presentation preference only. */ }
}
