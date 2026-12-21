import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaAuditAppendAdapter } from "../src/audit/prisma-audit-append-adapter.js";
import { CrmCurrencyAdapter } from "../src/companies/crm-currency-adapter.js";
import { ProfessionalOpportunityAdapter } from "../src/crm/professional-opportunity-adapter.js";
import { CrmService } from "../src/crm/crm-service.js";
import { createDatabase } from "../src/database.js";
import { CrmWorkforceAdapter } from "../src/hr/crm-workforce-adapter.js";
import { ProfessionalEmployeeAdapter } from "../src/hr/professional-employee-adapter.js";
import { ProfessionalProjectService } from "../src/projects/professional-project-service.js";
import { ProfessionalCustomerAdapter } from "../src/sales/professional-customer-adapter.js";
import { ProfessionalPeopleAdapter } from "../src/users/professional-people-adapter.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

describe.runIf(enabled)("CRM opportunity outcomes and opening a project from a win (ADR-082) with MariaDB", () => {
  let companyId: bigint, userId: bigint, ownerId: bigint, customerId: bigint, otherCustomerId: bigint;
  let crm: CrmService;
  let projects: ProfessionalProjectService;
  let sequence = 0;
  const context = () => ({ companyId, userId });
  const operations = ["crm.win-opportunity", "crm.lose-opportunity", "crm.reopen-opportunity", "CREATE_PROFESSIONAL_PROJECT"];

  async function clean() {
    const mine = { companyId, code: { startsWith: "IT-OPP-" } };
    const linked = await prisma!.crmOpportunity.findMany({ where: { ...mine, projectId: { not: null } }, select: { projectId: true } });
    await prisma!.crmOpportunity.updateMany({ where: mine, data: { projectId: null } });
    const projectIds = linked.map((row) => row.projectId!).concat(
      (await prisma!.professionalProject.findMany({ where: { companyId, nameAr: { startsWith: "IT-OPP-" } }, select: { id: true } })).map((row) => row.id),
    );
    if (projectIds.length) {
      await prisma!.professionalProjectMember.deleteMany({ where: { companyId, projectId: { in: projectIds } } });
      await prisma!.professionalProject.deleteMany({ where: { companyId, id: { in: projectIds } } });
    }
    await prisma!.crmOpportunity.deleteMany({ where: mine });
    await prisma!.crmLead.deleteMany({ where: mine });
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma!.auditLog.deleteMany({ where: { companyId, entityType: "CRM_OPPORTUNITY", action: { in: ["CRM_OPPORTUNITY_WON", "CRM_OPPORTUNITY_LOST", "CRM_OPPORTUNITY_REOPENED"] } } });
    await prisma!.employee.deleteMany({ where: { companyId, employeeNumber: "IT-OPP-OWNER" } });
    await prisma!.customer.deleteMany({ where: { companyId, code: { in: ["IT-OPP-CLIENT", "IT-OPP-OTHER"] } } });
    await prisma!.account.deleteMany({ where: { companyId, code: "IT-OPP-AR" } });
  }

  /** An open opportunity straight in the table, as qualify-and-convert would leave it. */
  async function opportunity(stage: "DISCOVERY" | "PROPOSAL" | "NEGOTIATION") {
    sequence += 1;
    const row = await prisma!.crmOpportunity.create({ data: {
      companyId,
      code: `IT-OPP-${sequence}`,
      customerId,
      title: `IT-OPP-فرصة ${sequence}`,
      stage,
      ownerEmployeeId: ownerId,
      probabilityBps: 6000,
      createdById: userId,
      updatedById: userId,
    } });
    return row.publicId;
  }

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true } })).companyId;
    await clean();
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    const arId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.ASSET!, code: "IT-OPP-AR", nameAr: "ذمم فرص CRM", level: 1, allowsPosting: true } })).id;
    customerId = (await prisma!.customer.create({ data: { companyId, receivableAccountId: arId, code: "IT-OPP-CLIENT", nameAr: "شركة النخيل القانونية" } })).id;
    otherCustomerId = (await prisma!.customer.create({ data: { companyId, receivableAccountId: arId, code: "IT-OPP-OTHER", nameAr: "مؤسسة الأفق" } })).id;
    ownerId = (await prisma!.employee.create({ data: {
      companyId, employeeNumber: "IT-OPP-OWNER", nameAr: "مالك فرص اختباري", employmentType: "FULL_TIME",
      hireDate: new Date("2047-01-01T00:00:00.000Z"), createdById: userId, updatedById: userId,
    } })).id;
    const unused = () => { throw new Error("not used here"); };
    crm = new CrmService(
      prisma!,
      new CrmWorkforceAdapter(prisma!),
      { findActiveCustomer: unused, listActiveCustomers: unused } as never,
      { provisionCustomer: unused } as never,
      new CrmCurrencyAdapter(prisma!),
      new PrismaAuditAppendAdapter(),
    );
    projects = new ProfessionalProjectService(prisma!, new ProfessionalCustomerAdapter(prisma!), new ProfessionalPeopleAdapter(prisma!), new ProfessionalEmployeeAdapter(prisma!), new ProfessionalOpportunityAdapter());
  });

  afterAll(async () => {
    if (!prisma) return;
    await clean();
    await prisma.$disconnect();
  });

  it("wins an open opportunity once, needs a customer, and replays by key", async () => {
    const id = await opportunity("NEGOTIATION");
    await expect(crm.winOpportunity(context(), id, { version: 1, idempotencyKey: "it-opp-win-stale-key" })).rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    const won = await crm.winOpportunity(context(), id, { version: 0, idempotencyKey: "it-opp-win-key-0001" });
    expect(won.opportunity).toMatchObject({ stage: "WON", probabilityBps: 10000, lostReason: null, lostAt: null, project: null, version: 1 });
    expect(won.opportunity.wonAt).not.toBeNull();
    expect(won.opportunity.owner).toMatchObject({ nameAr: "مالك فرص اختباري" });
    expect(await crm.winOpportunity(context(), id, { version: 0, idempotencyKey: "it-opp-win-key-0001" })).toEqual(won);
    await expect(crm.winOpportunity(context(), id, { version: 1, idempotencyKey: "it-opp-win-key-0002" })).rejects.toMatchObject({ reason: "INVALID_STATE_TRANSITION" });
    await expect(crm.loseOpportunity(context(), id, { version: 1, reason: "متأخر", idempotencyKey: "it-opp-lose-won-key" })).rejects.toMatchObject({ reason: "INVALID_STATE_TRANSITION" });

    const audit = await prisma!.auditLog.findMany({ where: { companyId, entityType: "CRM_OPPORTUNITY", entityId: id }, select: { action: true } });
    expect(audit.map((row) => row.action)).toEqual(["CRM_OPPORTUNITY_WON"]);
  });

  it("refuses a win while the lead is not yet converted to a customer", async () => {
    sequence += 1;
    const lead = await prisma!.crmLead.create({ data: {
      companyId, code: `IT-OPP-LEAD-${sequence}`, kind: "ORGANIZATION", displayName: "IT-OPP-عميل محتمل", source: "REFERRAL",
      status: "QUALIFIED", ownerEmployeeId: ownerId, createdById: userId, updatedById: userId,
    } });
    const id = (await prisma!.crmOpportunity.create({ data: {
      companyId, code: `IT-OPP-${sequence}`, leadId: lead.id, title: "IT-OPP-فرصة بلا عميل", stage: "PROPOSAL",
      ownerEmployeeId: ownerId, probabilityBps: 5000, createdById: userId, updatedById: userId,
    } })).publicId;
    await expect(crm.winOpportunity(context(), id, { version: 0, idempotencyKey: "it-opp-win-no-customer" })).rejects.toMatchObject({ reason: "CUSTOMER_REQUIRED" });
    expect((await prisma!.crmOpportunity.findUniqueOrThrow({ where: { publicId: id } })).stage).toBe("PROPOSAL");
  });

  it("loses with a reason and reopens to the open stage it left", async () => {
    const id = await opportunity("PROPOSAL");
    const lost = await crm.loseOpportunity(context(), id, { version: 0, reason: "  اختار العميل مكتبًا آخر  ", idempotencyKey: "it-opp-lose-key-0001" });
    expect(lost.opportunity).toMatchObject({ stage: "LOST", probabilityBps: 0, lostReason: "اختار العميل مكتبًا آخر", wonAt: null, version: 1 });
    const reopened = await crm.reopenOpportunity(context(), id, { version: 1, reason: "عاد العميل بطلب جديد", probabilityBps: 4500, idempotencyKey: "it-opp-reopen-key-01" });
    expect(reopened.opportunity).toMatchObject({ stage: "PROPOSAL", probabilityBps: 4500, lostReason: null, lostAt: null, wonAt: null, version: 2 });
    await expect(crm.reopenOpportunity(context(), id, { version: 2, reason: "مرة أخرى", probabilityBps: 4500, idempotencyKey: "it-opp-reopen-key-02" })).rejects.toMatchObject({ reason: "INVALID_STATE_TRANSITION" });
    const audit = await prisma!.auditLog.findMany({ where: { companyId, entityType: "CRM_OPPORTUNITY", entityId: id }, orderBy: { id: "asc" }, select: { action: true, details: true } });
    expect(audit.map((row) => row.action)).toEqual(["CRM_OPPORTUNITY_LOST", "CRM_OPPORTUNITY_REOPENED"]);
    expect(audit[1]!.details).toMatchObject({ from: "LOST", to: "PROPOSAL", reason: "عاد العميل بطلب جديد" });
  });

  it("opens one project from a won opportunity of the same customer, then refuses to reopen it", async () => {
    const id = await opportunity("NEGOTIATION");
    const open = (key: string, extra: object = {}) => projects.createProject(context(), {
      customerId, nameAr: `IT-OPP-مشروع ${key}`, kind: "CONSULTING_ENGAGEMENT", billingModel: "FIXED_FEE", startDate: "2047-05-01",
      opportunityId: id, idempotencyKey: `it-opp-project-${key}`, ...extra,
    });
    await expect(open("not-won")).rejects.toMatchObject({ reason: "OPPORTUNITY_NOT_WON" });
    // The refused project rolled back with its claim.
    expect(await prisma!.professionalProject.count({ where: { companyId, nameAr: "IT-OPP-مشروع not-won" } })).toBe(0);
    await crm.winOpportunity(context(), id, { version: 0, idempotencyKey: "it-opp-win-key-0003" });
    await expect(open("other-client", { customerId: otherCustomerId })).rejects.toMatchObject({ reason: "OPPORTUNITY_CUSTOMER_MISMATCH" });
    await expect(open("missing", { opportunityId: "00000000-0000-4000-8000-000000000000" })).rejects.toMatchObject({ reason: "OPPORTUNITY_NOT_FOUND" });

    const opened = await open("opened");
    const listed = await crm.listOpportunities(context(), { page: 1, pageSize: 100, search: "IT-OPP-" });
    const row = listed.data.find((item) => item.id === id)!;
    expect(row.project).toEqual({ id: opened.project.id, code: opened.project.code });
    expect(row.version).toBe(2);
    await expect(open("again")).rejects.toMatchObject({ reason: "OPPORTUNITY_ALREADY_OPENED" });
    await expect(crm.reopenOpportunity(context(), id, { version: 2, reason: "تصحيح", probabilityBps: 5000, idempotencyKey: "it-opp-reopen-key-03" })).rejects.toMatchObject({ reason: "PROJECT_ALREADY_OPENED" });
    // The database refuses a project link on an opportunity that is not won.
    await expect(prisma!.$executeRaw`UPDATE crm_opportunities SET stage = 'NEGOTIATION', won_at = NULL WHERE public_id = ${id}`).rejects.toThrow();
  });

  it("keeps two concurrent openings to one project", async () => {
    const id = await opportunity("NEGOTIATION");
    await crm.winOpportunity(context(), id, { version: 0, idempotencyKey: "it-opp-win-key-0004" });
    const attempt = (key: string) => projects.createProject(context(), {
      customerId, nameAr: `IT-OPP-سباق ${key}`, kind: "PROFESSIONAL_PROJECT", billingModel: "TIME_AND_MATERIALS", startDate: "2047-05-01",
      opportunityId: id, idempotencyKey: `it-opp-race-${key}`,
    });
    const results = await Promise.allSettled([attempt("a"), attempt("b")]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ reason: "OPPORTUNITY_ALREADY_OPENED" });
    expect(await prisma!.professionalProject.count({ where: { companyId, nameAr: { startsWith: "IT-OPP-سباق" } } })).toBe(1);
  }, 30_000);

  it("never reaches another company's opportunity", async () => {
    const id = await opportunity("NEGOTIATION");
    const seeded = await prisma!.company.findUniqueOrThrow({ where: { id: companyId } });
    const foreignId = (await prisma!.company.create({ data: { organizationId: seeded.organizationId, baseCurrencyId: seeded.baseCurrencyId, name: "IT-OPP-Foreign", timezone: "Asia/Riyadh" } })).id;
    try {
      await expect(crm.winOpportunity({ companyId: foreignId, userId }, id, { version: 0, idempotencyKey: "it-opp-foreign-key-1" })).rejects.toMatchObject({ reason: "NOT_FOUND" });
    } finally {
      await prisma!.idempotencyRecord.deleteMany({ where: { companyId: foreignId } });
      await prisma!.company.delete({ where: { id: foreignId } });
    }
  });
});
