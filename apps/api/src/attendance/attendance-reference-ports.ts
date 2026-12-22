import type { Prisma } from "@prisma/client";

/** ADR-051: facts Attendance reads from Human Resources, which owns them. */
export type AttendanceEmployee = {
  id: bigint;
  publicId: string;
  userId: bigint | null;
  employeeNumber: string;
  nameAr: string;
  nameEn: string | null;
  hireDate: Date;
  terminationDate: Date | null;
};

export type AttendanceCalendar = { weekendDays: number[]; holidays: Map<string, string> };

export interface AttendanceWorkforcePort {
  /** The current date in the company's timezone. */
  today(tx: Prisma.TransactionClient, companyId: bigint): Promise<Date>;
  /** Weekend days and the public holidays between two dates, both included. */
  calendar(tx: Prisma.TransactionClient, companyId: bigint, from: Date, to: Date): Promise<AttendanceCalendar>;
  /** Employees whose service covers at least one day of the range. */
  employedBetween(tx: Prisma.TransactionClient, companyId: bigint, from: Date, to: Date, page: { skip: number; take: number; search?: string | undefined }): Promise<{ rows: AttendanceEmployee[]; total: number }>;
  /** Locks the employees in ascending id order, which also holds back leave approval for them. */
  lock(tx: Prisma.TransactionClient, companyId: bigint, publicIds: string[]): Promise<AttendanceEmployee[]>;
  /** Share of each day on approved leave, 0.5 or 1, keyed by employee id and then date. The leave type stays in HR. */
  approvedLeave(tx: Prisma.TransactionClient, companyId: bigint, employeeIds: bigint[], from: Date, to: Date): Promise<Map<bigint, Map<string, number>>>;
}
