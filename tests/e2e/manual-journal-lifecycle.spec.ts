import { expect, test } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Manual journal lifecycle (issue #306): create a balanced draft, post it,
 * then reverse it with a reason and a reversal date, through the real UI
 * against a mocked API whose state lives only in this test. Mock bodies
 * carry every required field of their contract schemas (ManualJournal with
 * AccountingDocumentHeader/JournalEntry/JournalLine, Account, FiscalPeriod,
 * Currency, DocumentCommandResult), and the writes are asserted against
 * ManualJournalCreateRequest, PostDocumentRequest and
 * ReverseDocumentRequest. onboarding-and-first-document.spec.ts already
 * creates a first draft journal against the real API; posting and reversal
 * were not covered in tests/e2e, which is what this file adds.
 */
const permissions = [
  "manual_journals.view", "manual_journals.create", "manual_journals.post", "manual_journals.reverse",
  "accounts.view", "fiscal_periods.view", "currencies.view",
];

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

// The page defaults its dates (including the reversal date) to the company's
// local today, not UTC, so derive "today" in the mocked company's timezone;
// a UTC date disagrees for the hours after company-local midnight.
const companyDay = (instant = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-US-u-ca-iso8601-nu-latn", {
    timeZone: e2eCompany.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const value = (type: "year" | "month" | "day") => parts.find((part) => part.type === type)?.value;
  return `${value("year")}-${value("month")}-${value("day")}`;
};

test("creates a balanced draft journal, posts it, then reverses it with a reason", async ({ page }) => {
  const today = companyDay();
  const [year, month] = today.split("-").map(Number) as [number, number];
  const periodStart = isoDay(new Date(Date.UTC(year, month - 1, 1)));
  const periodEnd = isoDay(new Date(Date.UTC(year, month, 0)));

  const account = (id: string, code: string, nameEn: string) => ({
    id, accountTypeId: "1", parentAccountId: null, code,
    nameAr: nameEn, nameEn, level: 2, allowsPosting: true, isControlAccount: false,
    isActive: true, version: 0, sourceTemplateCode: null, sourceTemplateKey: null,
  });

  type Journal = {
    document: Record<string, unknown> & { status: string; version: number };
    entries: Array<Record<string, unknown>>;
  };
  let journal: Journal | null = null;
  const writes: Array<{ path: string; method: string; body: Record<string, unknown>; key: string | undefined }> = [];

  const commandResult = () => ({
    document: journal!.document,
    requestId: "00000000-0000-4000-8000-000000000125",
  });

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING"],
    handler: async (request, respond) => {
      const { path, method, body, headers } = request;
      if (method !== "GET") writes.push({ path, method, body, key: headers["idempotency-key"] });
      if (path === "/manual-journals" && method === "GET") {
        const data = journal ? [journal] : [];
        await respond.json({ data, meta: listMeta(data.length) });
        return true;
      }
      if (path === "/accounts" && method === "GET") {
        const data = [account("21", "1110", "E2E-MJ Cash"), account("22", "4110", "E2E-MJ Revenue")];
        await respond.json({ data, meta: listMeta(data.length) });
        return true;
      }
      if (path === "/fiscal-periods" && method === "GET") {
        await respond.json({
          data: [{
            id: "31", fiscalYearId: "30", periodNumber: month,
            name: "E2E-MJ period", startDate: periodStart, endDate: periodEnd,
            status: "OPEN", closedAt: null, reopenedAt: null, reopenReason: null, version: 0,
          }],
          meta: listMeta(1),
        });
        return true;
      }
      if (path === "/currencies" && method === "GET") {
        await respond.json({
          data: [{
            id: "41", code: "SAR", nameAr: "ريال سعودي", decimals: 2, isBase: true,
            latestExchangeRate: "1.00000000", latestExchangeRateDate: today,
          }],
        });
        return true;
      }
      if (path === "/manual-journals" && method === "POST") {
        const entries = (body.entries as Array<Record<string, unknown>>).map((entry, entryIndex) => ({
          id: String(601 + entryIndex),
          entryNumber: entry.entryNumber,
          entryDate: entry.entryDate,
          description: entry.description,
          reversalOfJournalEntryId: null,
          lines: (entry.lines as Array<Record<string, unknown>>).map((line, lineIndex) => ({
            id: String(701 + lineIndex),
            ...line,
            baseDebitAmount: line.debitAmount,
            baseCreditAmount: line.creditAmount,
          })),
        }));
        journal = {
          document: {
            id: "501", documentType: "MANUAL_JOURNAL", documentNumber: "MJ-E2E-125",
            documentDate: body.documentDate, description: body.description, status: "DRAFT",
            fiscalPeriodId: body.fiscalPeriodId, version: 0, createdBy: "1",
            createdAt: `${today}T08:00:00.000Z`, postedBy: null, postedAt: null,
            reversedByDocumentId: null, branchId: null,
          },
          entries,
        };
        await respond.json(journal, 201);
        return true;
      }
      if (path === "/manual-journals/501" && method === "GET" && journal) {
        await respond.json(journal);
        return true;
      }
      const commandMatch = /^\/manual-journals\/501\/(post|reverse)$/u.exec(path);
      if (commandMatch && method === "POST" && journal) {
        if (body.version !== journal.document.version) {
          await respond.json({ status: 409, code: "CONFLICT", reason: "VERSION_CONFLICT" }, 409);
          return true;
        }
        if (commandMatch[1] === "post") {
          journal.document.status = "POSTED";
          journal.document.postedBy = "1";
          journal.document.postedAt = `${today}T09:00:00.000Z`;
        } else {
          journal.document.status = "REVERSED";
          journal.document.reversedByDocumentId = "502";
        }
        journal.document.version += 1;
        await respond.json(commandResult());
        return true;
      }
      return false;
    },
  });

  const nativeDialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  });

  await page.goto("/#journals");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();
  // exact: the empty state adds an h3 "No manual journals yet", which the
  // substring name match also resolves to (strict mode violation in CI).
  await expect(page.getByRole("heading", { name: "Manual journals", exact: true })).toBeVisible();

  // 1. Create the balanced draft: debit cash, credit revenue, 250.00.
  await page.getByRole("button", { name: "New journal entry", exact: true }).first().click();
  const form = page.getByRole("dialog", { name: "New journal entry" });
  await expect(form).toBeVisible();
  await form.getByLabel("Fiscal period").selectOption("31");
  await form.getByLabel("Document date").fill(today);
  await form.getByLabel("Document description").fill("E2E-MJ lifecycle journal");
  await form.getByLabel("Entry date").fill(today);
  await form.getByLabel("Entry description").fill("E2E-MJ cash sale entry");
  const lines = form.locator(".journal-line:not(.headings)");
  await expect(lines).toHaveCount(2);
  await lines.nth(0).getByLabel("Account", { exact: true }).selectOption("21");
  await lines.nth(1).getByLabel("Account", { exact: true }).selectOption("22");
  await lines.nth(0).getByLabel("Debit", { exact: true }).fill("250");
  await lines.nth(1).getByLabel("Credit", { exact: true }).fill("250");
  await expect(form).toContainText("Total debit");
  await form.getByRole("button", { name: "Save the draft", exact: true }).click();

  const details = page.getByRole("dialog", { name: "Journal MJ-E2E-125" });
  await expect(details).toBeVisible();
  await expect(details).toContainText("Draft");
  expect(writes).toHaveLength(1);
  expect(writes[0]!.path).toBe("/manual-journals");
  expect(writes[0]!.body).toEqual({
    fiscalPeriodId: "31",
    documentDate: today,
    description: "E2E-MJ lifecycle journal",
    entries: [{
      entryNumber: 1,
      entryDate: today,
      description: "E2E-MJ cash sale entry",
      lines: [
        {
          lineNumber: 1, accountId: "21", costCenterId: null, customerId: null, supplierId: null,
          description: null, currencyId: "41", exchangeRate: "1.00000000",
          debitAmount: "250.0000", creditAmount: "0.0000",
        },
        {
          lineNumber: 2, accountId: "22", costCenterId: null, customerId: null, supplierId: null,
          description: null, currencyId: "41", exchangeRate: "1.00000000",
          debitAmount: "0.0000", creditAmount: "250.0000",
        },
      ],
    }],
  });

  // 2. Post it from the details dialog, confirming in the in-app dialog.
  await details.getByRole("button", { name: "Post", exact: true }).click();
  const postQuestion = page.getByRole("dialog", { name: "Post document MJ-E2E-125" });
  await expect(postQuestion).toBeVisible();
  await postQuestion.getByRole("button", { name: "Post", exact: true }).click();

  const row = page.locator("tbody tr").filter({ hasText: "MJ-E2E-125" });
  await expect(row).toContainText("Posted");
  await expect(row).toContainText("E2E-MJ lifecycle journal");
  expect(writes).toHaveLength(2);
  expect(writes[1]!.path).toBe("/manual-journals/501/post");
  expect(writes[1]!.key).toBeTruthy();
  expect(writes[1]!.body).toEqual({ version: 0 });

  // 3. Reopen it and reverse it with a reason; the reversal date defaults
  //    to the company-local today and is sent with the posted version.
  await row.getByRole("button", { name: "MJ-E2E-125", exact: true }).click();
  const postedDetails = page.getByRole("dialog", { name: "Journal MJ-E2E-125" });
  await expect(postedDetails).toContainText("Posted");
  await postedDetails.getByRole("button", { name: "Reverse journal", exact: true }).click();
  const reverseQuestion = page.getByRole("dialog", { name: "Reverse document MJ-E2E-125" });
  await expect(reverseQuestion).toBeVisible();
  await expect(reverseQuestion.getByLabel("Reversal date")).toHaveValue(today);
  await reverseQuestion.getByLabel("Reason").fill("E2E-MJ entered twice");
  await reverseQuestion.getByRole("button", { name: "Reverse document", exact: true }).click();

  await expect(row).toContainText("Reversed");
  expect(nativeDialogs).toEqual([]);
  expect(writes).toHaveLength(3);
  expect(writes[2]!.path).toBe("/manual-journals/501/reverse");
  expect(writes[2]!.key).toBeTruthy();
  expect(writes[2]!.body).toEqual({ version: 1, reason: "E2E-MJ entered twice", reversalDate: today });
});
