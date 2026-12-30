import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { ApprovalService } from "../src/approvals/approval-service.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { createPurchaseInvoiceService } from "../src/composition/create-financial-document-services.js";
import { createDatabase } from "../src/database.js";
import { TaxService } from "../src/tax/tax-service.js";
import { PrismaAccountReferenceLockAdapter } from "../src/accounts/prisma-account-reference-lock-adapter.js";
import { PurchaseOrderService } from "../src/purchases/purchase-order-service.js";
import { PurchaseRequestApprovalAdapter } from "../src/purchases/purchase-request-approval-adapter.js";
import { PurchaseRequestService } from "../src/purchases/purchase-request-service.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";
import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";

const enabled = process.env.RUN_DB_TESTS === "true";
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;

const unused = {
  request: async () => { throw new Error("unused approval port"); },
  approve: async () => { throw new Error("unused approval port"); },
  reject: async () => { throw new Error("unused approval port"); },
};

describe.runIf(enabled)("purchase requests approved before a purchase order (ADR-092) with MariaDB", () => {
  let app: ReturnType<typeof createApp>;
  let approvals: ApprovalService;
  let companyId: bigint, userId: bigint, checkerUserId: bigint, currencyId: bigint;
  let apId: bigint, expenseId: bigint, supplierId: bigint, warehouseId: bigint, unitOfMeasureId: bigint, itemId: bigint;
  const operations = ["CREATE_PURCHASE_REQUEST_ORDER", "REQUEST_APPROVAL", "APPROVE_APPROVAL", "REJECT_APPROVAL"];
  const purpose = "IT-PRQ: تجهيز قسم الطباعة";

  async function removeRequests() {
    const requests = await prisma!.purchaseRequest.findMany({ where: { companyId, purpose: { startsWith: "IT-PRQ" } }, select: { publicId: true, purchaseOrderId: true } });
    const codes = requests.map((row) => row.publicId);
    const approvalIds = (await prisma!.approvalRequest.findMany({ where: { companyId, subjectType: "PURCHASE_REQUEST", subjectId: { in: codes } }, select: { id: true } })).map((row) => row.id);
    await prisma!.approvalDecision.deleteMany({ where: { companyId, approvalRequestId: { in: approvalIds } } });
    await prisma!.approvalRequest.deleteMany({ where: { companyId, id: { in: approvalIds } } });
    await prisma!.purchaseRequestLine.deleteMany({ where: { companyId, purchaseRequest: { purpose: { startsWith: "IT-PRQ" } } } });
    await prisma!.purchaseRequest.deleteMany({ where: { companyId, purpose: { startsWith: "IT-PRQ" } } });
    const orderIds = requests.flatMap((row) => row.purchaseOrderId ? [row.purchaseOrderId] : []);
    await prisma!.purchaseOrderLine.deleteMany({ where: { companyId, purchaseOrder: { supplier: { code: "IT-PRQ-SUP" } } } });
    await prisma!.purchaseOrder.deleteMany({ where: { companyId, OR: [{ id: { in: orderIds } }, { supplier: { code: "IT-PRQ-SUP" } }] } });
  }

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true } })).companyId;
    currencyId = (await prisma!.company.findUniqueOrThrow({ where: { id: companyId } })).baseCurrencyId;
    await removeRequests();
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma!.user.deleteMany({ where: { emailNormalized: { startsWith: "purchase-request-checker-" } } });
    await prisma!.supplier.deleteMany({ where: { companyId, code: "IT-PRQ-SUP" } });
    await prisma!.inventoryItem.deleteMany({ where: { companyId, code: "IT-PRQ-ITEM" } });
    await prisma!.unitOfMeasure.deleteMany({ where: { companyId, code: "ITPRQ" } });
    await prisma!.warehouse.deleteMany({ where: { companyId, code: "IT-PRQ-WH" } });
    await prisma!.account.deleteMany({ where: { companyId, code: { startsWith: "IT-PRQ-" } } });
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    apId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.LIABILITY!, code: "IT-PRQ-AP", nameAr: "ذمم موردي طلبات الشراء", level: 1, allowsPosting: true } })).id;
    expenseId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.EXPENSE!, code: "IT-PRQ-EXP", nameAr: "مصروف طلبات الشراء", level: 1, allowsPosting: true } })).id;
    supplierId = (await prisma!.supplier.create({ data: { companyId, payableAccountId: apId, code: "IT-PRQ-SUP", nameAr: "مورد طلبات الشراء" } })).id;
    warehouseId = (await prisma!.warehouse.create({ data: { companyId, branchId: await prisma!.$transaction((tx) => ensureHeadOfficeBranch(tx, companyId)), code: "IT-PRQ-WH", nameAr: "مستودع طلبات الشراء" } })).id;
    unitOfMeasureId = (await prisma!.unitOfMeasure.create({ data: { companyId, code: "ITPRQ", nameAr: "وحدة طلبات الشراء", decimalPlaces: 3 } })).id;
    itemId = (await prisma!.inventoryItem.create({ data: { companyId, unitOfMeasureId, code: "IT-PRQ-ITEM", nameAr: "صنف طلبات الشراء" } })).id;
    checkerUserId = (await prisma!.user.create({ data: { emailNormalized: `purchase-request-checker-${Date.now()}@example.test`, passwordHash: "integration-test-only", displayName: "معتمد طلبات الشراء" } })).id;
    await prisma!.userCompany.create({ data: { userId: checkerUserId, companyId } });
    // ADR-052: the service verifies decision eligibility, so the decider
    // needs approvals.decide in this company, not membership alone.
    const deciderRole = await prisma!.role.create({ data: { companyId: companyId, code: `IT-PRQ-DECIDER-${Date.now()}`, nameAr: "معتمد اختبار" } });
    const decidePermission = await prisma!.permission.findUniqueOrThrow({ where: { code: "approvals.decide" } });
    await prisma!.rolePermission.create({ data: { roleId: deciderRole.id, permissionId: decidePermission.id } });
    await prisma!.userCompanyRole.create({ data: { userId: checkerUserId, companyId: companyId, roleId: deciderRole.id } });
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    const purchaseInvoices = createPurchaseInvoiceService(prisma!, { taxes: new TaxService(prisma!, new PrismaAccountReferenceLockAdapter()) });
    const purchaseOrders = new PurchaseOrderService(prisma!, purchaseInvoices);
    const purchaseRequests = new PurchaseRequestService(prisma!, purchaseOrders);
    approvals = new ApprovalService(prisma!, {
      FINANCIAL_CLOSE_RUN: unused,
      PROFESSIONAL_TIMESHEET: unused,
      EMPLOYEE_EXPENSE_CLAIM: unused,
      PURCHASE_REQUEST: new PurchaseRequestApprovalAdapter(purchaseRequests),
    });
    app = createApp({ NODE_ENV: "test", PORT: 3000, WEB_ORIGIN: "http://localhost:5173", SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12, DATABASE_URL: databaseUrl },
      { auth, purchaseInvoices, purchaseOrders, purchaseRequests });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma.auditLog.deleteMany({ where: { companyId, entityType: { in: ["PURCHASE_REQUEST", "PURCHASE_ORDER"] }, actorUserId: { in: [userId, checkerUserId] } } });
    await removeRequests();
    await prisma.auditLog.deleteMany({ where: { actorUserId: checkerUserId } });
    await prisma.userCompanyRole.deleteMany({ where: { companyId, userId: checkerUserId } });
    await prisma.rolePermission.deleteMany({ where: { role: { companyId, code: { startsWith: "IT-PRQ-DECIDER" } } } });
    await prisma.role.deleteMany({ where: { companyId, code: { startsWith: "IT-PRQ-DECIDER" } } });
    await prisma.userCompany.deleteMany({ where: { companyId, userId: checkerUserId } });
    if (checkerUserId) await prisma.user.deleteMany({ where: { id: checkerUserId } });
    if (supplierId) await prisma.supplier.deleteMany({ where: { id: supplierId } });
    if (itemId) await prisma.inventoryItem.deleteMany({ where: { id: itemId, companyId } });
    if (unitOfMeasureId) await prisma.unitOfMeasure.deleteMany({ where: { id: unitOfMeasureId, companyId } });
    if (warehouseId) await prisma.warehouse.deleteMany({ where: { id: warehouseId, companyId } });
    await prisma.account.deleteMany({ where: { companyId, id: { in: [apId, expenseId].filter(Boolean) } } });
    await prisma.$disconnect();
  });

  it("drafts a request, needs a second person to approve it, and turns it into exactly one draft order", async () => {
    const agent = request.agent(app);
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf.body.csrfToken).send({ email: "admin@mcap.local", password }).expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", login.body.csrfToken).send({ companyId: companyId.toString() }).expect(204);
    const headers = { "X-CSRF-Token": login.body.csrfToken };
    const maker = { companyId, userId };
    const checker = { companyId, userId: checkerUserId };
    const body = {
      requestDate: "2046-05-01",
      neededBy: "2046-05-20",
      warehouseId: warehouseId.toString(),
      suggestedSupplierId: supplierId.toString(),
      purpose,
      lines: [
        { inventoryItemId: itemId.toString(), description: "ورق A4", quantity: "10", estimatedUnitPrice: "12.5" },
        { description: "صيانة طابعة", quantity: "1", estimatedUnitPrice: "300" },
      ],
    };

    await agent.post("/api/v1/purchase-requests").set(headers).send({ ...body, warehouseId: null })
      .expect(422).expect(({ body: error }) => expect(error.reason).toBe("INVALID_WAREHOUSE"));
    const created = await agent.post("/api/v1/purchase-requests").set(headers).send(body).expect(201);
    expect(created.body).toMatchObject({ status: "DRAFT", estimatedTotal: "425.0000", version: 1, purchaseOrder: null, warehouse: { code: "IT-PRQ-WH" } });
    expect(created.body.code).toMatch(/^PRQ-\d{6}$/);
    const id = created.body.id as string;
    const code = created.body.code as string;
    const publicId = created.body.publicId as string;
    expect(publicId).toMatch(/^[0-9a-f-]{36}$/);

    const updated = await agent.patch(`/api/v1/purchase-requests/${id}`).set(headers)
      .send({ ...body, version: 1, lines: [{ ...body.lines[0], quantity: "20" }, body.lines[1]] }).expect(200);
    expect(updated.body).toMatchObject({ version: 2, estimatedTotal: "550.0000" });
    await agent.patch(`/api/v1/purchase-requests/${id}`).set(headers).send({ ...body, version: 1 }).expect(409);

    const orderBody = {
      version: 1,
      supplierId: supplierId.toString(),
      currencyId: currencyId.toString(),
      orderDate: "2046-05-05",
      lines: [
        { lineNumber: 1, unitPrice: "12", discountAmount: "0", debitAccountId: expenseId.toString() },
        { lineNumber: 2, unitPrice: "280", discountAmount: "0", debitAccountId: expenseId.toString() },
      ],
    };
    const order = (key: string, payload: object) => agent.post(`/api/v1/purchase-requests/${id}/purchase-order`).set(headers).set("Idempotency-Key", key).send(payload);
    await order("it-prq-order-draft", { ...orderBody, version: 2 }).expect(422).expect(({ body: error }) => expect(error.reason).toBe("INVALID_STATE"));

    // First submission is rejected by the checker and returns to draft with the reason.
    const first = await approvals.request(maker, { subjectType: "PURCHASE_REQUEST", subjectId: publicId, subjectVersion: 2, idempotencyKey: "it-prq-submit-1" });
    expect(first.approvalRequest).toMatchObject({ status: "PENDING", subjectId: publicId, subjectVersion: 3 });
    const waiting = await agent.get(`/api/v1/purchase-requests/${id}`).expect(200);
    expect(waiting.body).toMatchObject({ status: "AWAITING_APPROVAL", version: 3 });
    await agent.patch(`/api/v1/purchase-requests/${id}`).set(headers).send({ ...body, version: 3 })
      .expect(422).expect(({ body: error }) => expect(error.reason).toBe("INVALID_STATE"));
    await agent.post(`/api/v1/purchase-requests/${id}/cancel`).set(headers).send({ version: 3, reason: "لم يعد مطلوبًا" })
      .expect(422).expect(({ body: error }) => expect(error.reason).toBe("INVALID_STATE"));
    await expect(approvals.approve(maker, first.approvalRequest.id, { version: first.approvalRequest.version, idempotencyKey: "it-prq-self-approve" }))
      .rejects.toMatchObject({ reason: "MAKER_CHECKER_VIOLATION" });
    await approvals.reject(checker, first.approvalRequest.id, { version: first.approvalRequest.version, reason: "الكمية أكبر من الحاجة الشهرية", idempotencyKey: "it-prq-reject-1" });
    const returned = await agent.get(`/api/v1/purchase-requests/${id}`).expect(200);
    expect(returned.body).toMatchObject({ status: "DRAFT", version: 4, lastRejectionReason: "الكمية أكبر من الحاجة الشهرية", submittedAt: null });

    // Fixed, resubmitted and approved by the checker.
    await agent.patch(`/api/v1/purchase-requests/${id}`).set(headers).send({ ...body, version: 4 }).expect(200);
    const second = await approvals.request(maker, { subjectType: "PURCHASE_REQUEST", subjectId: publicId, subjectVersion: 5, idempotencyKey: "it-prq-submit-2" });
    await approvals.approve(checker, second.approvalRequest.id, { version: second.approvalRequest.version, idempotencyKey: "it-prq-approve-2" });
    const approved = await agent.get(`/api/v1/purchase-requests/${id}`).expect(200);
    expect(approved.body).toMatchObject({ status: "APPROVED", version: 7, lastRejectionReason: null, approvedBy: { id: checkerUserId.toString() }, estimatedTotal: "425.0000" });

    await order("it-prq-order-stale", { ...orderBody, version: 6 }).expect(409);
    await order("it-prq-order-missing-line", { ...orderBody, version: 7, lines: [orderBody.lines[0]] })
      .expect(422).expect(({ body: error }) => expect(error.reason).toBe("ORDER_LINES_MISMATCH"));
    const [ordered, retry] = await Promise.all([order("it-prq-order-ok", { ...orderBody, version: 7 }), order("it-prq-order-ok", { ...orderBody, version: 7 })]);
    expect([ordered.status, retry.status], JSON.stringify([ordered.body, retry.body])).toEqual([201, 201]);
    expect(retry.body).toEqual(ordered.body);
    expect(ordered.body.request).toMatchObject({ status: "ORDERED", version: 8, purchaseOrder: { id: ordered.body.purchaseOrderId, status: "DRAFT" } });
    await order("it-prq-order-again", { ...orderBody, version: 8 }).expect(422).expect(({ body: error }) => expect(error.reason).toBe("INVALID_STATE"));

    const purchaseOrder = await agent.get(`/api/v1/purchase-orders/${ordered.body.purchaseOrderId}`).expect(200);
    expect(purchaseOrder.body).toMatchObject({ status: "DRAFT", total: "400.0000", expectedDate: "2046-05-20", warehouse: { code: "IT-PRQ-WH" } });
    expect(purchaseOrder.body.notes).toContain(code);
    expect(purchaseOrder.body.lines.map((line: { inventoryItemId: string | null; quantity: string }) => [line.inventoryItemId, line.quantity]))
      .toEqual([[itemId.toString(), "10.000000"], [null, "1.000000"]]);
    await agent.post(`/api/v1/purchase-requests/${id}/cancel`).set(headers).send({ version: 8, reason: "لم يعد مطلوبًا" })
      .expect(422).expect(({ body: error }) => expect(error.reason).toBe("INVALID_STATE"));
  });

  it("cancels a draft request and rejects an empty approval submission", async () => {
    const agent = request.agent(app);
    const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
    const login = await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf.body.csrfToken).send({ email: "admin@mcap.local", password }).expect(200);
    await agent.put("/api/v1/auth/context").set("X-CSRF-Token", login.body.csrfToken).send({ companyId: companyId.toString() }).expect(204);
    const headers = { "X-CSRF-Token": login.body.csrfToken };
    const created = await agent.post("/api/v1/purchase-requests").set(headers)
      .send({ requestDate: "2046-06-01", purpose: `${purpose} 2`, lines: [{ description: "أقلام", quantity: "5", estimatedUnitPrice: "2" }] }).expect(201);
    await agent.post(`/api/v1/purchase-requests/${created.body.id}/cancel`).set(headers).send({ version: 1, reason: "طلب مكرر" }).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ status: "CANCELLED", cancelReason: "طلب مكرر", version: 2 }));
    await expect(approvals.request({ companyId, userId }, { subjectType: "PURCHASE_REQUEST", subjectId: created.body.publicId, subjectVersion: 2, idempotencyKey: "it-prq-submit-cancelled" }))
      .rejects.toMatchObject({ reason: "SUBJECT_INVALID_STATE" });
    const list = await agent.get("/api/v1/purchase-requests?status=CANCELLED&search=IT-PRQ").expect(200);
    expect(list.body.data.map((row: { id: string }) => row.id)).toContain(created.body.id);
  });
});
