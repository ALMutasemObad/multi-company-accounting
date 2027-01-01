import type { Prisma } from '@prisma/client';

/** The one rule for "holds this permission in this company": an active role on an active membership, user and company. */
export async function hasActivePermission(
  client: Pick<Prisma.TransactionClient, 'userCompanyRole'>,
  input: { userId: bigint; companyId: bigint; code: string },
): Promise<boolean> {
  const assignment = await client.userCompanyRole.findFirst({
    where: {
      userId: input.userId,
      companyId: input.companyId,
      assignment: { isActive: true, user: { isActive: true }, company: { isActive: true } },
      role: { isActive: true, permissions: { some: { permission: { code: input.code } } } },
    },
    select: { roleId: true },
  });
  return Boolean(assignment);
}
