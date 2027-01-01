import type { PrismaClient } from "@prisma/client";
import { ApprovalDecisionEligibility } from "../../src/approvals/approval-decision-eligibility.js";

/** The real permission checks, for a company whose subscription covers every module. */
export const subscribedApprovalEligibility = () => new ApprovalDecisionEligibility({
  resolve: async (_companyId, permissions) => ({ moduleCodes: [], permissions: [...permissions] }),
});

/** Gives an existing company member a role that may decide approvals, payroll ones included. */
export async function grantApprovalDecider(db: PrismaClient, input: { companyId: bigint; userId: bigint; code: string }) {
  const role = await db.role.create({ data: { companyId: input.companyId, code: input.code, nameAr: "معتمد اختبار" } });
  const permissions = await db.permission.findMany({ where: { code: { in: ["approvals.decide", "payroll.view"] } }, select: { id: true } });
  await db.rolePermission.createMany({ data: permissions.map(({ id }) => ({ roleId: role.id, permissionId: id })) });
  await db.userCompanyRole.create({ data: { userId: input.userId, companyId: input.companyId, roleId: role.id } });
}
