import { expect, test } from "@playwright/test";
import { authenticatedCsrfResponse, authMeResponse, e2eCompany } from "./auth-me-mock.js";

// ADR-037/ADR-038/ADR-046/ADR-047: a category and an asset card are created,
// the card is scanned in a field count and the count completed, a monthly
// depreciation run is previewed, drafted, posted and reversed (the latest
// posted run), and the asset is then sold through a disposal that only posts
// after approval, leaving the card DISPOSED. The API is mocked with the real
// OpenAPI shapes; the UI is the real one. The approval decision itself lives
// in the approvals inbox, so the mock flips PENDING to APPROVED on the list
// fetch after the one that first shows it pending, as another user deciding.
const meta = (total: number) => ({ page: 1, pageSize: 100, total, totalPages: total ? 1 : 0 });
const permissions = [
  "warehouses.view",
  "branches.view",
  "accounts.view",
  "fixed_assets.view",
  "fixed_assets.manage",
  "fixed_assets.depreciate",
  "fixed_assets.dispose",
  "fixed_asset_counts.enter",
  "fixed_asset_counts.manage",
];

const branch = { id: "7", code: "E2E-FA-HQ", nameAr: "الفرع الرئيسي", nameEn: "E2E-FA Head office", address: null, isHeadOffice: true, isActive: true, version: 0 };
const account = (id: string, code: string, nameEn: string) => ({
  id, accountTypeId: "1", parentAccountId: null, code, nameAr: nameEn, nameEn,
  level: 3, allowsPosting: true, isControlAccount: false, isActive: true, version: 0,
  sourceTemplateCode: null, sourceTemplateKey: null,
});
const assetAccount = account("61", "E2E-FA-ACC-ASSET", "E2E-FA Equipment account");
const accumulatedAccount = account("62", "E2E-FA-ACC-ACCUM", "E2E-FA Accumulated depreciation");
const expenseAccount = account("63", "E2E-FA-ACC-EXP", "E2E-FA Depreciation expense");
const gainLossAccount = account("64", "E2E-FA-ACC-GL", "E2E-FA Disposal gain loss");
const reference = (value: { id: string; code: string; nameAr: string; nameEn: string | null }) =>
  ({ id: value.id, code: value.code, nameAr: value.nameAr, nameEn: value.nameEn });

test("creates a category and asset card, counts it by scan, previews/drafts/posts/reverses monthly depreciation, then sells it after approval and the card is disposed", async ({ page }) => {
  let category: Record<string, unknown> | null = null;
  let assetStatus: "IN_USE" | "DISPOSED" = "IN_USE";
  let assetCreated = false;
  let countStatus: "OPEN" | "COMPLETED" = "OPEN";
  let countCreated = false;
  let scanned = false;
  let runStatus: "DRAFT" | "POSTED" | "REVERSED" | null = null;
  let runVersion = 0;
  let disposalCreated = false;
  let approvalStatus: "NOT_REQUESTED" | "PENDING" | "APPROVED" = "NOT_REQUESTED";
  let disposalPosted = false;
  let pendingListFetches = 0;
  const mutations: string[] = [];
  const bodies: Record<string, unknown> = {};
  const idempotencyKeys: Record<string, string | null> = {};
  // ADR-131: post and reverse are asked in the in-app dialog; a native dialog is a regression.
  const nativeDialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  });

  const categoryBody = () => category;
  const asset = () => ({
    id: "71", code: "FA-E2E-0001",
    branch: reference(branch),
    category: { id: "51", code: "FAC-E2E-0001", nameAr: "معدات الاختبار", nameEn: "E2E-FA Equipment" },
    nameAr: "حاسوب الاختبار", nameEn: "E2E-FA Laptop", description: null, serialNumber: "E2E-FA-SN-1",
    acquisitionDate: "2026-01-15", acquisitionCost: "12000.0000",
    depreciationStartDate: null, usefulLifeMonths: null, residualValue: "0.0000", openingAccumulatedDepreciation: "0.0000",
    location: "E2E-FA Office 1", custodianName: "E2E-FA Custodian",
    status: assetStatus, voidReason: null, version: 0,
  });
  const countLine = () => ({
    id: "81",
    asset: { id: "71", code: "FA-E2E-0001", nameAr: "حاسوب الاختبار", nameEn: "E2E-FA Laptop", serialNumber: "E2E-FA-SN-1", status: assetStatus },
    inScope: true, expectedLocation: "E2E-FA Office 1", expectedCustodian: "E2E-FA Custodian",
    result: scanned ? "FOUND" : "PENDING",
    observedLocation: scanned ? "E2E-FA Office 1" : null, observedCustodian: null,
    unregisteredDescription: null, unregisteredSerial: null, note: null,
    scannedAt: scanned ? "2026-02-10T09:00:00.000Z" : null,
  });
  const count = () => ({
    id: "91", code: "FACNT-E2E-0001", branch: reference(branch), category: null, locationFilter: null, notes: null,
    status: countStatus, applyMoves: false, cancelReason: null,
    openedAt: "2026-02-10T08:00:00.000Z", completedAt: countStatus === "COMPLETED" ? "2026-02-10T10:00:00.000Z" : null,
    version: countStatus === "COMPLETED" ? 1 : 0,
    summary: { expected: 1, pending: scanned ? 0 : 1, found: scanned ? 1 : 0, foundElsewhere: 0, missing: 0, unregistered: 0, outOfScope: 0 },
    lines: [countLine()],
  });
  const run = () => ({
    id: "101", month: "2026-02", assetCount: 1, totalAmount: "200.0000",
    document: { id: "111", documentNumber: "DEP-E2E-2026-02", documentDate: "2026-02-28", status: runStatus, version: runVersion },
  });
  const disposal = () => ({
    id: "121",
    fixedAsset: { id: "71", code: "FA-E2E-0001", nameAr: "حاسوب الاختبار", nameEn: "E2E-FA Laptop" },
    disposalKind: "SALE", proceeds: "9000.0000",
    proceedsAccount: reference(assetAccount), gainLossAccount: reference(gainLossAccount),
    cost: "12000.0000", accumulatedDepreciation: "0.0000", netBookValue: "12000.0000", gainLoss: "-3000.0000",
    approvalStatus, rejectionReason: null, notes: null,
    document: {
      id: "131", documentNumber: "DISP-E2E-0001", documentDate: "2026-03-15",
      status: disposalPosted ? "POSTED" : "DRAFT", version: disposalPosted ? 1 : 0,
    },
  });

  await page.addInitScript(() => localStorage.setItem("mcap.locale", "en"));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/u, "");
    const method = request.method();
    const json = (body: unknown, statusCode = 200) => route.fulfill({ status: statusCode, contentType: "application/json", body: JSON.stringify(body) });
    if (method !== "GET" && !path.startsWith("/auth/")) mutations.push(`${method} ${path}`);

    if (path === "/auth/csrf") return json(authenticatedCsrfResponse());
    if (path === "/auth/companies") return json({ data: [e2eCompany] });
    if (path === "/auth/me") return json(authMeResponse(permissions, ["CORE_ACCOUNTING", "INVENTORY", "APPROVALS"]));
    if (path === "/auth/context") return route.fulfill({ status: 204, body: "" });
    if (path === "/branches") return json({ data: [branch], meta: meta(1) });
    if (path === "/warehouses") return json({ data: [], meta: meta(0) });
    if (path === "/accounts") {
      const classes = url.searchParams.get("accountClasses") ?? "";
      const data = classes === "ASSET" ? [assetAccount, accumulatedAccount]
        : classes === "EXPENSE" ? [expenseAccount]
          : [gainLossAccount, expenseAccount];
      return json({ data, meta: meta(data.length) });
    }

    if (path === "/fixed-asset-categories" && method === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      bodies.category = body;
      category = {
        id: "51", code: "FAC-E2E-0001", nameAr: body.nameAr, nameEn: body.nameEn,
        assetAccount: reference(assetAccount),
        accumulatedDepreciationAccount: reference(accumulatedAccount),
        depreciationExpenseAccount: reference(expenseAccount),
        usefulLifeMonths: body.usefulLifeMonths, isActive: true, version: 0,
      };
      return json(categoryBody(), 201);
    }
    if (path === "/fixed-asset-categories") return json({ data: category ? [category] : [], meta: meta(category ? 1 : 0) });

    if (path === "/fixed-assets" && method === "POST") {
      bodies.asset = request.postDataJSON();
      assetCreated = true;
      return json(asset(), 201);
    }
    if (path === "/fixed-assets") return json({ data: assetCreated ? [asset()] : [], meta: meta(assetCreated ? 1 : 0) });

    if (path === "/fixed-asset-counts" && method === "POST") {
      bodies.countOpen = request.postDataJSON();
      countCreated = true;
      return json(count(), 201);
    }
    if (path === "/fixed-asset-counts") {
      const { lines: _lines, ...summaryRow } = count();
      return json({ data: countCreated ? [summaryRow] : [], meta: meta(countCreated ? 1 : 0) });
    }
    if (path === "/fixed-asset-counts/91") return json(count());
    if (path === "/fixed-asset-counts/91/scans" && method === "POST") {
      bodies.scan = request.postDataJSON();
      scanned = true;
      return json(countLine(), 201);
    }
    if (path === "/fixed-asset-counts/91/complete" && method === "POST") {
      bodies.countComplete = request.postDataJSON();
      countStatus = "COMPLETED";
      return json({ ...count(), moved: [], skipped: [] });
    }

    if (path === "/fixed-asset-depreciation-runs/preview") {
      bodies.previewMonth = url.searchParams.get("month");
      return json({
        month: "2026-02", documentDate: "2026-02-28", assetCount: 1, totalAmount: "200.0000",
        lines: [{
          fixedAsset: { id: "71", code: "FA-E2E-0001", nameAr: "حاسوب الاختبار", nameEn: "E2E-FA Laptop" },
          amount: "200.0000", accumulatedBefore: "0.0000", remainingMonthsBefore: 60,
        }],
        skipped: [],
      });
    }
    if (path === "/fixed-asset-depreciation-runs" && method === "POST") {
      bodies.runCreate = request.postDataJSON();
      runStatus = "DRAFT";
      return json(run(), 201);
    }
    if (path === "/fixed-asset-depreciation-runs") return json({ data: runStatus ? [run()] : [], meta: meta(runStatus ? 1 : 0) });
    if (path === "/fixed-asset-depreciation-runs/101/post" && method === "POST") {
      bodies.runPost = request.postDataJSON();
      idempotencyKeys.runPost = request.headers()["idempotency-key"] ?? null;
      runStatus = "POSTED";
      runVersion = 1;
      return json(run());
    }
    if (path === "/fixed-asset-depreciation-runs/101/reverse" && method === "POST") {
      bodies.runReverse = request.postDataJSON();
      idempotencyKeys.runReverse = request.headers()["idempotency-key"] ?? null;
      runStatus = "REVERSED";
      runVersion = 2;
      return json(run());
    }

    if (path === "/fixed-asset-disposals" && method === "POST") {
      bodies.disposal = request.postDataJSON();
      disposalCreated = true;
      return json(disposal(), 201);
    }
    if (path === "/fixed-asset-disposals") {
      if (approvalStatus === "PENDING") {
        pendingListFetches += 1;
        if (pendingListFetches > 1) approvalStatus = "APPROVED";
      }
      return json({ data: disposalCreated ? [disposal()] : [], meta: meta(disposalCreated ? 1 : 0) });
    }
    if (path === "/approval-requests" && method === "POST") {
      bodies.approvalRequest = request.postDataJSON();
      idempotencyKeys.approvalRequest = request.headers()["idempotency-key"] ?? null;
      approvalStatus = "PENDING";
      return json({ id: "141", status: "PENDING" }, 201);
    }
    if (path === "/fixed-asset-disposals/121/post" && method === "POST") {
      bodies.disposalPost = request.postDataJSON();
      idempotencyKeys.disposalPost = request.headers()["idempotency-key"] ?? null;
      disposalPosted = true;
      assetStatus = "DISPOSED";
      return json(disposal());
    }

    if (method === "GET") return json({ data: [], meta: meta(0) });
    return route.fulfill({ status: 204, body: "" });
  });

  await page.goto("/#inventory");
  await expect(page.getByRole("heading", { name: "Inventory management" })).toBeVisible();
  await page.getByRole("tab", { name: "Asset register" }).click();
  await expect(page.getByRole("heading", { name: "Fixed-asset register" })).toBeVisible();

  // Category first: the asset form stays disabled until one exists.
  await page.getByRole("button", { name: "Categories", exact: true }).click();
  await expect(page.getByText("No asset categories yet")).toBeVisible();
  await page.getByRole("button", { name: "New category" }).click();
  const categoryDialog = page.getByRole("dialog");
  await categoryDialog.getByLabel("Arabic name").fill("معدات الاختبار");
  await categoryDialog.getByLabel("English name").fill("E2E-FA Equipment");
  await categoryDialog.getByLabel("Asset account").selectOption(assetAccount.id);
  await categoryDialog.getByLabel("Accumulated depreciation account").selectOption(accumulatedAccount.id);
  await categoryDialog.getByLabel("Depreciation expense account").selectOption(expenseAccount.id);
  await categoryDialog.getByLabel("Useful life (months)").fill("60");
  await categoryDialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Category created." })).toBeVisible();
  await expect(page.getByText("FAC-E2E-0001")).toBeVisible();
  expect(bodies.category).toEqual({
    nameAr: "معدات الاختبار", nameEn: "E2E-FA Equipment",
    assetAccountId: assetAccount.id,
    accumulatedDepreciationAccountId: accumulatedAccount.id,
    depreciationExpenseAccountId: expenseAccount.id,
    usefulLifeMonths: 60,
  });

  // Asset card under the new category.
  await page.getByRole("button", { name: "Assets", exact: true }).click();
  await page.getByRole("button", { name: "New asset" }).click();
  const assetDialog = page.getByRole("dialog");
  await assetDialog.getByLabel("Arabic name").fill("حاسوب الاختبار");
  await assetDialog.getByLabel("English name").fill("E2E-FA Laptop");
  await assetDialog.getByLabel("Serial number").fill("E2E-FA-SN-1");
  await assetDialog.getByLabel("Acquisition date", { exact: true }).fill("2026-01-15");
  await assetDialog.getByLabel("Acquisition cost").fill("12000");
  await assetDialog.getByLabel("Location").fill("E2E-FA Office 1");
  await assetDialog.getByLabel("Custodian").fill("E2E-FA Custodian");
  await assetDialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Asset registered." })).toBeVisible();
  await expect(page.getByText("FA-E2E-0001")).toBeVisible();
  await expect(page.locator(".status-chip", { hasText: "In use" })).toBeVisible();
  expect(bodies.asset).toMatchObject({
    categoryId: "51", nameEn: "E2E-FA Laptop", serialNumber: "E2E-FA-SN-1",
    acquisitionDate: "2026-01-15", acquisitionCost: "12000.0000",
    location: "E2E-FA Office 1", custodianName: "E2E-FA Custodian",
  });

  // Field count: open, scan the card code, complete.
  await page.getByRole("button", { name: "Asset counts", exact: true }).click();
  await expect(page.getByText("No asset counts yet")).toBeVisible();
  await page.getByRole("button", { name: "New count" }).click();
  const openDialog = page.getByRole("dialog");
  await expect(openDialog.getByRole("heading", { name: "Open an asset count" })).toBeVisible();
  await openDialog.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "FACNT-E2E-0001: 1 Expected" })).toBeVisible();
  await expect(page.getByText("Not scanned").first()).toBeVisible();
  expect(bodies.countOpen).toEqual({ location: null, notes: null });

  await page.getByLabel("Scan the asset code or serial number").fill("FA-E2E-0001");
  await page.getByRole("button", { name: "Record", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "FA-E2E-0001: found." })).toBeVisible();
  await expect(page.getByText("Found").first()).toBeVisible();
  expect(bodies.scan).toEqual({ code: "FA-E2E-0001" });

  await page.getByRole("button", { name: "Complete count" }).click();
  const completeDialog = page.getByRole("dialog");
  await expect(completeDialog.getByRole("heading", { name: "Complete count FACNT-E2E-0001" })).toBeVisible();
  await completeDialog.getByRole("button", { name: "Complete count" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Count completed." })).toBeVisible();
  await expect(page.locator(".status-chip", { hasText: "Completed" })).toBeVisible();
  await expect(page.getByText("This count is closed and takes no scans.")).toBeVisible();
  expect(bodies.countComplete).toEqual({ version: 0, applyMoves: false });

  // Monthly depreciation: preview, draft, post, reverse the latest run.
  await page.getByRole("button", { name: "Depreciation", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Monthly depreciation" })).toBeVisible();
  await page.getByLabel("Month").fill("2026-02");
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page.getByText("FA-E2E-0001")).toBeVisible();
  await expect(page.getByText("200.00").first()).toBeVisible();
  expect(bodies.previewMonth).toBe("2026-02");

  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Depreciation draft created. Review it, then post it." })).toBeVisible();
  await expect(page.getByText("DEP-E2E-2026-02")).toBeVisible();
  await expect(page.getByText("Draft").first()).toBeVisible();
  expect(bodies.runCreate).toEqual({ month: "2026-02" });

  await page.getByRole("button", { name: "Post", exact: true }).click();
  const depreciationPostQuestion = page.getByRole("dialog", { name: "Post document DEP-E2E-2026-02" });
  await expect(depreciationPostQuestion).toContainText("Post 2026-02 depreciation for a total of 200.00?");
  await depreciationPostQuestion.getByRole("button", { name: "Post", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Depreciation posted." })).toBeVisible();
  await expect(page.getByText("Posted").first()).toBeVisible();
  expect(bodies.runPost).toEqual({ version: 0 });
  expect(idempotencyKeys.runPost).toBeTruthy();

  await page.getByRole("button", { name: "Reverse", exact: true }).click();
  const depreciationReverseQuestion = page.getByRole("dialog", { name: "Reverse document DEP-E2E-2026-02" });
  await expect(depreciationReverseQuestion.getByLabel("Reversal date")).toHaveValue("2026-02-28");
  await depreciationReverseQuestion.getByLabel("Reason").fill("E2E-FA wrong month");
  await depreciationReverseQuestion.getByRole("button", { name: "Reverse document", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Depreciation reversed; the month can run again." })).toBeVisible();
  await expect(page.getByText("Reversed").first()).toBeVisible();
  expect(bodies.runReverse).toEqual({ version: 1, reversalDate: "2026-02-28", reason: "E2E-FA wrong month" });
  expect(idempotencyKeys.runReverse).toBeTruthy();

  // Sale disposal from the card; it cannot post before approval.
  await page.getByRole("button", { name: "Assets", exact: true }).click();
  await page.getByRole("button", { name: "Dispose or sell" }).click();
  const disposalDialog = page.getByRole("dialog");
  await expect(disposalDialog.getByRole("heading", { name: "Dispose of asset FA-E2E-0001" })).toBeVisible();
  await expect(disposalDialog.getByLabel("Kind")).toHaveValue("SALE");
  await disposalDialog.getByLabel("Disposal date").fill("2026-03-15");
  await disposalDialog.getByLabel("Proceeds", { exact: true }).fill("9000");
  await disposalDialog.getByLabel("Proceeds account").selectOption(assetAccount.id);
  await disposalDialog.getByLabel("Disposal gain or loss account").selectOption(gainLossAccount.id);
  await disposalDialog.getByRole("button", { name: "Create draft" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Disposal draft created. Request its approval." })).toBeVisible();
  expect(bodies.disposal).toEqual({
    fixedAssetId: "71", disposalKind: "SALE", disposalDate: "2026-03-15",
    gainLossAccountId: gainLossAccount.id, proceeds: "9000.0000",
    proceedsAccountId: assetAccount.id, notes: null,
  });

  await page.getByRole("button", { name: "Disposals", exact: true }).click();
  await expect(page.getByText("DISP-E2E-0001")).toBeVisible();
  await expect(page.getByText("Not requested")).toBeVisible();
  await expect(page.getByRole("button", { name: "Post", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Request approval" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Disposal sent for approval." })).toBeVisible();
  await expect(page.getByText("Awaiting approval")).toBeVisible();
  await expect(page.getByRole("button", { name: "Post", exact: true })).toHaveCount(0);
  expect(bodies.approvalRequest).toEqual({ subjectType: "FIXED_ASSET_DISPOSAL", subjectId: "121", subjectVersion: 0 });
  expect(idempotencyKeys.approvalRequest).toBeTruthy();

  // Another user approves in the approvals inbox; the next list fetch shows
  // APPROVED and only then does Post appear.
  await page.getByRole("button", { name: "Assets", exact: true }).click();
  await page.getByRole("button", { name: "Disposals", exact: true }).click();
  await expect(page.getByText("Approved", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Post", exact: true }).click();
  const disposalPostQuestion = page.getByRole("dialog", { name: "Post document DISP-E2E-0001" });
  await expect(disposalPostQuestion).toContainText("Post the disposal of FA-E2E-0001? The asset leaves the register and the books.");
  await disposalPostQuestion.getByRole("button", { name: "Post", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Disposal posted; the asset has left the register." })).toBeVisible();
  await expect(page.getByText("Posted").first()).toBeVisible();
  expect(bodies.disposalPost).toEqual({ version: 0 });
  expect(idempotencyKeys.disposalPost).toBeTruthy();

  await page.getByRole("button", { name: "Assets", exact: true }).click();
  await expect(page.getByText("FA-E2E-0001")).toBeVisible();
  await expect(page.locator(".status-chip", { hasText: "Disposed" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Dispose or sell" })).toHaveCount(0);

  expect(nativeDialogs).toEqual([]);
  expect(mutations).toEqual([
    "POST /fixed-asset-categories",
    "POST /fixed-assets",
    "POST /fixed-asset-counts",
    "POST /fixed-asset-counts/91/scans",
    "POST /fixed-asset-counts/91/complete",
    "POST /fixed-asset-depreciation-runs",
    "POST /fixed-asset-depreciation-runs/101/post",
    "POST /fixed-asset-depreciation-runs/101/reverse",
    "POST /fixed-asset-disposals",
    "POST /approval-requests",
    "POST /fixed-asset-disposals/121/post",
  ]);
});
