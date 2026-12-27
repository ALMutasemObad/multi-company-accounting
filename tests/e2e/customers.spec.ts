import { expect, test } from "@playwright/test";
import { listMeta, mockWave4Api } from "./wave4-api-mock.js";

/**
 * Task 129 (#310): customer create, edit, and archive (deactivate) through
 * the real UI with a mocked API whose state lives only in this test. The
 * mock customer carries the Customer contract fields (openapi.yaml).
 * Collections are out of scope: no collection endpoint may be called.
 * Existing coverage: tests/visual/customer-details-practical-maturity covers
 * the manage lifecycle with an initial address, address CRUD, and view-only
 * boundaries; this spec covers what it does not — creating without an
 * address or tax number, clearing contact fields on edit, and finding the
 * archived customer again through the status filter and search.
 */
const permissions = ["customers.view", "customers.manage", "accounts.view"];
const account = { id: "21", code: "E2E-CU-AR", nameAr: "ذمم مدينة الاختبار", nameEn: "E2E-CU Receivables", allowsPosting: true, isActive: true };

test("creates a customer without address or tax number, clears contact fields on edit, archives, and finds it under Disabled", async ({ page }) => {
  let created = false;
  let active = true;
  let nameEn = "E2E-CU Customer";
  let phone: string | null = "+966500000129";
  let email: string | null = "cu@example.test";
  let createBody: Record<string, unknown> | null = null;
  let updateBody: Record<string, unknown> | null = null;
  let deactivateBody: Record<string, unknown> | null = null;
  const mutations: string[] = [];
  const collectionCalls: string[] = [];

  const customer = () => ({
    id: "129",
    receivableAccountId: account.id,
    code: "CUS-E2E-0129",
    nameAr: "عميل الاختبار",
    nameEn,
    phone,
    email,
    taxNumberMasked: null,
    isActive: active,
    addresses: [],
  });

  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING", "SALES"],
    handler: async (request, respond) => {
      const { path, method, url, body } = request;
      if (path.includes("collection")) collectionCalls.push(`${method} ${path}`);
      if (method !== "GET") mutations.push(`${method} ${path}`);
      if (path === "/accounts") { await respond.json({ data: [account], meta: listMeta(1) }); return true; }
      if (path === "/customers" && method === "GET") {
        const activeFilter = url.searchParams.get("active");
        const search = url.searchParams.get("search") ?? "";
        let data = created ? [customer()] : [];
        if (activeFilter !== null) data = data.filter((item) => item.isActive === (activeFilter === "true"));
        if (search) data = data.filter((item) => item.code.includes(search) || (item.nameEn ?? "").includes(search));
        await respond.json({ data, meta: listMeta(data.length) });
        return true;
      }
      if (path === "/customers" && method === "POST") {
        createBody = body;
        created = true;
        await respond.json(customer(), 201);
        return true;
      }
      if (path === "/customers/129" && method === "GET") { await respond.json(customer()); return true; }
      if (path === "/customers/129" && method === "PATCH") {
        updateBody = body;
        nameEn = String(body.nameEn ?? nameEn);
        phone = (body.phone as string | null) ?? null;
        email = (body.email as string | null) ?? null;
        await respond.json(customer());
        return true;
      }
      if (path === "/customers/129/deactivate" && method === "POST") {
        deactivateBody = body;
        active = false;
        await respond.json(customer());
        return true;
      }
      return false;
    },
  });

  await page.goto("/#customers");
  await expect(page.getByRole("heading", { name: "Customers", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New customer", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Add new customer" })).toBeVisible();
  await dialog.locator('select[name="receivableAccountId"]').selectOption(account.id);
  await dialog.locator('input[name="nameAr"]').fill("عميل الاختبار");
  await dialog.locator('input[name="nameEn"]').fill(nameEn);
  await dialog.locator('input[name="phone"]').fill(phone);
  await dialog.locator('input[name="email"]').fill(email);
  // Tax number and the initial address stay empty on purpose.
  await dialog.getByRole("button", { name: "Save customer", exact: true }).click();

  await expect(dialog.getByRole("heading", { name: "E2E-CU Customer" })).toBeVisible();
  await expect(dialog.getByText("There are no registered addresses for this customer.")).toBeVisible();
  expect(createBody).toEqual({
    receivableAccountId: account.id,
    nameAr: "عميل الاختبار",
    nameEn: "E2E-CU Customer",
    phone: "+966500000129",
    email: "cu@example.test",
  });

  // Clearing phone and email on edit sends nulls, not empty strings, and the
  // untouched tax number is not resent.
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Edit customer" })).toBeVisible();
  await dialog.locator('input[name="nameEn"]').fill("E2E-CU Renamed");
  await dialog.locator('input[name="phone"]').fill("");
  await dialog.locator('input[name="email"]').fill("");
  await dialog.getByRole("button", { name: "Save customer", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "E2E-CU Renamed" })).toBeVisible();
  await expect(dialog).toContainText("Not registered");
  expect(updateBody).toEqual({
    receivableAccountId: account.id,
    nameAr: "عميل الاختبار",
    nameEn: "E2E-CU Renamed",
    phone: null,
    email: null,
  });

  // Archiving asks for a reason in the in-app dialog.
  await dialog.getByRole("button", { name: "Disable", exact: true }).click();
  const question = page.getByRole("dialog", { name: "Disable “E2E-CU Renamed”" });
  await expect(question).toBeVisible();
  await question.getByLabel("Reason").fill("E2E-CU archive reason");
  await question.getByRole("button", { name: "Disable", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(deactivateBody).toEqual({ reason: "E2E-CU archive reason" });

  // Gone from the default Active list, back under Disabled, and searchable.
  await expect(page.getByText("CUS-E2E-0129", { exact: true })).toHaveCount(0);
  await page.getByLabel("Customer status", { exact: true }).selectOption("false");
  const row = page.locator("tbody tr").filter({ hasText: "CUS-E2E-0129" });
  await expect(row).toContainText("E2E-CU Renamed");
  await expect(row).toContainText("Disabled");
  await page.getByRole("textbox", { name: "Find a customer", exact: true }).fill("CUS-E2E-0129");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "View", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "E2E-CU Renamed" })).toBeVisible();
  // An archived customer offers no second Disable.
  await expect(dialog.getByRole("button", { name: "Disable", exact: true })).toHaveCount(0);

  expect(mutations).toEqual([
    "POST /customers",
    "PATCH /customers/129",
    "POST /customers/129/deactivate",
  ]);
  expect(collectionCalls).toEqual([]);
});

test("creates a customer on the company default receivable account when none is chosen (ADR-023 ADM-4)", async ({ page }) => {
  let createBody: Record<string, unknown> | null = null;
  await mockWave4Api(page, {
    permissions,
    modules: ["CORE_ACCOUNTING", "SALES"],
    handler: async (request, respond) => {
      const { path, method, body } = request;
      if (path === "/accounts") { await respond.json({ data: [account], meta: listMeta(1) }); return true; }
      if (path === "/customers" && method === "GET") { await respond.json({ data: [], meta: listMeta(0) }); return true; }
      if (path === "/customers" && method === "POST") {
        createBody = body;
        await respond.json({
          id: "130", receivableAccountId: account.id, code: "CUS-E2E-0130", nameAr: "عميل افتراضي",
          nameEn: null, phone: null, email: null, taxNumberMasked: null, isActive: true, addresses: [],
        }, 201);
        return true;
      }
      if (path === "/customers/130" && method === "GET") {
        await respond.json({
          id: "130", receivableAccountId: account.id, code: "CUS-E2E-0130", nameAr: "عميل افتراضي",
          nameEn: null, phone: null, email: null, taxNumberMasked: null, isActive: true, addresses: [],
        });
        return true;
      }
      return false;
    },
  });

  await page.goto("/#customers");
  await page.getByRole("button", { name: "New customer", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const accountSelect = dialog.locator('select[name="receivableAccountId"]');
  await expect(accountSelect).toHaveValue("");
  await expect(accountSelect.locator("option").first()).toHaveText("Company default receivable account");
  await dialog.locator('input[name="nameAr"]').fill("عميل افتراضي");
  await dialog.getByRole("button", { name: "Save customer", exact: true }).click();
  await expect.poll(() => createBody).not.toBeNull();
  expect(createBody).not.toHaveProperty("receivableAccountId");
  expect(createBody).toMatchObject({ nameAr: "عميل افتراضي" });
});
