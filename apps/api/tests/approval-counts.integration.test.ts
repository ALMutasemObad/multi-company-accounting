import { hash, verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { ApprovalService } from "../src/approvals/approval-service.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { createDatabase } from "../src/database.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";
import { subscribedApprovalEligibility } from "./helpers/approval-eligibility.js";

// ADR-134: GET /approval-requests/counts shares the list scope and permission.
const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const databaseUrl = process.env.DATABASE_URL ?? "";
const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;
const PREFIX = "IT-APPROVAL-COUNTS-";
const viewerEmail = "approval.counts.viewer.integration@mcap.local";
const viewerPassword = "Approval-Counts-2026!";

async function authenticate(app: ReturnType<typeof createApp>, email: string, password: string, companyId: string) {
  const agent = request.agent(app);
  const csrf = await agent.get("/api/v1/auth/csrf").expect(200);
  const login = await agent.post("/api/v1/auth/login").set("X-CSRF-Token", csrf.body.csrfToken).send({ email, password }).expect(200);
  await agent.put("/api/v1/auth/context").set("X-CSRF-Token", login.body.csrfToken).send({ companyId }).expect(204);
  return agent;
}

describe.runIf(enabled)("approval request counts (ADR-134) with MariaDB", () => {
  let app: ReturnType<typeof createApp>;
  let service: ApprovalService;
  let companyId: bigint;
  let foreignCompanyId: bigint;
  let adminId: bigint;
  let viewerId: bigint;

  async function insert(owner: bigint, status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED", subjectType: "LEAVE_REQUEST" | "PURCHASE_REQUEST", subjectId: string) {
    await prisma!.approvalRequest.create({
      data: {
        companyId: owner,
        subjectType,
        subjectId,
        subjectVersion: 0,
        subjectSnapshotHashSha256: Buffer.alloc(32),
        status,
        requestedById: adminId,
        makerCheckerRequired: true,
        // The check constraint requires the key while PENDING, null after.
        activeSubjectKey: status === "PENDING" ? `${subjectType}:${subjectId}` : null,
      },
    });
  }

  beforeAll(async () => {
    const admin = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    adminId = admin.id;
    const assignment = await prisma!.userCompany.findFirstOrThrow({
      where: { userId: admin.id, isActive: true },
      include: { company: true },
    });
    companyId = assignment.companyId;
    await prisma!.approvalRequest.deleteMany({ where: { subjectId: { startsWith: PREFIX } } });
    const foreign = await prisma!.company.create({
      data: {
        organizationId: assignment.company.organizationId,
        baseCurrencyId: assignment.company.baseCurrencyId,
        name: "IT Approval Counts Foreign Company",
        timezone: "Asia/Riyadh",
      },
    });
    foreignCompanyId = foreign.id;
    // Own company: 2 pending + 1 approved leave, 1 rejected purchase, no cancelled.
    await insert(companyId, "PENDING", "LEAVE_REQUEST", `${PREFIX}leave-1`);
    await insert(companyId, "PENDING", "LEAVE_REQUEST", `${PREFIX}leave-2`);
    await insert(companyId, "APPROVED", "LEAVE_REQUEST", `${PREFIX}leave-3`);
    await insert(companyId, "REJECTED", "PURCHASE_REQUEST", `${PREFIX}purchase-1`);
    // Foreign company: different shape, must never leak into the counts above.
    await insert(foreignCompanyId, "CANCELLED", "LEAVE_REQUEST", `${PREFIX}foreign-1`);
    await insert(foreignCompanyId, "CANCELLED", "LEAVE_REQUEST", `${PREFIX}foreign-2`);
    await insert(foreignCompanyId, "PENDING", "PURCHASE_REQUEST", `${PREFIX}foreign-3`);

    await prisma!.session.deleteMany({ where: { user: { emailNormalized: viewerEmail } } });
    const existingViewer = await prisma!.user.findUnique({ where: { emailNormalized: viewerEmail } });
    if (existingViewer) {
      await prisma!.employee.deleteMany({ where: { userId: existingViewer.id } });
      await prisma!.userCompanyRole.deleteMany({ where: { userId: existingViewer.id } });
      await prisma!.userCompany.deleteMany({ where: { userId: existingViewer.id } });
      await prisma!.user.delete({ where: { id: existingViewer.id } });
    }
    const viewer = await prisma!.user.create({
      data: { emailNormalized: viewerEmail, displayName: "مراجع دون صلاحية موافقات", passwordHash: await hash(viewerPassword) },
    });
    viewerId = viewer.id;
    await prisma!.userCompany.create({ data: { userId: viewer.id, companyId } });

    service = new ApprovalService(prisma!, {} as never, subscribedApprovalEligibility());
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    app = createApp(
      { NODE_ENV: "test", PORT: 3000, WEB_ORIGIN: "http://localhost:5173", SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12, DATABASE_URL: databaseUrl },
      { auth, approvals: service },
    );
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.approvalRequest.deleteMany({ where: { subjectId: { startsWith: PREFIX } } });
    await prisma.session.deleteMany({ where: { userId: viewerId } });
    await prisma.employee.deleteMany({ where: { userId: viewerId } });
    await prisma.userCompanyRole.deleteMany({ where: { userId: viewerId } });
    await prisma.userCompany.deleteMany({ where: { userId: viewerId } });
    await prisma.user.delete({ where: { id: viewerId } });
    await prisma.company.delete({ where: { id: foreignCompanyId } });
    await prisma.$disconnect();
  });

  it("counts per status inside the company scope, zero-filled, matching list totals", async () => {
    const agent = await authenticate(app, "admin@mcap.local", adminPassword, companyId.toString());
    // Other suites create approval requests in this company in parallel, so
    // every comparison is scoped to this suite's own subjects; the foreign
    // company below is exclusively ours and proves the unfiltered shape.
    for (const [subjectId, status] of [
      [`${PREFIX}leave-1`, "PENDING"],
      [`${PREFIX}leave-3`, "APPROVED"],
      [`${PREFIX}purchase-1`, "REJECTED"],
    ] as const) {
      const counts = await agent.get("/api/v1/approval-requests/counts").query({ subjectId }).expect(200);
      const listed = await agent.get("/api/v1/approval-requests").query({ pageSize: 1, subjectId }).expect(200);
      expect(counts.body.total).toBe(listed.body.meta.total);
      expect(counts.body.counts[status]).toBe(1);
      for (const other of ["PENDING", "APPROVED", "REJECTED", "CANCELLED"] as const) {
        if (other !== status) expect(counts.body.counts[other]).toBe(0);
      }
    }
    // Subject type and id together restrict the counter exactly like the list.
    const leave = await agent.get("/api/v1/approval-requests/counts")
      .query({ subjectType: "LEAVE_REQUEST", subjectId: `${PREFIX}leave-1` }).expect(200);
    expect(leave.body).toEqual({
      counts: { PENDING: 1, APPROVED: 0, REJECTED: 0, CANCELLED: 0 },
      total: 1,
    });
    const mismatched = await agent.get("/api/v1/approval-requests/counts")
      .query({ subjectType: "PURCHASE_REQUEST", subjectId: `${PREFIX}leave-1` }).expect(200);
    expect(mismatched.body.total).toBe(0);
  });

  it("never counts another company's requests", async () => {
    const foreign = await service.counts({ companyId: foreignCompanyId, userId: adminId } as never, {});
    expect(foreign).toEqual({
      counts: { PENDING: 1, APPROVED: 0, REJECTED: 0, CANCELLED: 2 },
      total: 3,
    });
    const own = await service.counts(
      { companyId, userId: adminId } as never,
      { subjectId: `${PREFIX}foreign-1` },
    );
    expect(own.total).toBe(0);
  });

  it("requires approvals.view", async () => {
    const viewer = await authenticate(app, viewerEmail, viewerPassword, companyId.toString());
    await viewer.get("/api/v1/approval-requests/counts").expect(403);
  });
});
