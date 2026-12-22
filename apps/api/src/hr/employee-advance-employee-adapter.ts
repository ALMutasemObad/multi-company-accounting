import { Prisma } from "@prisma/client";
import type { EmployeeAdvanceEmployeePort } from "../employee-advances/employee-advance-reference-ports.js";

const select = { id: true, publicId: true, employeeNumber: true, nameAr: true, status: true } as const;

export class EmployeeAdvanceEmployeeAdapter implements EmployeeAdvanceEmployeePort {
  search(tx: Prisma.TransactionClient, companyId: bigint, search?: string) {
    return tx.employee.findMany({
      where: {
        companyId,
        status: { not: "TERMINATED" },
        ...(search ? { OR: [{ nameAr: { contains: search } }, { employeeNumber: { contains: search } }] } : {}),
      },
      select,
      orderBy: { employeeNumber: "asc" },
      take: 50,
    });
  }

  async lock(tx: Prisma.TransactionClient, companyId: bigint, publicId: string) {
    const rows = await tx.$queryRaw<Array<{ id: bigint }>>(Prisma.sql`
      SELECT id FROM employees WHERE company_id = ${companyId} AND public_id = ${publicId} FOR UPDATE`);
    if (rows.length !== 1) return null;
    return tx.employee.findFirst({ where: { id: rows[0]!.id, companyId }, select });
  }

  byIds(tx: Prisma.TransactionClient, companyId: bigint, ids: bigint[]) {
    return tx.employee.findMany({ where: { companyId, id: { in: ids } }, select, orderBy: { employeeNumber: "asc" } });
  }
}
