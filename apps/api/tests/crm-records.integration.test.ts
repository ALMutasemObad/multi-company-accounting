import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaAuditAppendAdapter } from "../src/audit/prisma-audit-append-adapter.js";
import { CrmCurrencyAdapter } from "../src/companies/crm-currency-adapter.js";
import { CrmService } from "../src/crm/crm-service.js";
import { createDatabase } from "../src/database.js";
import { CrmWorkforceAdapter } from "../src/hr/crm-workforce-adapter.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

describe.runIf(enabled)("CRM direct opportunities, edits, lead disqualification and activity cancel (ADR-086) with MariaDB", () => {
  let companyId: bigint, userId: bigint, customerId: bigint, inactiveCustomerId: bigint, currencyId: bigint;
  let ownerPublicId: string, otherOwnerPublicId: string;
  let crm: CrmService;
  const context = () => ({ companyId, userId });
  const operations = ["crm.create-opportunity", "crm.update-opportunity", "crm.disqualify-lead", "crm.cancel-activity", "crm.create-activity", "crm.lose-opportunity"];

  async function clean() {
    await prisma!.crmActivity.deleteMany({ where: { companyId, subject: { startsWith: "IT-REC-" } } });
    await prisma!.crmOpportunity.deleteMany({ where: { companyId, title: { startsWith: "IT-REC-" } } });
    await prisma!.crmLead.deleteMany({ where: { companyId, displayName: { startsWith: "IT-REC-" } } });
    await prisma!.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: operations } } });
    await prisma!.auditLog.deleteMany({ where: { companyId, action: { in: ["CRM_OPPORTUNITY_UPDATED", "CRM_LEAD_DISQUALIFIED", "CRM_ACTIVITY_CANCELLED"] } } });
    await prisma!.employee.deleteMany({ where: { companyId, employeeNumber: { in: ["IT-REC-OWNER", "IT-REC-OTHER"] } } });
    await prisma!.customer.deleteMany({ where: { companyId, code: { in: ["IT-REC-CLIENT", "IT-REC-GONE"] } } });
    await prisma!.account.deleteMany({ where: { companyId, code: "IT-REC-AR" } });
  }

  beforeAll(async () => {
    userId = (await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } })).id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId, isActive: true } })).companyId;
    await clean();
    const types = Object.fromEntries((await prisma!.accountType.findMany()).map((type) => [type.code, type.id]));
    const arId = (await prisma!.account.create({ data: { companyId, accountTypeId: types.ASSET!, code: "IT-REC-AR", nameAr: "ذمم سجلات CRM", level: 1, allowsPosting: true } })).id;
    customerId = (await prisma!.customer.create({ data: { companyId, receivableAccountId: arId, code: "IT-REC-CLIENT", nameAr: "شركة الريان" } })).id;
    inactiveCustomerId = (await prisma!.customer.create({ data: { companyId, receivableAccountId: arId, code: "IT-REC-GONE", nameAr: "عميل معطل", isActive: false } })).id;
    currencyId = (await prisma!.companyCurrency.findFirstOrThrow({ where: { companyId, isActive: true } })).currencyId;
    const employee = { companyId, employmentType: "FULL_TIME" as const, hireDate: new Date("2047-01-01T00:00:00.000Z"), createdById: userId, updatedById: userId };
    ownerPublicId = (await prisma!.employee.create({ data: { ...employee, employeeNumber: "IT-REC-OWNER", nameAr: "مالك أول" } })).publicId;
    otherOwnerPublicId = (await prisma!.employee.create({ data: { ...employee, employeeNumber: "IT-REC-OTHER", nameAr: "مالك ثان" } })).publicId;
    const customers = {
      findActiveCustomer: async (tx: { customer: NonNullable<typeof prisma>["customer"] }, company: bigint, id: bigint) => {
        const row = await tx.customer.findFirst({ where: { id, companyId: company, isActive: true } });
        return row ? { customerId: row.id } : null;
      },
      listActiveCustomers: async () => [],
    };
    // Assignable owners need a linked active user account; the test owners stand in for that rule, which the HR adapter's own tests cover.
    const real = new CrmWorkforceAdapter(prisma!);
    const workforce = {
      findAssignable: async (_tx: unknown, company: bigint, publicId: string) => {
        const row = await prisma!.employee.findFirst({ where: { companyId: company, publicId, employeeNumber: { startsWith: "IT-REC-" } } });
        return row ? { employeeId: row.id, publicId: row.publicId, employeeNumber: row.employeeNumber, nameAr: row.nameAr, nameEn: row.nameEn } : null;
      },
      listAssignable: real.listAssignable.bind(real),
      listByInternalIds: real.listByInternalIds.bind(real),
    };
    crm = new CrmService(prisma!, workforce, customers as never, { provisionCustomer: async () => { throw new Error("not used"); } } as never, new CrmCurrencyAdapter(prisma!), new PrismaAuditAppendAdapter());
  });

  afterAll(async () => {
    if (!prisma) return;
    await clean();
    await prisma.$disconnect();
  });

  it("opens an opportunity straight for an active customer, with the estimate and currency together", async () => {
    const input = { customerId, title: "IT-REC-تجديد عقد الصيانة", ownerEmployeeId: ownerPublicId, estimatedAmount: "12500.5", currencyId, probabilityBps: 6000, idempotencyKey: "it-rec-create-key-01" };
    const created = await crm.createOpportunity(context(), input);
    expect(created.opportunity).toMatchObject({ customerId: customerId.toString(), leadId: null, stage: "DISCOVERY", estimatedAmount: "12500.5000", currencyId: currencyId.toString(), project: null, version: 0 });
    expect(created.opportunity.code).toMatch(/^OPP-\d+$/u);
    expect(await crm.createOpportunity(context(), input)).toEqual(created);
    await expect(crm.createOpportunity(context(), { ...input, customerId: inactiveCustomerId, idempotencyKey: "it-rec-create-key-02" })).rejects.toMatchObject({ reason: "CUSTOMER_NOT_FOUND" });
    await expect(crm.createOpportunity(context(), { ...input, currencyId: null, idempotencyKey: "it-rec-create-key-03" })).rejects.toMatchObject({ reason: "CURRENCY_NOT_ENABLED" });
    await expect(crm.createOpportunity(context(), { ...input, ownerEmployeeId: "00000000-0000-4000-8000-000000000000", idempotencyKey: "it-rec-create-key-04" })).rejects.toMatchObject({ reason: "OWNER_NOT_ASSIGNABLE" });
  });

  it("edits an open opportunity, keeps an amount's currency, and refuses a closed one", async () => {
    const { opportunity } = await crm.createOpportunity(context(), { customerId, title: "IT-REC-استشارة", ownerEmployeeId: ownerPublicId, estimatedAmount: "100", currencyId, probabilityBps: 3000, idempotencyKey: "it-rec-create-key-05" });
    const edited = await crm.updateOpportunity(context(), opportunity.id, { version: 0, title: "IT-REC-استشارة موسعة", ownerEmployeeId: otherOwnerPublicId, expectedCloseDate: "2047-09-30", estimatedAmount: "250.25", idempotencyKey: "it-rec-update-key-01" });
    expect(edited.opportunity).toMatchObject({ title: "IT-REC-استشارة موسعة", expectedCloseDate: "2047-09-30", estimatedAmount: "250.2500", currencyId: currencyId.toString(), version: 1 });
    expect(edited.opportunity.owner).toMatchObject({ nameAr: "مالك ثان" });
    const cleared = await crm.updateOpportunity(context(), opportunity.id, { version: 1, estimatedAmount: null, currencyId: null, expectedCloseDate: null, idempotencyKey: "it-rec-update-key-02" });
    expect(cleared.opportunity).toMatchObject({ estimatedAmount: null, currencyId: null, expectedCloseDate: null, title: "IT-REC-استشارة موسعة", version: 2 });
    await expect(crm.updateOpportunity(context(), opportunity.id, { version: 2, estimatedAmount: "5", idempotencyKey: "it-rec-update-key-03" })).rejects.toMatchObject({ reason: "CURRENCY_NOT_ENABLED" });
    await expect(crm.updateOpportunity(context(), opportunity.id, { version: 1, title: "قديم", idempotencyKey: "it-rec-update-key-04" })).rejects.toMatchObject({ reason: "VERSION_CONFLICT" });
    await crm.loseOpportunity(context(), opportunity.id, { version: 2, reason: "أجّل العميل", idempotencyKey: "it-rec-lose-key-0001" });
    await expect(crm.updateOpportunity(context(), opportunity.id, { version: 3, title: "بعد الإغلاق", idempotencyKey: "it-rec-update-key-05" })).rejects.toMatchObject({ reason: "INVALID_STATE_TRANSITION" });
    const audit = await prisma!.auditLog.findFirstOrThrow({ where: { companyId, entityId: opportunity.id, action: "CRM_OPPORTUNITY_UPDATED" }, orderBy: { id: "asc" } });
    expect(audit.details).toMatchObject({ fields: ["title", "ownerEmployeeId", "expectedCloseDate", "estimatedAmount"] });
  });

  it("disqualifies a new or contacted lead with a reason, but not a qualified one", async () => {
    const owner = await prisma!.employee.findFirstOrThrow({ where: { publicId: ownerPublicId } });
    const lead = (status: "NEW" | "QUALIFIED", n: number) => prisma!.crmLead.create({ data: {
      companyId, code: `IT-REC-L${n}`, kind: "ORGANIZATION", displayName: `IT-REC-عميل محتمل ${n}`, source: "WEBSITE", status,
      ownerEmployeeId: owner.id, createdById: userId, updatedById: userId,
    } });
    const fresh = await lead("NEW", 1);
    const result = await crm.disqualifyLead(context(), fresh.publicId, { version: 0, reason: " خارج نطاق خدماتنا ", idempotencyKey: "it-rec-disq-key-0001" });
    expect(result.lead).toMatchObject({ status: "DISQUALIFIED", disqualificationReason: "خارج نطاق خدماتنا", version: 1 });
    await expect(crm.disqualifyLead(context(), fresh.publicId, { version: 1, reason: "مرة ثانية", idempotencyKey: "it-rec-disq-key-0002" })).rejects.toMatchObject({ reason: "INVALID_STATE_TRANSITION" });
    const qualified = await lead("QUALIFIED", 2);
    await expect(crm.disqualifyLead(context(), qualified.publicId, { version: 0, reason: "تأخر", idempotencyKey: "it-rec-disq-key-0003" })).rejects.toMatchObject({ reason: "INVALID_STATE_TRANSITION" });
  });

  it("cancels an open activity once, with the reason kept", async () => {
    const { opportunity } = await crm.createOpportunity(context(), { customerId, title: "IT-REC-متابعة", ownerEmployeeId: ownerPublicId, probabilityBps: 1000, idempotencyKey: "it-rec-create-key-06" });
    const { activity } = await crm.createActivity(context(), { parentType: "OPPORTUNITY", parentId: opportunity.id, type: "CALL", subject: "IT-REC-اتصال", assignedEmployeeId: ownerPublicId, idempotencyKey: "it-rec-activity-key-1" });
    const cancelled = await crm.cancelActivity(context(), activity.id, { version: 0, reason: "سُجّل بالخطأ", idempotencyKey: "it-rec-cancel-key-001" });
    expect(cancelled.activity).toMatchObject({ status: "CANCELLED", cancellationReason: "سُجّل بالخطأ", completedAt: null, version: 1 });
    expect(cancelled.activity.assignee).toMatchObject({ nameAr: "مالك أول" });
    await expect(crm.completeActivity(context(), activity.id, { version: 1, idempotencyKey: "it-rec-complete-key-1" })).rejects.toMatchObject({ reason: "INVALID_STATE_TRANSITION" });
    await expect(crm.cancelActivity(context(), activity.id, { version: 1, reason: "مجددًا", idempotencyKey: "it-rec-cancel-key-002" })).rejects.toMatchObject({ reason: "INVALID_STATE_TRANSITION" });
  });
});
