import { expect, test } from "@playwright/test";
import { e2eCompany } from "./auth-me-mock.js";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Chart of accounts (issue #307): add a postable child account under a
 * group account, edit it, then disable it with a reason, through the real
 * UI against a mocked API whose state lives only in this test. Every mock
 * body carries all required fields of its contract schema (Account,
 * AccountType, DefaultChartTemplateStatus); the writes are asserted
 * field-for-field against AccountCreateRequest, AccountUpdateRequest
 * (expectedVersion included) and AccountVersionReasonRequest. No other
 * e2e spec covered /accounts before this file (searched tests/e2e for
 * "chart of accounts" / "/accounts": no hits).
 */
const permissions = ["accounts.view", "accounts.create", "accounts.update", "accounts.deactivate"];

type Account = {
  id: string;
  accountTypeId: string;
  parentAccountId: string | null;
  code: string;
  nameAr: string;
  nameEn: string | null;
  level: number;
  allowsPosting: boolean;
  isControlAccount: boolean;
  isActive: boolean;
  version: number;
  sourceTemplateCode: string | null;
  sourceTemplateKey: string | null;
};

test("adds a postable account under a group, edits it, then disables it with a reason", async ({ page }) => {
  const accounts: Account[] = [
    {
      id: "11", accountTypeId: "1", parentAccountId: null, code: "1100",
      nameAr: "الأصول المتداولة", nameEn: "E2E-COA Current assets", level: 1,
      allowsPosting: false, isControlAccount: false, isActive: true, version: 3,
      sourceTemplateCode: null, sourceTemplateKey: null,
    },
  ];
  const writes: Array<{ path: string; method: string; body: Record<string, unknown> }> = [];

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING"],
    handler: async (request, respond) => {
      const { path, method, body } = request;
      if (method !== "GET") writes.push({ path, method, body });
      if (path === "/accounts" && method === "GET") {
        await respond.json({ data: accounts, meta: listMeta(accounts.length) });
        return true;
      }
      if (path === "/account-types" && method === "GET") {
        await respond.json({
          data: [{ id: "1", code: "ASSET", nameAr: "أصول", class: "ASSET", normalBalance: "DEBIT" }],
        });
        return true;
      }
      if (path === "/accounts/default-template" && method === "GET") {
        await respond.json({
          templateCode: "SMALL_BUSINESS_GENERAL", version: 1, nameAr: "دليل الحسابات الافتراضي",
          total: 1, matched: 1, missing: 0, inactive: 0, conflicts: 0, canApply: false,
        });
        return true;
      }
      if (path === "/accounts" && method === "POST") {
        const created: Account = {
          id: "12",
          accountTypeId: String(body.accountTypeId),
          parentAccountId: (body.parentAccountId as string | null) ?? null,
          code: String(body.code),
          nameAr: String(body.nameAr),
          nameEn: (body.nameEn as string | null) ?? null,
          level: body.parentAccountId ? 2 : 1,
          allowsPosting: Boolean(body.allowsPosting),
          isControlAccount: Boolean(body.isControlAccount),
          isActive: true,
          version: 0,
          sourceTemplateCode: null,
          sourceTemplateKey: null,
        };
        accounts.push(created);
        await respond.json(created, 201);
        return true;
      }
      const accountMatch = /^\/accounts\/(\d+)(\/deactivate)?$/u.exec(path);
      if (accountMatch && (method === "PATCH" || method === "POST")) {
        const account = accounts.find((candidate) => candidate.id === accountMatch[1]);
        if (!account || body.expectedVersion !== account.version) {
          await respond.json({ status: 409, code: "CONFLICT", reason: "VERSION_CONFLICT" }, 409);
          return true;
        }
        if (accountMatch[2]) {
          account.isActive = false;
        } else {
          account.code = String(body.code);
          account.nameAr = String(body.nameAr);
          account.nameEn = (body.nameEn as string | null) ?? null;
          account.allowsPosting = Boolean(body.allowsPosting);
          account.isControlAccount = Boolean(body.isControlAccount);
          account.parentAccountId = (body.parentAccountId as string | null) ?? null;
          account.accountTypeId = String(body.accountTypeId);
        }
        account.version += 1;
        await respond.json(account);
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

  await page.goto("/#accounts");
  await expect(page.getByText(e2eCompany.name).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Chart of accounts and cost centers" })).toBeVisible();
  const groupRow = page.locator("tbody tr").filter({ hasText: "E2E-COA Current assets" });
  await expect(groupRow).toContainText("1100");
  await expect(groupRow).toContainText("Group account");
  await expect(groupRow).toContainText("Active");

  // 1. Add a postable child under the group account.
  await page.getByRole("button", { name: "New account", exact: true }).click();
  const form = page.getByRole("dialog");
  await expect(form.getByRole("heading", { name: "New account" })).toBeVisible();
  await form.getByLabel("Code", { exact: true }).fill("1110");
  await form.getByLabel("Arabic name").fill("صندوق الفرع");
  await form.getByLabel("English name").fill("E2E-COA Branch cash");
  await form.getByLabel("Parent account").selectOption("11");
  await form.getByLabel("Directly postable").check();
  await form.getByRole("button", { name: "Save", exact: true }).click();

  const row = page.locator("tbody tr").filter({ hasText: "E2E-COA Branch cash" });
  await expect(row).toContainText("1110");
  await expect(row).toContainText("Postable");
  await expect(row).toContainText("Active");
  expect(writes).toHaveLength(1);
  expect(writes[0]).toEqual({
    path: "/accounts",
    method: "POST",
    body: {
      accountTypeId: "1",
      parentAccountId: "11",
      code: "1110",
      nameAr: "صندوق الفرع",
      nameEn: "E2E-COA Branch cash",
      allowsPosting: true,
      isControlAccount: false,
    },
  });

  // 2. Edit the new account: the update carries its current version.
  await row.getByRole("button", { name: "Edit", exact: true }).click();
  const editForm = page.getByRole("dialog");
  await expect(editForm.getByRole("heading", { name: "Edit account" })).toBeVisible();
  await expect(editForm.getByLabel("Code", { exact: true })).toHaveValue("1110");
  await editForm.getByLabel("English name").fill("E2E-COA Branch cash drawer");
  await editForm.getByRole("button", { name: "Save", exact: true }).click();

  const editedRow = page.locator("tbody tr").filter({ hasText: "E2E-COA Branch cash drawer" });
  await expect(editedRow).toContainText("1110");
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual({
    path: "/accounts/12",
    method: "PATCH",
    body: {
      accountTypeId: "1",
      parentAccountId: "11",
      code: "1110",
      nameAr: "صندوق الفرع",
      nameEn: "E2E-COA Branch cash drawer",
      allowsPosting: true,
      isControlAccount: false,
      expectedVersion: 0,
    },
  });

  // 3. Disable it with a reason in the in-app dialog; the row stays in the
  //    tree marked Disabled and loses its Disable action.
  await editedRow.getByRole("button", { name: "Disable", exact: true }).click();
  const question = page.getByRole("dialog", { name: /Disable E2E-COA Branch cash drawer/u });
  await expect(question).toBeVisible();
  await question.getByLabel("Reason").fill("E2E-COA drawer closed");
  await question.getByRole("button", { name: "Disable", exact: true }).click();

  await expect(editedRow).toContainText("Disabled");
  await expect(editedRow.getByRole("button", { name: "Disable", exact: true })).toHaveCount(0);
  expect(nativeDialogs).toEqual([]);
  expect(writes).toHaveLength(3);
  expect(writes[2]).toEqual({
    path: "/accounts/12/deactivate",
    method: "POST",
    body: { reason: "E2E-COA drawer closed", expectedVersion: 1 },
  });
});
