import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { verify } from "argon2";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/auth/auth-service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth-store.js";
import { BudgetError, BudgetService } from "../src/budgets/budget-service.js";
import { createDatabase } from "../src/database.js";
import { parseOpenApiResponseBody } from "../src/generated/openapi-request-guards.js";
import { testAuthOptions } from "./helpers/test-auth-options.js";

// ADR-074: annual budgets and budget-versus-actual.
const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const databaseUrl = process.env.DATABASE_URL ?? "";
const password = process.env.SEED_ADMIN_PASSWORD ?? "";
const prisma = enabled ? createDatabase(databaseUrl) : null;
const PREFIX = "BUDGET-IT-";
const HTTP_YEAR = "IT-BUD-2067";

describe.runIf(enabled)("budgets with MariaDB", () => {
  let service: BudgetService;
  let adminId: bigint;
  let scopedUserId: bigint;
  let companyId: bigint;
  let foreignCompanyId: bigint;
  let yearId: bigint;
  let periodIds: bigint[];
  let revenueId: bigint;
  let expenseId: bigint;
  let assetId: bigint;
  let headerOnlyId: bigint;
  let northId: bigint;
  let southId: bigint;
  let documentNumber = 0;

  async function cleanupCompany(target: bigint) {
    await prisma!.auditLog.deleteMany({ where: { companyId: target } });
    await prisma!.budgetLine.deleteMany({ where: { companyId: target } });
    await prisma!.budget.deleteMany({ where: { companyId: target } });
    await prisma!.journalLine.deleteMany({ where: { companyId: target } });
    await prisma!.journalEntry.deleteMany({ where: { companyId: target } });
    await prisma!.accountingDocument.deleteMany({ where: { companyId: target } });
    await prisma!.fiscalPeriod.deleteMany({ where: { companyId: target } });
    await prisma!.fiscalYear.deleteMany({ where: { companyId: target } });
    await prisma!.userBranchAccess.deleteMany({ where: { companyId: target } });
    await prisma!.userCompany.deleteMany({ where: { companyId: target } });
    await prisma!.branch.deleteMany({ where: { companyId: target } });
    await prisma!.account.deleteMany({ where: { companyId: target } });
    await prisma!.companyCurrency.deleteMany({ where: { companyId: target } });
    await prisma!.branch.deleteMany({ where: { companyId: target } }); await prisma!.masterDataCodeSequence.deleteMany({ where: { companyId: target } }); await prisma!.company.delete({ where: { id: target } });
  }

  async function createCompany(name: string) {
    const assignment = await prisma!.userCompany.findFirstOrThrow({
      where: { userId: adminId, isActive: true },
      include: { company: true },
    });
    const company = await prisma!.company.create({
      data: {
        organizationId: assignment.company.organizationId,
        baseCurrencyId: assignment.company.baseCurrencyId,
        name,
        timezone: "Asia/Riyadh",
      },
    });
    await prisma!.companyCurrency.create({
      data: { companyId: company.id, currencyId: company.baseCurrencyId, isActive: true },
    });
    return company;
  }

  async function post(
    date: string,
    lines: { accountId: bigint; debit?: string; credit?: string; branchId?: bigint | null }[],
    status: "POSTED" | "DRAFT" = "POSTED",
  ) {
    const company = await prisma!.company.findUniqueOrThrow({ where: { id: companyId } });
    const period = await prisma!.fiscalPeriod.findFirstOrThrow({
      where: { companyId, startDate: { lte: new Date(date) }, endDate: { gte: new Date(date) } },
    });
    documentNumber += 1;
    const document = await prisma!.accountingDocument.create({
      data: { branchId: await ensureHeadOfficeBranch(prisma!, companyId),
        companyId,
        fiscalPeriodId: period.id,
        documentType: "MANUAL_JOURNAL",
        documentNumber: `BUD-IT-${documentNumber}`,
        documentDate: new Date(`${date}T00:00:00.000Z`),
        description: "Budget actuals",
        status,
        createdBy: adminId,
        ...(status === "POSTED" ? { postedBy: adminId, postedAt: new Date() } : {}),
      },
    });
    const entry = await prisma!.journalEntry.create({
      data: {
        companyId,
        accountingDocumentId: document.id,
        entryNumber: 1,
        entryDate: document.documentDate,
        description: document.description,
      },
    });
    await prisma!.journalLine.createMany({
      data: lines.map((line, index) => ({
        companyId,
        journalEntryId: entry.id,
        lineNumber: index + 1,
        accountId: line.accountId,
        branchId: line.branchId ?? null,
        currencyId: company.baseCurrencyId,
        exchangeRate: "1.00000000",
        debitAmount: line.debit ?? "0.0000",
        creditAmount: line.credit ?? "0.0000",
        baseDebitAmount: line.debit ?? "0.0000",
        baseCreditAmount: line.credit ?? "0.0000",
      })),
    });
  }

  const context = () => ({ companyId, userId: adminId });

  beforeAll(async () => {
    adminId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    const leaked = await prisma!.company.findMany({ where: { name: { startsWith: PREFIX } }, select: { id: true } });
    for (const company of leaked) await cleanupCompany(company.id);
    await prisma!.user.deleteMany({ where: { emailNormalized: "budget-scoped@mcap.local" } });

    const company = await createCompany(`${PREFIX}${Date.now()}`);
    companyId = company.id;
    const types = Object.fromEntries(
      (await prisma!.accountType.findMany({ where: { code: { in: ["REVENUE", "EXPENSE", "ASSET"] } } })).map((t) => [
        t.code,
        t.id,
      ]),
    );
    const account = async (code: string, type: string, allowsPosting = true) =>
      (
        await prisma!.account.create({
          data: { companyId, accountTypeId: types[type]!, code, nameAr: code, level: 1, allowsPosting },
        })
      ).id;
    revenueId = await account("4100", "REVENUE");
    expenseId = await account("5100", "EXPENSE");
    assetId = await account("1100", "ASSET");
    headerOnlyId = await account("5000", "EXPENSE", false);
    northId = (await prisma!.branch.create({ data: { companyId, code: "N", nameAr: "الشمال" } })).id;
    southId = (await prisma!.branch.create({ data: { companyId, code: "S", nameAr: "الجنوب" } })).id;
    const year = await prisma!.fiscalYear.create({
      data: {
        companyId,
        name: "2068",
        startDate: new Date("2068-01-01"),
        endDate: new Date("2068-03-31"),
        periods: {
          create: [
            { periodNumber: 1, name: "Jan", startDate: new Date("2068-01-01"), endDate: new Date("2068-01-31") },
            { periodNumber: 2, name: "Feb", startDate: new Date("2068-02-01"), endDate: new Date("2068-02-29") },
            { periodNumber: 3, name: "Mar", startDate: new Date("2068-03-01"), endDate: new Date("2068-03-31") },
          ],
        },
      },
      include: { periods: { orderBy: { periodNumber: "asc" } } },
    });
    yearId = year.id;
    periodIds = year.periods.map((period) => period.id);

    // Jan: revenue 1000 (north 600, south 400), expense 300 (north).
    await post("2068-01-15", [
      { accountId: assetId, debit: "1000.0000", branchId: northId },
      { accountId: revenueId, credit: "600.0000", branchId: northId },
      { accountId: revenueId, credit: "400.0000", branchId: southId },
    ]);
    await post("2068-01-20", [
      { accountId: expenseId, debit: "300.0000", branchId: northId },
      { accountId: assetId, credit: "300.0000", branchId: northId },
    ]);
    // Feb: a sales return lowers revenue by 50, and a draft never counts.
    await post("2068-02-10", [
      { accountId: revenueId, debit: "50.0000", branchId: northId },
      { accountId: assetId, credit: "50.0000", branchId: northId },
    ]);
    await post(
      "2068-02-11",
      [
        { accountId: expenseId, debit: "9999.0000", branchId: northId },
        { accountId: assetId, credit: "9999.0000", branchId: northId },
      ],
      "DRAFT",
    );
    // Mar: outside a throughPeriod=2 report.
    await post("2068-03-05", [
      { accountId: expenseId, debit: "200.0000", branchId: southId },
      { accountId: assetId, credit: "200.0000", branchId: southId },
    ]);

    const foreign = await createCompany(`${PREFIX}FOREIGN-${Date.now()}`);
    foreignCompanyId = foreign.id;

    const scoped = await prisma!.user.create({
      data: { emailNormalized: "budget-scoped@mcap.local", displayName: "Budget scoped" },
    });
    scopedUserId = scoped.id;
    await prisma!.userCompany.create({ data: { userId: scopedUserId, companyId } });
    await prisma!.userBranchAccess.create({ data: { companyId, userId: scopedUserId, branchId: northId } });
    service = new BudgetService(prisma!);
  });

  afterAll(async () => {
    if (!prisma) return;
    if (companyId) await cleanupCompany(companyId);
    if (foreignCompanyId) await cleanupCompany(foreignCompanyId);
    await prisma.user.deleteMany({ where: { emailNormalized: "budget-scoped@mcap.local" } });
    await prisma.$disconnect();
  });

  it("stores lines, approves, and reports budget versus posted actuals", async () => {
    const created = await service.create(context(), { fiscalYearId: yearId, name: "Plan 2068" });
    expect(created.status).toBe("DRAFT");
    await expect(service.create(context(), { fiscalYearId: yearId, name: " Plan 2068 " })).rejects.toEqual(
      new BudgetError("DUPLICATE_NAME"),
    );
    await expect(service.approve(context(), created.id, created.version)).rejects.toEqual(
      new BudgetError("EMPTY_BUDGET"),
    );
    const filled = await service.replaceLines(context(), created.id, created.version, [
      { accountId: revenueId, fiscalPeriodId: periodIds[0]!, amount: "900" },
      { accountId: revenueId, fiscalPeriodId: periodIds[1]!, amount: "900.0000" },
      { accountId: expenseId, fiscalPeriodId: periodIds[0]!, amount: "250.5" },
      { accountId: expenseId, fiscalPeriodId: periodIds[1]!, amount: "0" },
    ]);
    expect(filled._count.lines).toBe(3);
    expect(filled.version).toBe(created.version + 1);
    await expect(
      service.replaceLines(context(), created.id, created.version, []),
    ).rejects.toEqual(new BudgetError("VERSION_CONFLICT"));

    const approved = await service.approve(context(), created.id, filled.version);
    expect(approved.status).toBe("APPROVED");
    expect(approved.approvedBy).toBe(adminId);
    await expect(service.replaceLines(context(), created.id, approved.version, [])).rejects.toEqual(
      new BudgetError("INVALID_STATE"),
    );

    const report = await service.variance(context(), created.id, 2);
    expect(() => parseOpenApiResponseBody("getBudgetVariance", 200, report)).not.toThrow();
    expect(report.periods.map((period) => period.periodNumber)).toEqual([1, 2]);
    const revenue = report.accounts.find((row) => row.accountCode === "4100")!;
    expect(revenue).toMatchObject({
      budget: "1800.0000",
      actual: "950.0000",
      variance: "-850.0000",
      variancePercent: "-47.22",
      favourable: false,
    });
    expect(revenue.periods).toEqual([
      { periodNumber: 1, budget: "900.0000", actual: "1000.0000" },
      { periodNumber: 2, budget: "900.0000", actual: "-50.0000" },
    ]);
    const expense = report.accounts.find((row) => row.accountCode === "5100")!;
    expect(expense).toMatchObject({ budget: "250.5000", actual: "300.0000", variance: "49.5000", favourable: false });
    expect(report.accounts.some((row) => row.accountCode === "1100")).toBe(false);
    expect(report.totals.netIncome).toMatchObject({ budget: "1549.5000", actual: "650.0000" });

    const fullYear = await service.variance(context(), created.id, undefined);
    expect(fullYear.throughPeriod).toBe(3);
    expect(fullYear.accounts.find((row) => row.accountCode === "5100")!.actual).toBe("500.0000");
    await expect(service.variance(context(), created.id, 4)).rejects.toEqual(new BudgetError("INVALID_PERIOD"));

    const reopened = await service.reopen(context(), created.id, approved.version, "Revise February");
    expect(reopened).toMatchObject({ status: "DRAFT", approvedBy: null });
    const audit = await prisma!.auditLog.findMany({
      where: { companyId, entityType: "BUDGET", entityId: created.id.toString() },
      orderBy: { id: "asc" },
    });
    expect(audit.map((row) => row.action)).toEqual([
      "BUDGET_CREATED",
      "BUDGET_LINES_REPLACED",
      "BUDGET_APPROVED",
      "BUDGET_REOPENED",
    ]);
  });

  it("refuses accounts, periods and amounts the budget cannot hold", async () => {
    const budget = await service.create(context(), { fiscalYearId: yearId, name: "Rules" });
    const line = (accountId: bigint, amount = "10") => [{ accountId, fiscalPeriodId: periodIds[0]!, amount }];
    await expect(service.replaceLines(context(), budget.id, 0, line(assetId))).rejects.toEqual(
      new BudgetError("INVALID_ACCOUNT"),
    );
    await expect(service.replaceLines(context(), budget.id, 0, line(headerOnlyId))).rejects.toEqual(
      new BudgetError("INVALID_ACCOUNT"),
    );
    await expect(service.replaceLines(context(), budget.id, 0, line(revenueId, "-1"))).rejects.toEqual(
      new BudgetError("INVALID_AMOUNT"),
    );
    await expect(service.replaceLines(context(), budget.id, 0, line(revenueId, "1.00001"))).rejects.toEqual(
      new BudgetError("INVALID_AMOUNT"),
    );
    await expect(
      service.replaceLines(context(), budget.id, 0, [...line(revenueId), ...line(revenueId, "5")]),
    ).rejects.toEqual(new BudgetError("DUPLICATE_LINE"));
    const otherYear = await prisma!.fiscalYear.create({
      data: {
        companyId,
        name: "2069",
        startDate: new Date("2069-01-01"),
        endDate: new Date("2069-12-31"),
        periods: { create: [{ periodNumber: 1, name: "2069", startDate: new Date("2069-01-01"), endDate: new Date("2069-12-31") }] },
      },
      include: { periods: true },
    });
    await expect(
      service.replaceLines(context(), budget.id, 0, [
        { accountId: revenueId, fiscalPeriodId: otherYear.periods[0]!.id, amount: "1" },
      ]),
    ).rejects.toEqual(new BudgetError("INVALID_PERIOD"));
    await expect(service.remove(context(), budget.id, 1)).rejects.toEqual(new BudgetError("VERSION_CONFLICT"));
    await service.remove(context(), budget.id, 0);
    await expect(service.get(context(), budget.id)).rejects.toEqual(new BudgetError("NOT_FOUND"));
    await expect(
      service.create({ companyId: foreignCompanyId, userId: adminId }, { fiscalYearId: yearId, name: "Foreign" }),
    ).rejects.toEqual(new BudgetError("NOT_FOUND"));
  });

  it("compares a branch budget with that branch only and hides other budgets from branch-scoped users", async () => {
    const whole = await service.create(context(), { fiscalYearId: yearId, name: "Whole company" });
    const north = await service.create(context(), { fiscalYearId: yearId, branchId: northId, name: "North" });
    const south = await service.create(context(), { fiscalYearId: yearId, branchId: southId, name: "South" });

    const report = await service.variance(context(), north.id, 2);
    expect(report.accounts.find((row) => row.accountCode === "4100")!.actual).toBe("550.0000");
    expect(report.accounts.find((row) => row.accountCode === "5100")!.actual).toBe("300.0000");

    const scoped = { companyId, userId: scopedUserId };
    expect((await service.list(scoped, { fiscalYearId: yearId })).map((row) => row.id)).toEqual([north.id]);
    await expect(service.get(scoped, whole.id)).rejects.toEqual(new BudgetError("NOT_FOUND"));
    await expect(service.variance(scoped, south.id, 1)).rejects.toEqual(new BudgetError("NOT_FOUND"));
    await expect(service.create(scoped, { fiscalYearId: yearId, name: "Scoped whole" })).rejects.toEqual(
      new BudgetError("BRANCH_ACCESS_DENIED"),
    );
    await expect(
      service.create(scoped, { fiscalYearId: yearId, branchId: southId, name: "Scoped south" }),
    ).rejects.toEqual(new BudgetError("BRANCH_ACCESS_DENIED"));
    await expect(
      service.update(scoped, north.id, { version: north.version, branchId: southId }),
    ).rejects.toEqual(new BudgetError("BRANCH_ACCESS_DENIED"));
    const renamed = await service.update(scoped, north.id, { version: north.version, name: "North plan" });
    expect(renamed.name).toBe("North plan");
  });

  describe("over HTTP", () => {
    let agent: ReturnType<typeof request.agent>;
    let csrf = "";
    let adminCompanyId: bigint;

    async function cleanupHttp() {
      const year = await prisma!.fiscalYear.findFirst({ where: { companyId: adminCompanyId, name: HTTP_YEAR } });
      if (!year) return;
      await prisma!.budgetLine.deleteMany({ where: { companyId: adminCompanyId, budget: { fiscalYearId: year.id } } });
      await prisma!.budget.deleteMany({ where: { companyId: adminCompanyId, fiscalYearId: year.id } });
      await prisma!.fiscalPeriod.deleteMany({ where: { fiscalYearId: year.id } });
      await prisma!.fiscalYear.delete({ where: { id: year.id } });
    }

    beforeAll(async () => {
      const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
      const app = createApp(
        {
          NODE_ENV: "test",
          PORT: 3000,
          WEB_ORIGIN: "http://localhost:5173",
          SESSION_COOKIE_SECURE: false,
          PRE_AUTH_TTL_MINUTES: 10,
          SESSION_TTL_HOURS: 12,
          DATABASE_URL: databaseUrl,
        },
        { auth, budgets: new BudgetService(prisma!) },
      );
      agent = request.agent(app);
      csrf = (await agent.get("/api/v1/auth/csrf")).body.csrfToken;
      csrf = (
        await agent
          .post("/api/v1/auth/login")
          .set("X-CSRF-Token", csrf)
          .send({ email: "admin@mcap.local", password })
          .expect(200)
      ).body.csrfToken;
      const companies = await agent.get("/api/v1/auth/companies").expect(200);
      adminCompanyId = BigInt(companies.body.data[0].id);
      await agent
        .put("/api/v1/auth/context")
        .set("X-CSRF-Token", csrf)
        .send({ companyId: companies.body.data[0].id })
        .expect(204);
      await cleanupHttp();
    });

    afterAll(async () => {
      if (adminCompanyId) await cleanupHttp();
    });

    it("creates, fills, approves and deletes through the API with the administrator's grants", async () => {
      const year = await prisma!.fiscalYear.create({
        data: {
          companyId: adminCompanyId,
          name: HTTP_YEAR,
          startDate: new Date("2067-01-01"),
          endDate: new Date("2067-12-31"),
          periods: {
            create: [{ periodNumber: 1, name: "2067", startDate: new Date("2067-01-01"), endDate: new Date("2067-12-31") }],
          },
        },
        include: { periods: true },
      });
      const revenue = await prisma!.account.findFirstOrThrow({
        where: { companyId: adminCompanyId, allowsPosting: true, accountType: { class: "REVENUE" } },
      });
      await agent.post("/api/v1/budgets").send({ fiscalYearId: year.id.toString(), name: "x" }).expect(403);
      await agent
        .post("/api/v1/budgets")
        .set("X-CSRF-Token", csrf)
        .send({ fiscalYearId: year.id.toString(), name: "" })
        .expect(400);
      const created = await agent
        .post("/api/v1/budgets")
        .set("X-CSRF-Token", csrf)
        .send({ fiscalYearId: year.id.toString(), branchId: null, name: "HTTP plan", notes: "test" })
        .expect(201);
      expect(() => parseOpenApiResponseBody("createBudget", 201, created.body)).not.toThrow();
      const id = created.body.id as string;
      const filled = await agent
        .put(`/api/v1/budgets/${id}/lines`)
        .set("X-CSRF-Token", csrf)
        .send({
          version: created.body.version,
          lines: [{ accountId: revenue.id.toString(), fiscalPeriodId: year.periods[0]!.id.toString(), amount: "120.25" }],
        })
        .expect(200);
      expect(filled.body.lineCount).toBe(1);
      const detail = await agent.get(`/api/v1/budgets/${id}`).expect(200);
      expect(() => parseOpenApiResponseBody("getBudget", 200, detail.body)).not.toThrow();
      expect(detail.body.lines[0].amount).toBe("120.2500");
      const listed = await agent.get(`/api/v1/budgets?fiscalYearId=${year.id}`).expect(200);
      expect(listed.body.data.map((row: { id: string }) => row.id)).toEqual([id]);
      const approved = await agent
        .post(`/api/v1/budgets/${id}/approve`)
        .set("X-CSRF-Token", csrf)
        .send({ version: filled.body.version })
        .expect(200);
      const variance = await agent.get(`/api/v1/budgets/${id}/variance`).expect(200);
      expect(variance.body.totals.revenue.budget).toBe("120.2500");
      const csv = await agent.get(`/api/v1/budgets/${id}/variance/export/csv`).expect(200);
      expect(csv.headers["content-type"]).toContain("text/csv");
      expect(csv.headers["content-disposition"]).toContain(`budget-variance-${id}-through-1.csv`);
      expect(csv.text).toContain("الفعلي مقابل الموازنة");
      expect(csv.text).toContain("120.2500");
      expect(csv.text).toContain("إجمالي الإيرادات");
      const xlsx = await agent
        .get(`/api/v1/budgets/${id}/variance/export/xlsx?throughPeriod=1`)
        .buffer(true)
        .parse((res, callback) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => callback(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(xlsx.headers["content-type"]).toContain("spreadsheetml.sheet");
      expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe("PK");
      const pdf = await agent
        .get(`/api/v1/budgets/${id}/variance/export/pdf`)
        .buffer(true)
        .parse((res, callback) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => callback(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(pdf.headers["content-type"]).toContain("application/pdf");
      expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe("%PDF");
      await agent.get(`/api/v1/budgets/${id}/variance/export/docx`).expect(400);
      await agent.get(`/api/v1/budgets/${id}/variance/export/csv?throughPeriod=9`).expect(422);
      const exportsLogged = await prisma!.auditLog.findMany({
        where: { companyId: adminCompanyId, action: "BUDGET_VARIANCE_EXPORTED", entityType: "BUDGET", entityId: id },
        orderBy: { id: "asc" },
      });
      expect(exportsLogged.map((row) => (row.details as { format: string }).format)).toEqual(["CSV", "XLSX", "PDF"]);
      await agent
        .delete(`/api/v1/budgets/${id}`)
        .set("X-CSRF-Token", csrf)
        .send({ version: approved.body.version })
        .expect(422);
      const reopened = await agent
        .post(`/api/v1/budgets/${id}/reopen`)
        .set("X-CSRF-Token", csrf)
        .send({ version: approved.body.version, reason: "Change it" })
        .expect(200);
      await agent
        .delete(`/api/v1/budgets/${id}`)
        .set("X-CSRF-Token", csrf)
        .send({ version: reopened.body.version })
        .expect(204);
      await agent.get(`/api/v1/budgets/${id}`).expect(404);
    });
  });
});
