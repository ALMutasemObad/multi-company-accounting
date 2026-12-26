import { randomBytes, randomUUID } from "node:crypto";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { PayrollCompanyAdapter } from "../src/companies/payroll-company-adapter.js";
import { createDatabase } from "../src/database.js";
import { parseOpenApiResponseBody } from "../src/generated/openapi-request-guards.js";
import { PayrollEmployeeAdapter } from "../src/hr/payroll-employee-adapter.js";
import { ibanBankCode, normalizeIban, PayrollBankService } from "../src/payroll/payroll-bank-service.js";
import { PayrollError } from "../src/payroll/payroll-service.js";
import { PayrollVault } from "../src/payroll/payroll-vault.js";
import { buildWpsFile, nameScript, normalizeNationalId, sarieBankId, wpsAmount } from "../src/payroll/payroll-wps-file.js";
import { PayrollOwnerAdapter } from "../src/users/payroll-owner-adapter.js";

/** Builds a valid IBAN by computing its two check digits (ISO 13616 mod 97). */
function iban(country: string, bban: string) {
  const numeric = `${bban}${country}00`.replace(/[A-Z]/gu, (letter) => String(letter.charCodeAt(0) - 55));
  let remainder = 0;
  for (const digit of numeric) remainder = (remainder * 10 + Number(digit)) % 97;
  return `${country}${String(98 - remainder).padStart(2, "0")}${bban}`;
}

describe("ADR-111 IBAN checks", () => {
  it("accepts valid IBANs in any spacing and refuses wrong check digits or Saudi lengths", () => {
    const valid = iban("SA", "80000000608010167519");
    expect(normalizeIban(valid.replace(/(.{4})/gu, "$1 ").toLowerCase())).toBe(valid);
    expect(ibanBankCode(valid)).toBe("80");
    const wrong = `${valid.slice(0, 2)}${valid[2] === "9" ? "0" : String(Number(valid[2]) + 1)}${valid.slice(3)}`;
    expect(normalizeIban(wrong)).toBeNull();
    expect(normalizeIban(iban("SA", "8000000060801016751"))).toBeNull();
    expect(normalizeIban(iban("AE", "0331234567890123456"))).toBe(iban("AE", "0331234567890123456"));
    expect(normalizeIban("not an iban")).toBeNull();
  });
});

describe("ADR-112 WPS wages file layout", () => {
  it("writes the header, one TAB-separated record per employee and the closing dash", () => {
    const debit = iban("SA", "05000000608010167519");
    expect(sarieBankId(debit)).toBe("INMA");
    expect(sarieBankId(iban("SA", "99000000608010167519"))).toBeUndefined();
    expect(normalizeNationalId("1 234567890")).toBe("1234567890");
    expect(normalizeNationalId("3234567890")).toBeNull();
    expect(nameScript("سارة")).toBe("ARABIC");
    expect(nameScript("Sara سارة")).toBe("MIXED");
    expect(wpsAmount("1234.5")).toBe("1234,50");
    const file = buildWpsFile({ debitIban: debit, establishmentBankId: "778899", molEstablishmentId: "1012345", valueDate: "2064-04-02", fileReference: "P206403ABC" }, [
      { netAmount: "6500.00", iban: iban("SA", "80000000608010167519"), beneficiaryName: "سارة\tالمالكي", beneficiaryBankId: "RJHI", description: "رواتب",
        basicSalary: "7000.00", housingAllowance: "0", otherEarnings: "0.00", deductions: "500.00", nationalId: "1234567890" },
    ]);
    const lines = file.split("\r\n");
    expect(lines[0]!.split("\t")).toEqual(["INMA", "778899", debit, "SAR", "20640402", "6500,00", "", "P206403ABC", "", "1012345"]);
    expect(lines[1]!.split("\t")).toEqual(["6500,00", iban("SA", "80000000608010167519"), "سارة المالكي", "RJHI", "رواتب", "",
      "7000,00", "0,00", "0,00", "500,00", "1234567890", "", "", ""]);
    expect(lines.slice(2)).toEqual(["-", ""]);
  });
});

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const db = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

describe.runIf(enabled)("ADR-111 payroll bank file on MariaDB", () => {
  const keyBytes = randomBytes(32).toString("base64");
  const vault = new PayrollVault("k1", { k1: keyBytes }, "k1");
  let companyId: bigint;
  let ownerId: bigint;
  let preparerId: bigint;
  let service: PayrollBankService;
  const employees: Array<{ id: bigint; publicId: string; number: string }> = [];
  let runId: string;
  let draftRunId: string;
  const ibans = [iban("SA", "80000000608010167519"), iban("SA", "10000000000000001234")];
  const owner = () => ({ companyId, userId: ownerId });
  const idem = () => randomUUID();

  beforeAll(async () => {
    const sar = await db!.currency.findUniqueOrThrow({ where: { scopeKey_code: { scopeKey: "GLOBAL", code: "SAR" } } });
    const organizationId = (await db!.organization.create({ data: { name: `IT-ADR111-${randomUUID()}` } })).id;
    ownerId = (await db!.user.create({ data: { emailNormalized: `adr111-owner-${randomUUID()}@example.test`, displayName: "ADR-111 owner" } })).id;
    preparerId = (await db!.user.create({ data: { emailNormalized: `adr111-prep-${randomUUID()}@example.test`, displayName: "ADR-111 preparer" } })).id;
    await db!.organizationMembership.createMany({ data: [
      { organizationId, userId: ownerId, role: "OWNER" }, { organizationId, userId: preparerId, role: "VIEWER" },
    ] });
    companyId = (await db!.company.create({ data: { organizationId, baseCurrencyId: sar.id, name: `IT-ADR111-${randomUUID()}`, timezone: "Asia/Riyadh" } })).id;
    await db!.companyCurrency.create({ data: { companyId, currencyId: sar.id, isActive: true } });
    await db!.userCompany.createMany({ data: [ownerId, preparerId].map((userId) => ({ companyId, userId })) });
    for (const [index, nameAr] of ["سارة المالكي", "خالد العتيبي", "منى بلا راتب"].entries()) {
      const employee = await db!.employee.create({ data: { companyId, employeeNumber: `ADR111-${index + 1}`, nameAr, employmentType: "FULL_TIME",
        hireDate: new Date("2064-01-01"), createdById: ownerId, updatedById: ownerId } });
      employees.push({ id: employee.id, publicId: employee.publicId, number: employee.employeeNumber });
    }
    const snapshot = { schemaVersion: 1, currencyCode: "SAR", grossEarnings: "12500.00", netPayable: "12500.00",
      employees: employees.map((employee, index) => ({ employeeId: employee.publicId, employeeNumber: employee.number, nameAr: `موظف ${index + 1}`,
        agreementId: randomUUID(), agreementVersion: 0, basicSalary: ["7000.00", "5500.00", "0.00"][index]!, fixedAllowance: null,
        netPayable: ["7000.00", "5500.00", "0.00"][index]! })) };
    runId = randomUUID();
    draftRunId = randomUUID();
    // The run is POSTED, which the schema ties to an accrual document.
    const year = await db!.fiscalYear.create({ data: { companyId, name: "2064", startDate: new Date("2064-01-01"), endDate: new Date("2064-12-31"),
      periods: { create: { periodNumber: 3, name: "مارس", startDate: new Date("2064-03-01"), endDate: new Date("2064-03-31") } } }, include: { periods: true } });
    const accrual = await db!.accountingDocument.create({ data: { branchId: await ensureHeadOfficeBranch(db!, companyId), companyId, fiscalPeriodId: year.periods[0]!.id,
      documentType: "PAYROLL_ACCRUAL", documentNumber: `PR-${randomUUID().slice(0, 8)}`, documentDate: new Date("2064-03-31"), description: "استحقاق الرواتب",
      status: "POSTED", createdBy: ownerId, postedBy: ownerId, postedAt: new Date() } });
    await db!.payrollRun.create({ data: { publicId: runId, companyId, currencyId: sar.id, periodStart: new Date("2064-03-01"), periodEndExclusive: new Date("2064-04-01"),
      accrualDocumentId: accrual.id, status: "POSTED", makerUserId: preparerId, employeeCount: 3, encryptedSnapshot: vault.seal({ companyId, kind: "RUN", publicId: runId }, snapshot) } });
    await db!.payrollRun.create({ data: { publicId: draftRunId, companyId, currencyId: sar.id, periodStart: new Date("2064-04-01"), periodEndExclusive: new Date("2064-05-01"),
      status: "DRAFT", makerUserId: preparerId } });
    service = new PayrollBankService(db!, new PayrollCompanyAdapter(), new PayrollOwnerAdapter(), new PayrollEmployeeAdapter(), vault);
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  it("keeps the IBAN sealed, shows only its last digits and refuses a bad one", async () => {
    await expect(service.setAccount(owner(), employees[0]!.publicId, { iban: "SA0000000000000000000000", idempotencyKey: idem() }))
      .rejects.toEqual(new PayrollError("INVALID_IBAN"));
    const saved = await service.setAccount(owner(), employees[0]!.publicId, { iban: ibans[0]!, beneficiaryName: "Sara Almalki", idempotencyKey: idem() });
    expect(saved).toMatchObject({ ibanLast4: ibans[0]!.slice(-4), bankCode: "80", beneficiaryName: "Sara Almalki", version: 0 });
    const stored = await db!.payrollBankAccount.findFirstOrThrow({ where: { companyId, employeeId: employees[0]!.id } });
    expect(JSON.stringify(stored.encryptedDetails)).not.toContain(ibans[0]!);
    const list = await service.listAccounts(owner());
    expect(() => parseOpenApiResponseBody("listPayrollBankAccounts", 200, list)).not.toThrow();
    expect(JSON.stringify(list)).not.toContain(ibans[0]!);
    expect(list.data.find((row) => row.employeeId === employees[0]!.publicId)?.account?.ibanLast4).toBe(ibans[0]!.slice(-4));
    await expect(service.setAccount(owner(), employees[0]!.publicId, { iban: ibans[0]!, idempotencyKey: idem() }))
      .rejects.toEqual(new PayrollError("VERSION_CONFLICT"));
    const audit = await db!.auditLog.findMany({ where: { companyId, action: "PAYROLL_BANK_ACCOUNT_SET" } });
    expect(JSON.stringify(audit.map(({ details }) => details))).not.toContain(ibans[0]!.slice(4));
  });

  it("lists who is missing, then builds the file for employees with pay", async () => {
    const before = await service.readiness(owner(), runId);
    expect(() => parseOpenApiResponseBody("getPayrollBankFileReadiness", 200, before)).not.toThrow();
    expect(before).toMatchObject({ period: "2064-03", total: "12500.00", ready: false, employeeCount: 1 });
    expect(before.missing.map(({ employeeId }) => employeeId)).toEqual([employees[1]!.publicId]);
    await expect(service.exportFile(owner(), runId, "csv")).rejects.toEqual(new PayrollError("BANK_ACCOUNTS_MISSING"));

    await service.setAccount(owner(), employees[1]!.publicId, { iban: ibans[1]!, idempotencyKey: idem() });
    expect(await service.readiness(owner(), runId)).toMatchObject({ ready: true, employeeCount: 2, missing: [] });
    const csv = await service.exportFile(owner(), runId, "csv");
    const lines = csv.content.toString("utf8").replace(/^\uFEFF/u, "").split("\r\n");
    expect(csv.filename).toBe("payroll-bank-transfer-2064-03.csv");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe(["ADR111-1", "Sara Almalki", ibans[0], "80", "7000.00", "SAR", "PAYROLL-2064-03"].map((cell) => `"${cell}"`).join(","));
    expect(lines[2]).toBe(["ADR111-2", "خالد العتيبي", ibans[1], "10", "5500.00", "SAR", "PAYROLL-2064-03"].map((cell) => `"${cell}"`).join(","));
    const xlsx = await service.exportFile(owner(), runId, "xlsx");
    expect(xlsx.content.subarray(0, 2).toString()).toBe("PK");
    expect(await db!.auditLog.count({ where: { companyId, action: "PAYROLL_BANK_FILE_EXPORTED" } })).toBe(2);
  });

  it("builds the WPS file once the establishment, IDs and name language are ready (ADR-112)", async () => {
    await expect(service.exportFile(owner(), runId, "wps")).rejects.toEqual(new PayrollError("WPS_SETTINGS_MISSING"));
    await expect(service.setWpsSettings(owner(), { debitIban: iban("SA", "99000000608010167519"), establishmentBankId: "778899",
      molEstablishmentId: "10-12345", idempotencyKey: idem() })).rejects.toEqual(new PayrollError("WPS_BANK_UNKNOWN"));
    const debit = iban("SA", "80000000608010167599");
    const settings = await service.setWpsSettings(owner(), { debitIban: debit, establishmentBankId: "778899", molEstablishmentId: "10-12345", idempotencyKey: idem() });
    expect(() => parseOpenApiResponseBody("setPayrollWpsSettings", 200, settings)).not.toThrow();
    expect(settings.data).toMatchObject({ bankId: "RJHI", molEstablishmentId: "1012345", version: 0 });
    let readiness = await service.readiness(owner(), runId);
    expect(() => parseOpenApiResponseBody("getPayrollBankFileReadiness", 200, readiness)).not.toThrow();
    expect(readiness.wps).toMatchObject({ settingsReady: true, currencyIsSar: true, ready: false });
    expect(readiness.wps.issues.map(({ reason }) => reason).sort()).toEqual(["NAME_LANGUAGE", "NATIONAL_ID_MISSING", "NATIONAL_ID_MISSING"]);
    await expect(service.exportFile(owner(), runId, "wps")).rejects.toEqual(new PayrollError("WPS_NOT_READY"));
    await expect(service.setAccount(owner(), employees[1]!.publicId, { iban: ibans[1]!, nationalId: "3234567890", expectedVersion: 0, idempotencyKey: idem() }))
      .rejects.toEqual(new PayrollError("INVALID_NATIONAL_ID"));
    await service.setAccount(owner(), employees[0]!.publicId, { iban: ibans[0]!, beneficiaryName: "سارة المالكي", nationalId: "1234567890", expectedVersion: 0, idempotencyKey: idem() });
    const kept = await service.setAccount(owner(), employees[1]!.publicId, { iban: ibans[1]!, nationalId: "2234567890", expectedVersion: 0, idempotencyKey: idem() });
    expect(kept.nationalIdSet).toBe(true);
    // Saving again without the number keeps it.
    expect((await service.setAccount(owner(), employees[1]!.publicId, { iban: ibans[1]!, expectedVersion: 1, idempotencyKey: idem() })).nationalIdSet).toBe(true);
    readiness = await service.readiness(owner(), runId);
    expect(readiness.wps).toMatchObject({ ready: true, issues: [] });
    await expect(service.exportFile(owner(), runId, "wps", { valueDate: "2000-01-01" })).rejects.toEqual(new PayrollError("WPS_VALUE_DATE_PAST"));
    const wps = await service.exportFile(owner(), runId, "wps", { valueDate: "2999-01-31" });
    expect(wps.filename).toBe("wps-wages-2064-03.txt");
    const lines = String(wps.content).split("\r\n");
    expect(lines).toHaveLength(5);
    const header = lines[0]!.split("\t");
    expect(header.slice(0, 6)).toEqual(["RJHI", "778899", debit, "SAR", "29990131", "12500,00"]);
    expect(header[7]).toMatch(/^P206403[0-9A-F]{9}$/u);
    expect(header[9]).toBe("1012345");
    const sara = lines[1]!.split("\t");
    expect(sara.slice(0, 5)).toEqual(["7000,00", ibans[0], "سارة المالكي", "", "رواتب"]);
    expect(sara.slice(6, 11)).toEqual(["7000,00", "0,00", "0,00", "0,00", "1234567890"]);
    expect(lines[2]!.split("\t")[3]).toBe("NCBK");
    expect(lines[3]).toBe("-");
    const stored = await db!.payrollBankAccount.findFirstOrThrow({ where: { companyId, employeeId: employees[1]!.id } });
    expect(JSON.stringify(stored.encryptedDetails)).not.toContain("2234567890");
    const audit = await db!.auditLog.findMany({ where: { companyId, action: { in: ["PAYROLL_BANK_ACCOUNT_SET", "PAYROLL_WPS_SETTINGS_SET", "PAYROLL_BANK_FILE_EXPORTED"] } } });
    expect(JSON.stringify(audit.map(({ details }) => details))).not.toMatch(/1234567890|2234567890/u);
  });

  it("refuses non-owners, unposted runs and stale removals", async () => {
    await expect(service.listAccounts({ companyId, userId: preparerId })).rejects.toEqual(new PayrollError("OWNER_REQUIRED"));
    await expect(service.exportFile({ companyId, userId: preparerId }, runId, "csv")).rejects.toEqual(new PayrollError("OWNER_REQUIRED"));
    await expect(service.readiness(owner(), draftRunId)).rejects.toEqual(new PayrollError("INVALID_STATE"));
    await expect(service.readiness(owner(), randomUUID())).rejects.toEqual(new PayrollError("RUN_NOT_FOUND"));
    await expect(service.removeAccount(owner(), employees[1]!.publicId, { expectedVersion: 5, idempotencyKey: idem() }))
      .rejects.toEqual(new PayrollError("VERSION_CONFLICT"));
    await expect(service.removeAccount(owner(), employees[1]!.publicId, { expectedVersion: 2, idempotencyKey: idem() }))
      .resolves.toEqual({ employeeId: employees[1]!.publicId, removed: true });
    expect(await service.readiness(owner(), runId)).toMatchObject({ ready: false });
  });
});
