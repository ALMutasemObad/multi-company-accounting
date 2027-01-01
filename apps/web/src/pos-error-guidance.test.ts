import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { localeDictionary as ar } from "./i18n/locales/ar.locale";
import { localeDictionary as en } from "./i18n/locales/en.locale";
import { localeDictionary as hi } from "./i18n/locales/hi.locale";
import { localeDictionary as ur } from "./i18n/locales/ur.locale";
import { POS_ERROR_CODES, POS_ERROR_FIX, posErrorFixKind } from "./pos-error-guidance";
import { POS_RECOVERY_REJECTION_REASONS } from "./pos-recovery-model";

// Task 271 acceptance: every checkout-rejection and PosError code has an
// understandable message in ar/en/ur/hi, no raw code is shown to the user,
// and missing-setup codes name the place that fixes them. Codes are read
// from the API sources at test time, so a new code without guidance or
// translations fails here instead of reaching a cashier as a raw code or
// a generic fallback.

const apiFile = (path: string) => readFileSync(fileURLToPath(new URL(`../../api/src/${path}`, import.meta.url)), "utf8");
const literals = (source: string) => [...source.matchAll(/"([A-Z][A-Z0-9_]{2,})"/g)].map(match => match[1]!);

function apiPosCodes(): Set<string> {
  const codes = new Set<string>(POS_RECOVERY_REJECTION_REASONS);
  // PosErrorReason literals; the template member expands below.
  for (const code of literals(apiFile("pos/pos-error.ts"))) codes.add(code);
  const accrual = apiFile("core-accounting/source-accruals/source-accrual-port.ts");
  const failureUnion = accrual.slice(accrual.indexOf("SourceAccrualFailure ="), accrual.indexOf(";", accrual.indexOf("SourceAccrualFailure =")));
  for (const failure of literals(failureUnion)) codes.add(`SHIFT_VARIANCE_${failure}`);
  return codes;
}

describe("POS error guidance (task 271)", () => {
  it("covers exactly the checkout-rejection and PosError codes from the API source", () => {
    const expected = apiPosCodes();
    expect(expected.size).toBeGreaterThan(50);
    expect([...POS_ERROR_CODES].sort()).toEqual([...expected].sort());
  });

  it("has a non-generic message in ar/en/ur/hi for every code, never the raw code", () => {
    const dictionaries = { ar, en, hi, ur } as const;
    const problems: string[] = [];
    for (const code of POS_ERROR_CODES) {
      for (const [locale, dictionary] of Object.entries(dictionaries)) {
        const messages = dictionary as Record<string, string>;
        const message = messages[`errors.${code}`];
        if (!message?.trim()) problems.push(`${locale}: missing errors.${code}`);
        else if (message.includes(code)) problems.push(`${locale}: errors.${code} shows the raw code`);
        else if (message === messages["errors.DEFAULT"]) problems.push(`${locale}: errors.${code} is only the generic fallback`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("points each missing-setup refusal at the place that fixes it", () => {
    // No terminal, no warehouse, no payment method, no open shift.
    expect(posErrorFixKind("INVALID_TERMINAL_WAREHOUSE")).toBe("terminal");
    expect(posErrorFixKind("INVALID_TERMINAL_CASH_ACCOUNT")).toBe("terminal");
    expect(posErrorFixKind("TERMINAL_DRAWER_TAKEN")).toBe("terminal");
    expect(posErrorFixKind("WAREHOUSE_REQUIRED")).toBe("warehouse");
    expect(posErrorFixKind("INVALID_WAREHOUSE")).toBe("warehouse");
    expect(posErrorFixKind("INVALID_PAYMENT_METHOD")).toBe("paymentMethod");
    expect(posErrorFixKind("SHIFT_REQUIRED")).toBe("shift");
    expect(posErrorFixKind("SHIFT_NOT_OPEN")).toBe("shift");
    expect(posErrorFixKind("INVALID_CASH_BANK_ACCOUNT")).toBe("cashAccount");
    // Non-setup refusals change the cart/data, so no setup button is offered.
    expect(posErrorFixKind("INSUFFICIENT_STOCK")).toBeNull();
    expect(posErrorFixKind("INVALID_TOTAL")).toBeNull();
    expect(posErrorFixKind("SOMETHING_UNKNOWN")).toBeNull();
    expect(posErrorFixKind(undefined)).toBeNull();
    const setupCodes = POS_ERROR_CODES.filter(code => POS_ERROR_FIX[code] !== null);
    expect(setupCodes.length).toBeGreaterThanOrEqual(20);
  });
});
