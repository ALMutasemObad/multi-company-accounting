import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { tableToCsv, tableToXlsx } from "../platform/tabular-file-exporter.js";
import type { PayrollCompanyPort, PayrollEmployeePort, PayrollOwnerPort } from "./payroll-reference-ports.js";
import { PayrollError, payrollSnapshotSchema } from "./payroll-service.js";
import type { PayrollVault } from "./payroll-vault.js";
import { buildWpsFile, nameScript, normalizeNationalId, sarieBankId, type WpsRecord } from "./payroll-wps-file.js";

// ADR-112: nationalId (national ID or iqama) is optional; only the WPS file needs it.
const detailsSchema = z.object({ iban: z.string(), beneficiaryName: z.string(), nationalId: z.string().optional() }).strict();
type BankDetails = z.infer<typeof detailsSchema>;
export type PayrollBankFileFormat = "csv" | "xlsx" | "wps";

/** ISO 13616: letters and digits only, a known length for Saudi Arabia, and the mod-97 check. */
export function normalizeIban(value: string) {
  const iban = value.replace(/[\s-]/gu, "").toUpperCase();
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/u.test(iban)) return null;
  if (iban.startsWith("SA") && !/^SA[0-9]{4}[A-Z0-9]{18}$/u.test(iban)) return null;
  const rearranged = `${iban.slice(4)}${iban.slice(0, 4)}`;
  let remainder = 0;
  for (const character of rearranged) {
    const digits = /[A-Z]/u.test(character) ? String(character.charCodeAt(0) - 55) : character;
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1 ? iban : null;
}

/** In Saudi IBANs the two characters after the check digits name the bank. */
export const ibanBankCode = (iban: string) => (iban.startsWith("SA") ? iban.slice(4, 6) : iban.slice(4, 8));

/**
 * ADR-111: the owner keeps each employee's salary IBAN and downloads, for a posted
 * run, the file a bank's bulk transfer service takes. Nothing here moves money.
 */
export class PayrollBankService {
  private readonly commands: IdempotentCommandExecutor;
  constructor(private readonly prisma: PrismaClient, private readonly company: PayrollCompanyPort,
    private readonly owners: PayrollOwnerPort, private readonly employees: PayrollEmployeePort,
    private readonly vault: PayrollVault) { this.commands = new IdempotentCommandExecutor(prisma); }

  listAccounts(context: ActorContext, search?: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.owner(tx, context);
      const employees = await this.employees.list(tx, context.companyId, search);
      const accounts = await tx.payrollBankAccount.findMany({
        where: { companyId: context.companyId, employeeId: { in: employees.map(({ id }) => id) } },
      });
      const byEmployee = new Map(accounts.map((account) => [account.employeeId.toString(), account]));
      return { data: employees.map((employee) => {
        const account = byEmployee.get(employee.id.toString());
        return {
          employeeId: employee.publicId,
          employeeNumber: employee.employeeNumber,
          nameAr: employee.nameAr,
          account: account ? {
            id: account.publicId,
            ibanLast4: account.ibanLast4,
            bankCode: account.bankCode,
            beneficiaryName: this.details(context.companyId, account).beneficiaryName,
            nationalIdSet: this.details(context.companyId, account).nationalId !== undefined,
            version: account.version,
            updatedAt: account.updatedAt.toISOString(),
          } : null,
        };
      }) };
    });
  }

  setAccount(context: ActorContext, employeePublicId: string, input: { iban: string; beneficiaryName?: string | null | undefined;
    nationalId?: string | null | undefined; expectedVersion?: number | undefined; idempotencyKey: string }) {
    return this.command(context, "SET_PAYROLL_BANK_ACCOUNT", input.idempotencyKey, { employeePublicId, ...input }, async (tx) => {
      await this.owner(tx, context);
      const iban = normalizeIban(input.iban);
      if (!iban) throw new PayrollError("INVALID_IBAN");
      const employee = await this.employees.find(tx, context.companyId, employeePublicId);
      if (!employee) throw new PayrollError("EMPLOYEE_NOT_FOUND");
      const beneficiaryName = input.beneficiaryName?.trim() || employee.nameAr;
      const existing = await tx.payrollBankAccount.findFirst({ where: { companyId: context.companyId, employeeId: employee.id } });
      if ((existing?.version ?? undefined) !== input.expectedVersion) throw new PayrollError("VERSION_CONFLICT");
      const publicId = existing?.publicId ?? randomUUID();
      // Omitted keeps the stored number, null removes it.
      let nationalId = existing && input.nationalId === undefined ? this.details(context.companyId, existing).nationalId : undefined;
      if (input.nationalId) {
        const normalized = normalizeNationalId(input.nationalId);
        if (!normalized) throw new PayrollError("INVALID_NATIONAL_ID");
        nationalId = normalized;
      }
      const sealed: BankDetails = nationalId ? { iban, beneficiaryName, nationalId } : { iban, beneficiaryName };
      const encryptedDetails = this.vault.seal({ companyId: context.companyId, kind: "BANK_ACCOUNT", publicId },
        sealed) as Prisma.InputJsonValue;
      const data = { encryptedDetails, ibanLast4: iban.slice(-4), bankCode: ibanBankCode(iban), updatedById: context.userId };
      let version = 0;
      if (existing) {
        const changed = await tx.payrollBankAccount.updateMany({
          where: { id: existing.id, companyId: context.companyId, version: existing.version },
          data: { ...data, version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new PayrollError("VERSION_CONFLICT");
        version = existing.version + 1;
      } else {
        await tx.payrollBankAccount.create({ data: { ...data, publicId, companyId: context.companyId, employeeId: employee.id } });
      }
      await this.audit(tx, context, "PAYROLL_BANK_ACCOUNT_SET", publicId, { version });
      return { id: publicId, employeeId: employee.publicId, ibanLast4: data.ibanLast4, bankCode: data.bankCode, beneficiaryName,
        nationalIdSet: nationalId !== undefined, version };
    });
  }

  removeAccount(context: ActorContext, employeePublicId: string, input: { expectedVersion: number; idempotencyKey: string }) {
    return this.command(context, "REMOVE_PAYROLL_BANK_ACCOUNT", input.idempotencyKey, { employeePublicId, ...input }, async (tx) => {
      await this.owner(tx, context);
      const employee = await this.employees.find(tx, context.companyId, employeePublicId);
      if (!employee) throw new PayrollError("EMPLOYEE_NOT_FOUND");
      const existing = await tx.payrollBankAccount.findFirst({ where: { companyId: context.companyId, employeeId: employee.id } });
      if (!existing) throw new PayrollError("BANK_ACCOUNT_NOT_FOUND");
      const removed = await tx.payrollBankAccount.deleteMany({ where: { id: existing.id, companyId: context.companyId, version: input.expectedVersion } });
      if (removed.count !== 1) throw new PayrollError("VERSION_CONFLICT");
      await this.audit(tx, context, "PAYROLL_BANK_ACCOUNT_REMOVED", existing.publicId, { version: existing.version });
      return { employeeId: employee.publicId, removed: true };
    });
  }

  /** Who the posted run pays, and which of them still have no bank account. */
  readiness(context: ActorContext, runPublicId: string) {
    return this.prisma.$transaction(async (tx) => {
      const prepared = await this.prepare(tx, context, runPublicId);
      return {
        runId: runPublicId,
        period: prepared.period,
        currencyCode: prepared.currencyCode,
        employeeCount: prepared.rows.length,
        total: prepared.total,
        ready: prepared.missing.length === 0 && prepared.rows.length > 0,
        missing: prepared.missing,
        wps: await this.wpsReadiness(tx, context.companyId, prepared),
      };
    });
  }

  exportFile(context: ActorContext, runPublicId: string, format: PayrollBankFileFormat, options: { valueDate?: string | undefined } = {}) {
    return this.prisma.$transaction(async (tx) => {
      const prepared = await this.prepare(tx, context, runPublicId);
      if (prepared.rows.length === 0) throw new PayrollError("NOTHING_TO_PAY");
      if (prepared.missing.length) throw new PayrollError("BANK_ACCOUNTS_MISSING");
      if (format === "wps") return this.exportWps(tx, context, runPublicId, prepared, options.valueDate);
      const reference = `PAYROLL-${prepared.period}`;
      const header = ["رقم الموظف", "اسم المستفيد", "رقم الحساب الدولي IBAN", "رمز البنك", "المبلغ", "العملة", "المرجع"];
      const table = [
        header.map((value) => ({ value, style: 2 })),
        ...prepared.rows.map((row) => [
          { value: row.employeeNumber }, { value: row.beneficiaryName }, { value: row.iban }, { value: row.bankCode },
          { value: row.amount, numeric: true }, { value: prepared.currencyCode }, { value: reference },
        ]),
      ];
      await this.audit(tx, context, "PAYROLL_BANK_FILE_EXPORTED", runPublicId, { format, rowCount: prepared.rows.length });
      const filename = `payroll-bank-transfer-${prepared.period}.${format}`;
      return { filename, content: format === "csv" ? tableToCsv(table) : tableToXlsx(table, "تحويل الرواتب") };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  /** Shared by readiness and every export format. */
  async prepare(tx: Prisma.TransactionClient, context: ActorContext, runPublicId: string) {
    const config = await this.owner(tx, context);
    const run = await tx.payrollRun.findFirst({ where: { publicId: runPublicId, companyId: context.companyId } });
    if (!run) throw new PayrollError("RUN_NOT_FOUND");
    if (run.status !== "POSTED" || !run.encryptedSnapshot) throw new PayrollError("INVALID_STATE");
    const snapshot = this.vault.open({ companyId: context.companyId, kind: "RUN", publicId: run.publicId }, run.encryptedSnapshot, payrollSnapshotSchema);
    const paid = snapshot.employees.filter((row) => /[1-9]/u.test(row.netPayable) && !row.netPayable.startsWith("-"));
    const employees = await Promise.all(paid.map((row) => this.employees.find(tx, context.companyId, row.employeeId)));
    const accounts = await tx.payrollBankAccount.findMany({
      where: { companyId: context.companyId, employeeId: { in: employees.flatMap((employee) => (employee ? [employee.id] : [])) } },
    });
    const byEmployee = new Map(accounts.map((account) => [account.employeeId.toString(), account]));
    const rows: Array<{ employeeId: string; employeeNumber: string; nameAr: string; beneficiaryName: string; iban: string; bankCode: string;
      amount: string; nationalId: string | undefined; earnings: { basic: Prisma.Decimal; other: Prisma.Decimal; deductions: Prisma.Decimal } }> = [];
    const missing: Array<{ employeeId: string; employeeNumber: string; nameAr: string }> = [];
    let total = new Prisma.Decimal(0);
    paid.forEach((row, index) => {
      const employee = employees[index];
      const account = employee ? byEmployee.get(employee.id.toString()) : undefined;
      total = total.add(row.netPayable);
      if (!account) {
        missing.push({ employeeId: row.employeeId, employeeNumber: row.employeeNumber, nameAr: row.nameAr });
        return;
      }
      const details = this.details(context.companyId, account);
      rows.push({ employeeId: row.employeeId, employeeNumber: row.employeeNumber, nameAr: row.nameAr, beneficiaryName: details.beneficiaryName,
        iban: details.iban, bankCode: account.bankCode, amount: new Prisma.Decimal(row.netPayable).toFixed(config.currencyDecimals),
        nationalId: details.nationalId, earnings: wpsEarnings(row) });
    });
    return {
      runPublicId: run.publicId,
      period: run.periodStart.toISOString().slice(0, 7),
      currencyCode: snapshot.currencyCode,
      total: total.toFixed(config.currencyDecimals),
      rows,
      missing,
    };
  }

  /** ADR-112: the establishment details the WPS file header needs, or null before the owner saves them. */
  getWpsSettings(context: ActorContext) {
    return this.prisma.$transaction(async (tx) => {
      await this.owner(tx, context);
      const settings = await tx.payrollWpsSetting.findUnique({ where: { companyId: context.companyId } });
      return { data: settings ? wpsSettingsJson(settings) : null };
    });
  }

  setWpsSettings(context: ActorContext, input: { debitIban: string; establishmentBankId: string; molEstablishmentId: string;
    expectedVersion?: number | undefined; idempotencyKey: string }) {
    return this.command(context, "SET_PAYROLL_WPS_SETTINGS", input.idempotencyKey, input, async (tx) => {
      await this.owner(tx, context);
      const debitIban = normalizeIban(input.debitIban);
      if (!debitIban || !debitIban.startsWith("SA")) throw new PayrollError("INVALID_IBAN");
      if (!sarieBankId(debitIban)) throw new PayrollError("WPS_BANK_UNKNOWN");
      const establishmentBankId = input.establishmentBankId.trim();
      const molEstablishmentId = input.molEstablishmentId.replace(/[\s-]/gu, "");
      if (!/^[0-9]{1,10}$/u.test(establishmentBankId) || !/^[0-9]{2,15}$/u.test(molEstablishmentId)) throw new PayrollError("INVALID_WPS_SETTINGS");
      const existing = await tx.payrollWpsSetting.findUnique({ where: { companyId: context.companyId } });
      if ((existing?.version ?? undefined) !== input.expectedVersion) throw new PayrollError("VERSION_CONFLICT");
      const data = { debitIban, establishmentBankId, molEstablishmentId, updatedById: context.userId };
      let saved;
      if (existing) {
        const changed = await tx.payrollWpsSetting.updateMany({
          where: { companyId: context.companyId, version: existing.version }, data: { ...data, version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new PayrollError("VERSION_CONFLICT");
        saved = await tx.payrollWpsSetting.findUniqueOrThrow({ where: { companyId: context.companyId } });
      } else {
        saved = await tx.payrollWpsSetting.create({ data: { ...data, companyId: context.companyId } });
      }
      await this.audit(tx, context, "PAYROLL_WPS_SETTINGS_SET", context.companyId.toString(), { version: saved.version });
      return { data: wpsSettingsJson(saved) };
    });
  }

  private async wpsReadiness(tx: Prisma.TransactionClient, companyId: bigint, prepared: Prepared) {
    const settings = await tx.payrollWpsSetting.findUnique({ where: { companyId } });
    const issues = wpsIssues(prepared);
    return { settingsReady: settings !== null, ready: settings !== null && prepared.missing.length === 0 && prepared.rows.length > 0
      && prepared.currencyCode === "SAR" && issues.length === 0, currencyIsSar: prepared.currencyCode === "SAR", issues };
  }

  private async exportWps(tx: Prisma.TransactionClient, context: ActorContext, runPublicId: string, prepared: Prepared, valueDate?: string) {
    const settings = await tx.payrollWpsSetting.findUnique({ where: { companyId: context.companyId } });
    if (!settings) throw new PayrollError("WPS_SETTINGS_MISSING");
    if (prepared.currencyCode !== "SAR") throw new PayrollError("WPS_CURRENCY_NOT_SAR");
    if (wpsIssues(prepared).length) throw new PayrollError("WPS_NOT_READY");
    const today = new Date().toISOString().slice(0, 10);
    const date = valueDate ?? today;
    if (date < today) throw new PayrollError("WPS_VALUE_DATE_PAST");
    const establishmentBank = sarieBankId(settings.debitIban);
    const arabic = prepared.rows.every((row) => nameScript(row.beneficiaryName) === "ARABIC");
    const records: WpsRecord[] = prepared.rows.map((row) => {
      const bank = sarieBankId(row.iban)!;
      return {
        netAmount: row.amount, iban: row.iban, beneficiaryName: row.beneficiaryName,
        beneficiaryBankId: bank === establishmentBank ? "" : bank, description: arabic ? "رواتب" : "Salary",
        basicSalary: row.earnings.basic.toFixed(2), housingAllowance: "0", otherEarnings: row.earnings.other.toFixed(2),
        deductions: row.earnings.deductions.toFixed(2), nationalId: row.nationalId!,
      };
    });
    // One reference per run: a second upload of the same run is refused by the bank as a duplicate file.
    const fileReference = `P${prepared.period.replace("-", "")}${prepared.runPublicId.replaceAll("-", "").slice(0, 9).toUpperCase()}`;
    const content = buildWpsFile({ debitIban: settings.debitIban, establishmentBankId: settings.establishmentBankId,
      molEstablishmentId: settings.molEstablishmentId, valueDate: date, fileReference }, records);
    await this.audit(tx, context, "PAYROLL_BANK_FILE_EXPORTED", runPublicId, { format: "wps", rowCount: records.length });
    return { filename: `wps-wages-${prepared.period}.txt`, content: Buffer.from(content, "utf8") };
  }

  private details(companyId: bigint, account: { publicId: string; encryptedDetails: Prisma.JsonValue }) {
    return this.vault.open({ companyId, kind: "BANK_ACCOUNT", publicId: account.publicId }, account.encryptedDetails, detailsSchema);
  }

  private async owner(tx: Prisma.TransactionClient, context: ActorContext) {
    const config = await this.company.get(tx, context.companyId);
    if (!config) throw new PayrollError("COMPANY_UNAVAILABLE");
    if (!(await this.owners.isOwner(tx, context, config.organizationId))) throw new PayrollError("OWNER_REQUIRED");
    return config;
  }

  private command<T>(context: ActorContext, operation: string, key: string, input: unknown, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.commands.execute({ context, operation, key, fingerprint: this.vault.fingerprint(JSON.stringify(input)),
      errors: { mismatch: () => new PayrollError("IDEMPOTENCY_MISMATCH"), inProgress: () => new PayrollError("IDEMPOTENCY_IN_PROGRESS") } }, work);
  }

  // Audit details never hold an IBAN, a name or an amount.
  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, id: string, details: Record<string, string | number>) {
    return appendAudit(tx, { data: { companyId: context.companyId, actorUserId: context.userId, action,
      entityType: "PAYROLL", entityId: id, details } });
  }
}

type Prepared = Awaited<ReturnType<PayrollBankService["prepare"]>>;
type SnapshotEmployee = z.infer<typeof payrollSnapshotSchema>["employees"][number];

/**
 * ADR-112: basic salary, housing (the system keeps none apart, so zero), other earnings and
 * deductions, chosen so that basic + housing + other - deductions equals the net paid.
 */
function wpsEarnings(row: SnapshotEmployee) {
  const net = new Prisma.Decimal(row.netPayable);
  const gross = "grossEarnings" in row ? new Prisma.Decimal(row.grossEarnings) : new Prisma.Decimal(row.basicSalary).add(row.fixedAllowance ?? 0);
  const top = Prisma.Decimal.max(gross, net);
  const basic = Prisma.Decimal.min(new Prisma.Decimal(row.basicSalary), top);
  return { basic, other: top.sub(basic), deductions: top.sub(net) };
}

type WpsIssue = { employeeId: string; employeeNumber: string; nameAr: string; reason: "NATIONAL_ID_MISSING" | "IBAN_NOT_SAUDI" | "BANK_UNKNOWN" | "NAME_LANGUAGE" };

/** Every paid employee needs an ID, a Saudi IBAN at a known bank, and a name in the file's one language. */
function wpsIssues(prepared: Prepared): WpsIssue[] {
  const issues: WpsIssue[] = [];
  const scripts = prepared.rows.map((row) => nameScript(row.beneficiaryName));
  const arabicCount = scripts.filter((script) => script === "ARABIC").length;
  const language = arabicCount >= scripts.length - arabicCount ? "ARABIC" : "LATIN";
  prepared.rows.forEach((row, index) => {
    const base = { employeeId: row.employeeId, employeeNumber: row.employeeNumber, nameAr: row.nameAr };
    if (!row.nationalId) issues.push({ ...base, reason: "NATIONAL_ID_MISSING" });
    if (!row.iban.startsWith("SA")) issues.push({ ...base, reason: "IBAN_NOT_SAUDI" });
    else if (!sarieBankId(row.iban)) issues.push({ ...base, reason: "BANK_UNKNOWN" });
    if (scripts[index] !== language) issues.push({ ...base, reason: "NAME_LANGUAGE" });
  });
  return issues;
}

function wpsSettingsJson(settings: { debitIban: string; establishmentBankId: string; molEstablishmentId: string; version: number; updatedAt: Date }) {
  return { debitIban: settings.debitIban, bankId: sarieBankId(settings.debitIban) ?? null, establishmentBankId: settings.establishmentBankId,
    molEstablishmentId: settings.molEstablishmentId, version: settings.version, updatedAt: settings.updatedAt.toISOString() };
}
