import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { localeDictionary as ar } from "./locales/ar.locale";
import { localeDictionary as en } from "./locales/en.locale";
import { localeDictionary as hi } from "./locales/hi.locale";
import { localeDictionary as ur } from "./locales/ur.locale";

// Task 22: every error reason the API can return must have an
// `errors.<REASON>` message in all four locales, because the web UI shows
// that message (see messageForError in ../domain.ts) and falls back to a
// generic one when the key is missing.
//
// The reasons are read from the API source at test time, never from a fixed
// list here, so a new reason without translations fails this test. The
// shapes read are the ones the API uses to surface a reason:
//   - `new SomeError("REASON")`, including ternary branches such as
//     `new SomeError(cond ? "A" : "B")`;
//   - literal `reason: "REASON"` fields;
//   - literal `code: "REASON"` fields in routers and app.ts, which the UI
//     also looks up when no reason is present.
// Reasons built dynamically (for example `PAYMENT_${error.reason}`) cannot
// be read statically; the literal reason they wrap is covered above.

const apiSourceRoot = fileURLToPath(new URL("../../../api/src", import.meta.url));

function apiSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return apiSourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.includes(".test.") ? [path] : [];
  });
}

function errorReasonsFromApiSource(): Set<string> {
  const reasons = new Set<string>();
  for (const file of apiSourceFiles(apiSourceRoot)) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/new [A-Za-z]+Error\(\s*([^;]{0,300}?)\)\s*(?:[;,)]|$)/gs)) {
      for (const literal of match[1].matchAll(/(?:^|[?:])\s*["']([A-Z][A-Z0-9_]{2,})["']/g)) {
        reasons.add(literal[1]);
      }
    }
    for (const match of source.matchAll(/\breason:\s*["']([A-Z][A-Z0-9_]{2,})["']/g)) {
      reasons.add(match[1]);
    }
    if (file.endsWith("-router.ts") || file.endsWith("/app.ts")) {
      for (const match of source.matchAll(/\bcode:\s*["']([A-Z][A-Z0-9_]{2,})["']/g)) {
        reasons.add(match[1]);
      }
    }
  }
  return reasons;
}

describe("API error reason translations", () => {
  it("has an errors.<REASON> message in ar/en/hi/ur for every reason in the API source", () => {
    const reasons = errorReasonsFromApiSource();
    // Guard against the scan silently finding nothing (wrong path, changed
    // layout): the API throws hundreds of reasons today.
    expect(reasons.size).toBeGreaterThan(100);
    const dictionaries = { ar, en, hi, ur } as const;
    const missing: string[] = [];
    for (const reason of [...reasons].sort()) {
      for (const [locale, dictionary] of Object.entries(dictionaries)) {
        const message = (dictionary as Record<string, string>)[`errors.${reason}`];
        if (!message?.trim()) missing.push(`${locale}: errors.${reason}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
