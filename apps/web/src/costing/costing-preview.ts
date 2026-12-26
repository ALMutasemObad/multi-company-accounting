import { ApiError, api } from "../api";
import { messageForError } from "../domain";

/**
 * One unsaved costing preview. Signed in, it is the company preview behind
 * costing.calculate. On the public calculator page (ADR-170) it is the
 * session-free preview, sent without cookies so no session is ever used.
 */
export type CostingPreview = <T>(body: unknown) => Promise<T>;

export const PUBLIC_COSTING_PREVIEW_URL = "/api/v1/public/costing/preview";

export const signedInCostingPreview: CostingPreview = <T,>(body: unknown) =>
  api<T>("/costing/preview", { method: "POST", body: JSON.stringify(body) });

export const publicCostingPreview: CostingPreview = async <T,>(body: unknown) => {
  const response = await fetch(PUBLIC_COSTING_PREVIEW_URL, {
    method: "POST",
    credentials: "omit",
    cache: "no-store",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const problem = (payload && typeof payload === "object" ? payload : {}) as { code?: unknown; reason?: unknown };
    const code = typeof problem.code === "string" ? problem.code : undefined;
    const reason = typeof problem.reason === "string" ? problem.reason : undefined;
    throw new ApiError(messageForError(code, reason), response.status, code, reason);
  }
  return payload as T;
};
