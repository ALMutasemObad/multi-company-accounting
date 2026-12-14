import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { sitesFromReport } from "../company-scope-ratchet.mjs";

test("company scope report lines reduce to stable model, operation and file sites", () => {
  const report = [
    "IdempotencyRecord.update without companyId in where at src/platform/idempotent-command-executor.ts:132:38",
    "IdempotencyRecord.update without companyId in where at src/platform/idempotent-command-executor.ts:140:12",
    "FiscalYear.update without companyId in where at FinancialCloseService.closePeriod src/fiscal/financial-close-service.ts:448:27",
    "UserCompany.findFirstOrThrow without companyId in where at tests/financial-close.integration.test.ts:91:50",
    "Account.create without companyId in data at unknown",
  ].join("\n");
  assert.deepEqual(sitesFromReport(report), [
    "FiscalYear.update where @ src/fiscal/financial-close-service.ts",
    "IdempotencyRecord.update where @ src/platform/idempotent-command-executor.ts",
  ]);
});

test("the company scope baseline is sorted and unique", () => {
  const { sites } = JSON.parse(readFileSync(new URL("../company-scope-baseline.json", import.meta.url), "utf8"));
  assert.deepEqual(sites, [...new Set(sites)].sort());
});

test("CI runs the API database suite with the company scope guard and checks the ratchet", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.match(workflow, /MCAP_COMPANY_SCOPE_GUARD: report/u);
  assert.match(workflow, /company-scope-ratchet\.mjs check/u);
});
