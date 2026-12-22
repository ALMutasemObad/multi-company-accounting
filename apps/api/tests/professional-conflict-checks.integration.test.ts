import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase } from "../src/database.js";
import { ProfessionalConflictCheckService } from "../src/projects/professional-conflict-check-service.js";
import { ProfessionalProjectService } from "../src/projects/professional-project-service.js";
import { ProfessionalCustomerAdapter } from "../src/sales/professional-customer-adapter.js";
import { ProfessionalPeopleAdapter } from "../src/users/professional-people-adapter.js";
import { ProfessionalEmployeeAdapter } from "../src/hr/professional-employee-adapter.js";
import { ProfessionalOpportunityAdapter } from "../src/crm/professional-opportunity-adapter.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

describe.runIf(enabled)("conflict-of-interest checks before a legal matter (ADR-081) with MariaDB", () => {
  let companyId: bigint, userId: bigint, customerId: bigint, otherCustomerId: bigint, arId: bigint;
  let now = new Date("2047-05-01T09:00:00.000Z");
  let checks: ProfessionalConflictCheckService;
  let projects: ProfessionalProjectService;
  const context = () => ({ companyId, userId });
  const operations = ["CREATE_PROFESSIONAL_CONFLICT_CHECK", "CREATE_PROFESSIONAL_PROJECT"];

  async function clean() {
    const mine = { companyId, subject: { startsWith: "IT-CC-" } };
    const linked = await prisma!.professionalConflictCheck.findMany({ where: { ...mine, projectId: { not: null } }, select: { projectId: true } });
    await prisma!.professionalConflictMatch.deleteMany({ where: { companyId, OR: [{ conflictCheck: mine }, { sourceParty: { conflictCheck: mine } }] } });
    await prisma!.professionalConflictParty.deleteMany({ where: { companyId, conflictCheck: mine } });
    await prisma!.professionalConflictCheck.deleteMany({ where: mine });
    const projectIds = linked.map((row) => row.projectId!).concat(
      (await prisma!.professionalProject.findMany({ where: { companyId, nameAr: { startsWith: "IT-CC-" } }, select: { id: true } })).map((row) => row.id),
    );
    if (projectIds.length) {
      await prisma!.professionalProjectMember.deleteMany({ where: { companyId, projectId: { in: projectIds } } });
      await prisma!.professionalProject.deleteMany({ where: { companyId, id: { in: projectIds } } });
    }
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma!.auditLog.deleteMany({ where: { companyId, entityType: "PROFESSIONAL_CONFLICT_CHECK" } });
    await prisma!.customer.deleteMany({ where: { companyId, code: { in: ["IT-CC-CLIENT", "IT-CC-OTHER"] } } });
    await prisma!.account.deleteMany({ where: { companyId, code: "IT-CC-AR" } });
  }

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true } })).companyId;
    await clean();
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    arId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.ASSET!, code: "IT-CC-AR", nameAr: "ذمم فحص التعارض", level: 1, allowsPosting: true } })).id;
    customerId = (await prisma!.customer.create({ data: { companyId, receivableAccountId: arId, code: "IT-CC-CLIENT", nameAr: "شركة الواحة للمقاولات" } })).id;
    otherCustomerId = (await prisma!.customer.create({ data: { companyId, receivableAccountId: arId, code: "IT-CC-OTHER", nameAr: "مؤسسة الرّمال الذهبية", nameEn: "Golden Sands Est" } })).id;
    checks = new ProfessionalConflictCheckService(prisma!, new ProfessionalCustomerAdapter(prisma!), () => now);
    projects = new ProfessionalProjectService(prisma!, new ProfessionalCustomerAdapter(prisma!), new ProfessionalPeopleAdapter(prisma!), new ProfessionalEmployeeAdapter(prisma!), new ProfessionalOpportunityAdapter());
  });

  afterAll(async () => {
    if (!prisma) return;
    await clean();
    await prisma.$disconnect();
  });

  it("lists candidates from earlier parties and customers, then needs a reasoned human decision", async () => {
    const first = await checks.create(context(), {
      subject: "IT-CC-نزاع توريد",
      customerId,
      parties: [{ role: "CLIENT", name: "شركة الواحة للمقاولات" }, { role: "ADVERSE", name: "مصنع الصخرة الحديث" }],
    }, "it-cc-first-check");
    expect(first.code).toMatch(/^CC-\d{6}$/u);
    expect(first.status).toBe("PENDING");
    // The client party is the existing customer itself.
    expect(first.matches).toEqual(expect.arrayContaining([expect.objectContaining({ partyNumber: 1, source: "CUSTOMER", kind: "EXACT", sourceCustomer: { id: customerId.toString(), code: "IT-CC-CLIENT" } })]));
    expect(await checks.create(context(), {
      subject: "IT-CC-نزاع توريد",
      customerId,
      parties: [{ role: "CLIENT", name: "شركة الواحة للمقاولات" }, { role: "ADVERSE", name: "مصنع الصخرة الحديث" }],
    }, "it-cc-first-check")).toEqual(first);

    // A new prospective client whose adversary is the earlier client, spelled differently, and an alias that is a customer.
    const second = await checks.create(context(), {
      subject: "IT-CC-مطالبة مقاول",
      parties: [
        { role: "CLIENT", name: "مصنع الصخره", aliases: ["الصخرة الحديث"] },
        { role: "ADVERSE", name: "الواحة للمقاولات" },
        { role: "RELATED", name: "الرمال الذهبية", aliases: ["golden sands"] },
      ],
    }, "it-cc-second-check");
    const summary = second.matches.map((match) => [match.partyNumber, match.source, match.kind, match.sourceConflictCheck?.code ?? match.sourceCustomer?.code]);
    expect(summary).toEqual(expect.arrayContaining([
      [1, "PARTY", "CONTAINS", first.code],
      [2, "PARTY", "CONTAINS", first.code],
      [2, "CUSTOMER", "CONTAINS", "IT-CC-CLIENT"],
      [3, "CUSTOMER", "CONTAINS", "IT-CC-OTHER"],
    ]));
    expect(second.matches.find((match) => match.partyNumber === 1 && match.source === "PARTY")?.sourceRole).toBe("ADVERSE");

    await expect(checks.decide(context(), BigInt(second.id), { version: 2, decision: "CLEARED", reason: "لا تعارض بعد المراجعة" }))
      .rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    const declined = await checks.decide(context(), BigInt(second.id), { version: 1, decision: "DECLINED", reason: "الطرف الخصم عميل حالي للمكتب" });
    expect(declined).toMatchObject({ status: "DECLINED", decisionReason: "الطرف الخصم عميل حالي للمكتب", validUntil: null, version: 2 });
    await expect(checks.search(context(), BigInt(second.id), 2)).rejects.toMatchObject({ reason: "INVALID_STATE" });

    const searched = await checks.search(context(), BigInt(first.id), 1);
    expect(searched.version).toBe(2);
    // The second check's parties now appear as candidates for the first.
    expect(searched.matches.some((match) => match.source === "PARTY" && match.sourceConflictCheck?.code === second.code)).toBe(true);
    const audit = await prisma!.auditLog.findMany({ where: { companyId, entityType: "PROFESSIONAL_CONFLICT_CHECK", entityId: second.id }, select: { action: true } });
    expect(audit.map((row) => row.action)).toEqual(expect.arrayContaining(["PROFESSIONAL_CONFLICT_CHECK_CREATED", "PROFESSIONAL_CONFLICT_CHECK_DECLINED"]));
  }, 30_000);

  it("opens one legal matter only on a cleared, fresh check for the same client", async () => {
    const check = await checks.create(context(), { subject: "IT-CC-استشارة عقد", customerId, parties: [{ role: "CLIENT", name: "شركة الواحة للمقاولات" }] }, "it-cc-matter-check");
    const project = (key: string, extra: object = {}) => projects.createProject(context(), {
      customerId, nameAr: `IT-CC-قضية ${key}`, kind: "LEGAL_MATTER", billingModel: "FIXED_FEE", startDate: "2047-05-01", idempotencyKey: `it-cc-project-${key}`, ...extra,
    });
    await expect(project("pending", { conflictCheckId: BigInt(check.id) })).rejects.toMatchObject({ reason: "CONFLICT_CHECK_NOT_CLEARED" });
    await checks.decide(context(), BigInt(check.id), { version: 1, decision: "CLEARED", reason: "المطابقة الوحيدة هي العميل نفسه" });
    await expect(project("other-client", { customerId: otherCustomerId, conflictCheckId: BigInt(check.id) })).rejects.toMatchObject({ reason: "CONFLICT_CHECK_CUSTOMER_MISMATCH" });
    await expect(project("not-legal", { kind: "CONSULTING_ENGAGEMENT", conflictCheckId: BigInt(check.id) })).rejects.toMatchObject({ reason: "CONFLICT_CHECK_NOT_ALLOWED" });
    await expect(project("missing", { conflictCheckId: 999_999_999n })).rejects.toMatchObject({ reason: "CONFLICT_CHECK_NOT_FOUND" });
    const available = await checks.list(context(), { page: 1, pageSize: 25, available: true, customerId });
    expect(available.data.map((row) => row.id)).toContain(check.id);

    const opened = await project("opened", { conflictCheckId: BigInt(check.id) });
    expect(opened.project.kind).toBe("LEGAL_MATTER");
    const linked = await checks.get(context(), BigInt(check.id));
    expect(linked.project).toEqual({ id: opened.project.id, code: opened.project.code });
    expect((await checks.list(context(), { page: 1, pageSize: 25, available: true, customerId })).data.map((row) => row.id)).not.toContain(check.id);
    await expect(project("again", { conflictCheckId: BigInt(check.id) })).rejects.toMatchObject({ reason: "CONFLICT_CHECK_ALREADY_USED" });

    const old = await checks.create(context(), { subject: "IT-CC-قضية قديمة", customerId, parties: [{ role: "CLIENT", name: "شركة الواحة للمقاولات" }] }, "it-cc-old-check");
    await checks.decide(context(), BigInt(old.id), { version: 1, decision: "CLEARED", reason: "لا تعارض بعد المراجعة" });
    now = new Date("2047-08-15T09:00:00.000Z");
    expect((await checks.list(context(), { page: 1, pageSize: 25, available: true, customerId })).data.map((row) => row.id)).not.toContain(old.id);
    // The project service reads the real clock, so move the decision back instead.
    await prisma!.professionalConflictCheck.update({ where: { id: BigInt(old.id) }, data: { decidedAt: new Date(Date.now() - 91 * 86_400_000) } });
    await expect(project("expired", { conflictCheckId: BigInt(old.id) })).rejects.toMatchObject({ reason: "CONFLICT_CHECK_EXPIRED" });
  }, 30_000);
});
