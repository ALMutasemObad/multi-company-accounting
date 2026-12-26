import { expect, test } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 130 (#311): supplier create, edit, and archive (deactivate) through
 * the real UI with a mocked API whose state lives only in this test. The
 * mock supplier carries the Supplier contract fields (openapi.yaml).
 * Existing coverage: suppliers only appeared as a reference pick in the
 * purchase specs and in a view-only empty state; no spec managed one.
 */
const permissions = ["suppliers.view", "suppliers.manage", "accounts.view"];
const account = { id: "61", code: "E2E-SU-AP", nameAr: "ذمم دائنة الاختبار", nameEn: "E2E-SU Payables", allowsPosting: true, isActive: true };

test("creates a supplier with a payment address, edits it, archives it, and finds it under Disabled", async ({ page }) => {
  let created = false;
  let active = true;
  let nameEn = "E2E-SU Supplier";
  let phone: string | null = "+966500000130";
  let createBody: Record<string, unknown> | null = null;
  let updateBody: Record<string, unknown> | null = null;
  let deactivateBody: Record<string, unknown> | null = null;
  const mutations: string[] = [];

  const supplier = () => ({
    id: "130",
    payableAccountId: account.id,
    code: "SUP-E2E-0130",
    nameAr: "مورد الاختبار",
    nameEn,
    phone,
    email: "su@example.test",
    taxNumberMasked: "3100********130",
    isActive: active,
    addresses: [{
      id: "231",
      addressType: "PAYMENT",
      line1: "E2E-SU Payment Lane",
      line2: null,
      city: "Riyadh",
      region: null,
      postalCode: null,
      countryCode: "SA",
      isPrimary: true,
    }],
  });

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING", "PURCHASES"],
    handler: async (request, respond) => {
      const { path, method, url, body } = request;
      if (method !== "GET") mutations.push(`${method} ${path}`);
      if (path === "/accounts") { await respond.json({ data: [account], meta: listMeta(1) }); return true; }
      if (path === "/suppliers" && method === "GET") {
        const activeFilter = url.searchParams.get("active");
        let data = created ? [supplier()] : [];
        if (activeFilter !== null) data = data.filter((item) => item.isActive === (activeFilter === "true"));
        await respond.json({ data, meta: listMeta(data.length) });
        return true;
      }
      if (path === "/suppliers" && method === "POST") {
        createBody = body;
        created = true;
        await respond.json(supplier(), 201);
        return true;
      }
      if (path === "/suppliers/130" && method === "GET") { await respond.json(supplier()); return true; }
      if (path === "/suppliers/130" && method === "PATCH") {
        updateBody = body;
        nameEn = String(body.nameEn ?? nameEn);
        phone = (body.phone as string | null) ?? null;
        await respond.json(supplier());
        return true;
      }
      if (path === "/suppliers/130/deactivate" && method === "POST") {
        deactivateBody = body;
        active = false;
        await respond.json(supplier());
        return true;
      }
      return false;
    },
  });

  await page.goto("/#suppliers");
  await expect(page.getByRole("heading", { name: "Suppliers", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New supplier", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Add new supplier" })).toBeVisible();
  await dialog.locator('select[name="payableAccountId"]').selectOption(account.id);
  await dialog.locator('input[name="nameAr"]').fill("مورد الاختبار");
  await dialog.locator('input[name="nameEn"]').fill(nameEn);
  await dialog.locator('input[name="phone"]').fill(phone);
  await dialog.locator('input[name="email"]').fill("su@example.test");
  await dialog.locator('input[name="taxNumber"]').fill("310000000000130");
  await dialog.locator('input[name="addressLine1"]').fill("E2E-SU Payment Lane");
  await dialog.locator('input[name="city"]').fill("Riyadh");
  await dialog.locator('select[name="countryCode"]').selectOption("SA");
  await dialog.getByRole("button", { name: "Save supplier", exact: true }).click();

  await expect(dialog.getByRole("heading", { name: "E2E-SU Supplier" })).toBeVisible();
  await expect(dialog.getByText("E2E-SU Payment Lane", { exact: false })).toBeVisible();
  await expect(dialog).toContainText("3100********130");
  expect(createBody).toEqual({
    payableAccountId: account.id,
    nameAr: "مورد الاختبار",
    nameEn: "E2E-SU Supplier",
    phone: "+966500000130",
    email: "su@example.test",
    taxNumber: "310000000000130",
    addresses: [{
      addressType: "PAYMENT",
      line1: "E2E-SU Payment Lane",
      city: "Riyadh",
      countryCode: "SA",
      isPrimary: true,
    }],
  });

  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Edit supplier" })).toBeVisible();
  await dialog.locator('input[name="nameEn"]').fill("E2E-SU Renamed");
  await dialog.locator('input[name="phone"]').fill("+966500000131");
  await dialog.getByRole("button", { name: "Save supplier", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "E2E-SU Renamed" })).toBeVisible();
  await expect(dialog).toContainText("+966500000131");
  expect(updateBody).toEqual({
    payableAccountId: account.id,
    nameAr: "مورد الاختبار",
    nameEn: "E2E-SU Renamed",
    phone: "+966500000131",
    email: "su@example.test",
  });

  await dialog.getByRole("button", { name: "Disable", exact: true }).click();
  const question = page.getByRole("dialog", { name: "Disable “E2E-SU Renamed”" });
  await expect(question).toBeVisible();
  await question.getByLabel("Reason").fill("E2E-SU archive reason");
  await question.getByRole("button", { name: "Disable", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(deactivateBody).toEqual({ reason: "E2E-SU archive reason" });

  await expect(page.getByText("SUP-E2E-0130", { exact: true })).toHaveCount(0);
  await page.getByLabel("Supplier status", { exact: true }).selectOption("false");
  const row = page.locator("tbody tr").filter({ hasText: "SUP-E2E-0130" });
  await expect(row).toContainText("E2E-SU Renamed");
  await expect(row).toContainText("Disabled");
  await row.getByRole("button", { name: "View", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "E2E-SU Renamed" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Disable", exact: true })).toHaveCount(0);

  expect(mutations).toEqual([
    "POST /suppliers",
    "PATCH /suppliers/130",
    "POST /suppliers/130/deactivate",
  ]);
});
