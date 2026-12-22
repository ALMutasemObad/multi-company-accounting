import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { hash, verify } from 'argon2';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { PrismaAccountReferenceLockAdapter } from '../src/accounts/prisma-account-reference-lock-adapter.js';
import { AuthService } from '../src/auth/auth-service.js';
import { PrismaAuthStore } from '../src/auth/prisma-auth-store.js';
import { createDatabase } from '../src/database.js';
import { FiscalError, FiscalService } from '../src/fiscal/fiscal-service.js';
import { ManualJournalService, type JournalCreateInput } from '../src/journals/manual-journal-service.js';
import { ReportService } from '../src/reports/report-service.js';
import { BranchAccessService } from '../src/branches/branch-access-service.js';
import { BranchService } from '../src/branches/branch-service.js';
import { resolveDocumentBranch } from '../src/branches/branch-reference.js';
import { testAuthOptions } from './helpers/test-auth-options.js';

const enabled = process.env.RUN_DB_TESTS === 'true';
const databaseUrl = process.env.DATABASE_URL ?? '';
const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? '';
const prisma = enabled ? createDatabase(databaseUrl) : null;
const makerEmail = 'journal.maker@mcap.local';
const makerPassword = 'Journal-Maker-2026!';

describe.runIf(enabled)('manual journal lifecycle with MariaDB', () => {
  let app: ReturnType<typeof createApp>;
  let service: ManualJournalService;
  let companyId: bigint;
  let adminUserId: bigint;
  let makerId: bigint;
  let yearId: bigint;
  let periodId: bigint;
  let debitId: bigint;
  let creditId: bigint;
  let currencyId: bigint;
  let costCenterId: bigint;
  let admin: ReturnType<typeof request.agent>;
  let maker: ReturnType<typeof request.agent>;
  let adminCsrf = '';
  let makerCsrf = '';
  const branchIds: bigint[] = [];

  function apiPayload(description = 'IT-JRN قيد متوازن') {
    return {
      fiscalPeriodId: periodId.toString(), documentDate: '2042-03-15', description,
      entries: [{ entryNumber: 1, entryDate: '2042-03-15', description, lines: [
        { lineNumber: 1, accountId: debitId.toString(), costCenterId: costCenterId.toString(), currencyId: currencyId.toString(), exchangeRate: '1.00000000', debitAmount: '125.0000', creditAmount: '0.0000' },
        { lineNumber: 2, accountId: creditId.toString(), currencyId: currencyId.toString(), exchangeRate: '1.00000000', debitAmount: '0.0000', creditAmount: '125.0000' },
      ] }],
    };
  }
  function servicePayload(description: string): JournalCreateInput {
    const value = apiPayload(description);
    return { ...value, fiscalPeriodId: periodId, entries: value.entries.map((entry) => ({ ...entry, lines: entry.lines.map((line) => ({ ...line, accountId: BigInt(line.accountId), costCenterId: 'costCenterId' in line ? BigInt(line.costCenterId) : null, currencyId: BigInt(line.currencyId) })) })) };
  }
  async function login(email: string, password: string) {
    const agent = request.agent(app);
    let csrf = (await agent.get('/api/v1/auth/csrf')).body.csrfToken as string;
    csrf = (await agent.post('/api/v1/auth/login').set('X-CSRF-Token', csrf).send({ email, password }).expect(200)).body.csrfToken;
    const companies = await agent.get('/api/v1/auth/companies').expect(200);
    await agent.put('/api/v1/auth/context').set('X-CSRF-Token', csrf).send({ companyId: companies.body.data[0].id }).expect(204);
    return { agent, csrf };
  }
  async function removeYear(id: bigint) {
    await prisma!.journalLine.deleteMany({ where: { companyId, journalEntry: { accountingDocument: { fiscalPeriod: { fiscalYearId: id } } } } });
    await prisma!.journalEntry.updateMany({ where: { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } }, data: { reversalOfJournalEntryId: null } });
    await prisma!.journalEntry.deleteMany({ where: { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } } });
    await prisma!.accountingDocument.updateMany({ where: { companyId, fiscalPeriod: { fiscalYearId: id }, status: 'REVERSED' }, data: { status: 'CANCELLED', postedBy: null, postedAt: null, reversedByDocumentId: null } });
    await prisma!.documentPrintArchive.deleteMany({ where: { companyId, accountingDocument: { fiscalPeriod: { fiscalYearId: id } } } });
    await prisma!.accountingDocument.deleteMany({ where: { companyId, fiscalPeriod: { fiscalYearId: id } } });
    await prisma!.documentSequence.deleteMany({ where: { fiscalYearId: id } });
    await prisma!.fiscalPeriod.deleteMany({ where: { fiscalYearId: id } });
    await prisma!.fiscalYear.delete({ where: { id } });
  }

  beforeAll(async () => {
    const adminUser = await prisma!.user.findUniqueOrThrow({ where: { emailNormalized: 'admin@mcap.local' } });
    adminUserId = adminUser.id;
    companyId = (await prisma!.userCompany.findFirstOrThrow({ where: { userId: adminUserId, isActive: true } })).companyId;
    currencyId = (await prisma!.company.findUniqueOrThrow({ where: { id: companyId } })).baseCurrencyId;
    const abandonedYear = await prisma!.fiscalYear.findFirst({ where: { companyId, name: 'IT-JRN-2042' } });
    if (abandonedYear) await removeYear(abandonedYear.id);
    const oldMaker = await prisma!.user.findUnique({ where: { emailNormalized: makerEmail } });
    if (oldMaker) {
      await prisma!.idempotencyRecord.deleteMany({ where: { userId: oldMaker.id } });
      await prisma!.auditLog.deleteMany({ where: { actorUserId: oldMaker.id } });
      await prisma!.session.deleteMany({ where: { userId: oldMaker.id } });
      await prisma!.userCompanyRole.deleteMany({ where: { userId: oldMaker.id } });
      await prisma!.userCompany.deleteMany({ where: { userId: oldMaker.id } });
      await prisma!.user.delete({ where: { id: oldMaker.id } });
    }
    const makerUser = await prisma!.user.create({ data: { emailNormalized: makerEmail, displayName: 'منشئ القيود', passwordHash: await hash(makerPassword) } });
    makerId = makerUser.id;
    await prisma!.userCompany.create({ data: { userId: makerId, companyId } });
    const role = await prisma!.role.upsert({ where: { companyId_code: { companyId, code: 'JOURNAL_MAKER_TEST' } }, update: { isActive: true }, create: { companyId, code: 'JOURNAL_MAKER_TEST', nameAr: 'منشئ قيود اختباري' } });
    for (const code of ['manual_journals.view', 'manual_journals.create', 'manual_journals.update', 'manual_journals.cancel', 'manual_journals.post']) {
      const permission = await prisma!.permission.findUniqueOrThrow({ where: { code } });
      await prisma!.rolePermission.upsert({ where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } }, update: {}, create: { roleId: role.id, permissionId: permission.id } });
    }
    await prisma!.userCompanyRole.create({ data: { userId: makerId, companyId, roleId: role.id } });
    const type = await prisma!.accountType.findFirstOrThrow();
    debitId = (await prisma!.account.upsert({ where: { companyId_code: { companyId, code: 'IT-JRN-D' } }, update: { isActive: true, allowsPosting: true, version: { increment: 1 } }, create: { companyId, accountTypeId: type.id, code: 'IT-JRN-D', nameAr: 'مدين اختباري', level: 1, allowsPosting: true } })).id;
    creditId = (await prisma!.account.upsert({ where: { companyId_code: { companyId, code: 'IT-JRN-C' } }, update: { isActive: true, allowsPosting: true, version: { increment: 1 } }, create: { companyId, accountTypeId: type.id, code: 'IT-JRN-C', nameAr: 'دائن اختباري', level: 1, allowsPosting: true } })).id;
    costCenterId = (await prisma!.costCenter.upsert({ where: { companyId_code: { companyId, code: 'IT-JRN-CC' } }, update: { isActive: true }, create: { companyId, code: 'IT-JRN-CC', nameAr: 'مركز قيد اختباري' } })).id;
    const oldYear = await prisma!.fiscalYear.findFirst({ where: { companyId, name: 'IT-JRN-2042' } });
    if (oldYear) await removeYear(oldYear.id);
    const year = await prisma!.fiscalYear.create({ data: { companyId, name: 'IT-JRN-2042', startDate: new Date('2042-01-01'), endDate: new Date('2042-12-31'), periods: { create: [{ periodNumber: 1, name: '2042', startDate: new Date('2042-01-01'), endDate: new Date('2042-12-31') }] } }, include: { periods: true } });
    yearId = year.id; periodId = year.periods[0]!.id;
    service = new ManualJournalService(prisma!, new PrismaAccountReferenceLockAdapter());
    const auth = new AuthService(new PrismaAuthStore(prisma!), { verify }, testAuthOptions(prisma!));
    app = createApp({ NODE_ENV: 'test', PORT: 3000, WEB_ORIGIN: 'http://localhost:5173', SESSION_COOKIE_SECURE: false, PRE_AUTH_TTL_MINUTES: 10, SESSION_TTL_HOURS: 12, DATABASE_URL: databaseUrl }, { auth, journals: service, reports: new ReportService(prisma!), branches: new BranchService(prisma!), branchAccess: new BranchAccessService(prisma!) });
    ({ agent: admin, csrf: adminCsrf } = await login('admin@mcap.local', adminPassword));
    ({ agent: maker, csrf: makerCsrf } = await login(makerEmail, makerPassword));
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.idempotencyRecord.deleteMany({ where: { companyId, operation: { in: ['POST_MANUAL_JOURNAL', 'REVERSE_MANUAL_JOURNAL'] } } });
    await prisma.auditLog.deleteMany({ where: { companyId, entityType: 'MANUAL_JOURNAL' } });
    if (yearId) await removeYear(yearId);
    if (branchIds.length) await prisma.branch.deleteMany({ where: { id: { in: branchIds }, companyId } });
    if (debitId && creditId) await prisma.account.deleteMany({ where: { id: { in: [debitId, creditId] } } });
    if (costCenterId) await prisma.costCenter.delete({ where: { id: costCenterId } });
    if (makerId) {
      await prisma.session.deleteMany({ where: { userId: makerId } });
      await prisma.userCompanyRole.deleteMany({ where: { userId: makerId } });
      await prisma.userCompany.deleteMany({ where: { userId: makerId } });
      await prisma.user.delete({ where: { id: makerId } });
    }
    await prisma.$disconnect();
  });

  it('creates, validates, updates and cancels a draft', async () => {
    const invalid = apiPayload('IT-JRN سعر صرف غير صالح'); invalid.entries[0]!.lines[0]!.exchangeRate = '2.00000000';
    await maker.post('/api/v1/manual-journals').set('X-CSRF-Token', makerCsrf).send(invalid).expect(422);
    const created = await maker.post('/api/v1/manual-journals').set('X-CSRF-Token', makerCsrf).send(apiPayload()).expect(201);
    expect(created.body.entries[0].lines[0].baseDebitAmount).toBe('125.0000');
    const replacement = apiPayload('IT-JRN وصف محدث');
    replacement.entries[0]!.lines[0]!.debitAmount = '130.0000';
    replacement.entries[0]!.lines[1]!.creditAmount = '130.0000';
    const updated = await maker.patch(`/api/v1/manual-journals/${created.body.document.id}`).set('X-CSRF-Token', makerCsrf).send({ version: 0, description: replacement.description, entries: replacement.entries }).expect(200);
    expect(updated.body.document.version).toBe(1);
    expect(updated.body.entries[0].lines[0].debitAmount).toBe('130.0000');
    await maker.patch(`/api/v1/manual-journals/${created.body.document.id}`).set('X-CSRF-Token', makerCsrf).send({ version: 0, description: 'قديم' }).expect(409);
    await maker.post(`/api/v1/manual-journals/${created.body.document.id}/cancel`).set('X-CSRF-Token', makerCsrf).send({ version: 1, reason: 'إلغاء مسودة الاختبار' }).expect(200);
  });

  it('enforces maker-checker, balance, idempotent posting and reversal', async () => {
    const unbalanced = apiPayload('IT-JRN غير متوازن'); unbalanced.entries[0]!.lines[1]!.creditAmount = '120.0000';
    const bad = await maker.post('/api/v1/manual-journals').set('X-CSRF-Token', makerCsrf).send(unbalanced).expect(201);
    await admin.post(`/api/v1/manual-journals/${bad.body.document.id}/post`).set('X-CSRF-Token', adminCsrf).set('Idempotency-Key', 'post-unbalanced-journal').send({ version: 0 }).expect(422);
    const created = await maker.post('/api/v1/manual-journals').set('X-CSRF-Token', makerCsrf).send(apiPayload('IT-JRN للترحيل')).expect(201);
    await maker.post(`/api/v1/manual-journals/${created.body.document.id}/post`).set('X-CSRF-Token', makerCsrf).set('Idempotency-Key', 'maker-cannot-post').send({ version: 0 }).expect(422);
    const postUrl = `/api/v1/manual-journals/${created.body.document.id}/post`;
    const [posted, replay] = await Promise.all([
      admin.post(postUrl).set('X-CSRF-Token', adminCsrf).set('Idempotency-Key', 'post-balanced-journal').send({ version: 0 }).expect(200),
      admin.post(postUrl).set('X-CSRF-Token', adminCsrf).set('Idempotency-Key', 'post-balanced-journal').send({ version: 0 }).expect(200),
    ]);
    expect(replay.body).toEqual(posted.body);
    const reversed = await admin.post(`/api/v1/manual-journals/${created.body.document.id}/reverse`).set('X-CSRF-Token', adminCsrf).set('Idempotency-Key', 'reverse-balanced-journal').send({ version: 1, reversalDate: '2042-04-01', reason: 'عكس قيد الاختبار' }).expect(200);
    expect(reversed.body.document.status).toBe('REVERSED');
    const reversal = await prisma!.accountingDocument.findUniqueOrThrow({ where: { id: BigInt(reversed.body.document.reversedByDocumentId) }, include: { journalEntries: { include: { lines: true } } } });
    expect(reversal.journalEntries[0]!.lines[0]!.creditAmount.toFixed(4)).toBe('125.0000');
  });

  it('stamps the document branch on posted lines and keeps it on reversal (ADR-035)', async () => {
    const headOffice = await prisma!.branch.findFirstOrThrow({ where: { companyId, isHeadOffice: true } });
    const defaulted = await maker.post('/api/v1/manual-journals').set('X-CSRF-Token', makerCsrf).send(apiPayload('IT-JRN فرع افتراضي')).expect(201);
    await admin.post(`/api/v1/manual-journals/${defaulted.body.document.id}/post`).set('X-CSRF-Token', adminCsrf).set('Idempotency-Key', 'post-branch-default').send({ version: 0 }).expect(200);
    const defaultedDocument = await prisma!.accountingDocument.findUniqueOrThrow({ where: { id: BigInt(defaulted.body.document.id) }, include: { journalEntries: { include: { lines: true } } } });
    expect(defaultedDocument.branchId).toBe(headOffice.id);
    expect(defaultedDocument.journalEntries.flatMap((entry) => entry.lines).map((line) => line.branchId)).toEqual([headOffice.id, headOffice.id]);

    const branch = await prisma!.branch.create({ data: { companyId, code: `BR-7${String(Date.now()).slice(-8)}`, nameAr: 'فرع قيود اختباري' } });
    branchIds.push(branch.id);
    const placed = await maker.post('/api/v1/manual-journals').set('X-CSRF-Token', makerCsrf).send(apiPayload('IT-JRN فرع محدد')).expect(201);
    await prisma!.accountingDocument.update({ where: { id: BigInt(placed.body.document.id) }, data: { branchId: branch.id } });
    await admin.post(`/api/v1/manual-journals/${placed.body.document.id}/post`).set('X-CSRF-Token', adminCsrf).set('Idempotency-Key', 'post-branch-placed').send({ version: 0 }).expect(200);
    const reversed = await admin.post(`/api/v1/manual-journals/${placed.body.document.id}/reverse`).set('X-CSRF-Token', adminCsrf).set('Idempotency-Key', 'reverse-branch-placed').send({ version: 1, reversalDate: '2042-04-02', reason: 'عكس قيد الفرع' }).expect(200);
    const reversal = await prisma!.accountingDocument.findUniqueOrThrow({ where: { id: BigInt(reversed.body.document.reversedByDocumentId) }, include: { journalEntries: { include: { lines: true } } } });
    expect(reversal.branchId).toBe(branch.id);
    expect(new Set(reversal.journalEntries.flatMap((entry) => entry.lines).map((line) => line.branchId))).toEqual(new Set([branch.id]));

    // Branch-filtered reports see only that branch's lines: posted + reversed nets to zero.
    const range = 'dateFrom=2042-01-01&dateTo=2042-12-31';
    const branchTrial = await admin.get(`/api/v1/reports/trial-balance?${range}&branchId=${branch.id}`).expect(200);
    const branchDebit = branchTrial.body.data.find((row: { accountId: string }) => row.accountId === debitId.toString());
    expect(branchDebit).toMatchObject({ debit: '125.0000', credit: '125.0000', balance: '0.0000' });
    const headTrial = await admin.get(`/api/v1/reports/trial-balance?${range}&branchId=${headOffice.id}`).expect(200);
    expect(headTrial.body.data.find((row: { accountId: string }) => row.accountId === debitId.toString()).balance).toBe('125.0000');
    const branchLedger = await admin.get(`/api/v1/reports/ledger?${range}&accountId=${debitId}&branchId=${branch.id}`).expect(200);
    expect(branchLedger.body.meta.total).toBe(2);
    await admin.get(`/api/v1/reports/income-statement?${range}&branchId=${branch.id}`).expect(200);
    await admin.get(`/api/v1/reports/trial-balance?${range}&branchId=999999999`).expect(404);

    // A user limited to the head office cannot read another branch or the company balance sheet.
    await prisma!.userBranchAccess.create({ data: { companyId, userId: adminUserId, branchId: headOffice.id } });
    try {
      await admin.get(`/api/v1/reports/trial-balance?${range}&branchId=${branch.id}`).expect(403);
      await admin.get('/api/v1/reports/financial-position?asOf=2042-12-31').expect(403);
      const scoped = await admin.get(`/api/v1/reports/ledger?${range}&accountId=${debitId}`).expect(200);
      expect(scoped.body.data.every((row: { documentId: string }) => row.documentId !== placed.body.document.id)).toBe(true);
    } finally {
      await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId: adminUserId } });
    }

    await prisma!.branch.update({ where: { id: branch.id }, data: { isActive: false } });
    const blocked = await maker.post('/api/v1/manual-journals').set('X-CSRF-Token', makerCsrf).send(apiPayload('IT-JRN فرع معطل')).expect(201);
    await prisma!.accountingDocument.update({ where: { id: BigInt(blocked.body.document.id) }, data: { branchId: branch.id } });
    const refused = await admin.post(`/api/v1/manual-journals/${blocked.body.document.id}/post`).set('X-CSRF-Token', adminCsrf).set('Idempotency-Key', 'post-branch-inactive').send({ version: 0 }).expect(422);
    expect(refused.body.reason).toBe('INVALID_BRANCH');
  });

  it('files new documents under the session branch or the branch of their warehouses and cash accounts (ADR-035 3a)', async () => {
    const stamp = Date.now();
    const headOffice = await prisma!.branch.findFirstOrThrow({ where: { companyId, isHeadOffice: true } });
    const chosen = await prisma!.branch.create({ data: { companyId, code: `BR-8${String(stamp).slice(-8)}`, nameAr: 'فرع مختار' } });
    const other = await prisma!.branch.create({ data: { companyId, code: `BR-9${String(stamp).slice(-8)}`, nameAr: 'فرع آخر' } });
    branchIds.push(chosen.id, other.id);

    await maker.post('/api/v1/branch-context').set('X-CSRF-Token', makerCsrf).send({ branchId: chosen.id.toString() }).expect(200);
    try {
      const created = await maker.post('/api/v1/manual-journals').set('X-CSRF-Token', makerCsrf).send(apiPayload('IT-JRN فرع الجلسة')).expect(201);
      expect((await prisma!.accountingDocument.findFirstOrThrow({ where: { id: BigInt(created.body.document.id), companyId } })).branchId).toBe(chosen.id);
      // Each branch numbers in its own sequence, prefixed by its token (ADR-035 3b-2).
      expect(created.body.document.documentNumber).toMatch(new RegExp(`^BR${BigInt(chosen.code.slice(3))}-`));
    } finally {
      await prisma!.sessionBranchSelection.deleteMany({ where: { companyId, session: { userId: makerId } } });
    }
    const unselected = await maker.post('/api/v1/manual-journals').set('X-CSRF-Token', makerCsrf).send(apiPayload('IT-JRN بلا اختيار')).expect(201);
    expect((await prisma!.accountingDocument.findFirstOrThrow({ where: { id: BigInt(unselected.body.document.id), companyId } })).branchId).toBe(headOffice.id);
    expect(unselected.body.document.documentNumber).toMatch(new RegExp(`^BR${BigInt(headOffice.code.slice(3))}-`));

    const warehouseA = await prisma!.warehouse.create({ data: { companyId, branchId: chosen.id, code: `IT-3A-WA-${stamp}`, nameAr: 'مستودع أ' } });
    const warehouseB = await prisma!.warehouse.create({ data: { companyId, branchId: other.id, code: `IT-3A-WB-${stamp}`, nameAr: 'مستودع ب' } });
    const cash = await prisma!.cashBankAccount.create({ data: { companyId, branchId: other.id, ledgerAccountId: debitId, accountType: 'CASH', code: `IT-3A-C-${stamp}`, nameAr: 'صندوق فرع' } });
    const actor = { companyId, userId: makerId };
    try {
      await prisma!.$transaction(async (tx) => {
        expect(await resolveDocumentBranch(tx, actor, { warehouseIds: [warehouseA.id, null] })).toBe(chosen.id);
        expect(await resolveDocumentBranch(tx, actor, { cashBankAccountIds: [cash.id] })).toBe(other.id);
        // Rows from two branches: no single branch, so the head office.
        expect(await resolveDocumentBranch(tx, actor, { warehouseIds: [warehouseA.id, warehouseB.id] })).toBe(headOffice.id);
      });
      // A user limited to one branch files unhinted documents there, not at the head office.
      await prisma!.userBranchAccess.create({ data: { companyId, userId: makerId, branchId: other.id } });
      expect(await prisma!.$transaction((tx) => resolveDocumentBranch(tx, actor))).toBe(other.id);
    } finally {
      await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId: makerId } });
      await prisma!.cashBankAccount.deleteMany({ where: { id: cash.id, companyId } });
      await prisma!.warehouse.deleteMany({ where: { id: { in: [warehouseA.id, warehouseB.id] }, companyId } });
    }
  });

  it('hides documents of other branches from a user limited to some branches (ADR-035 3b)', async () => {
    const stamp = Date.now();
    const headOffice = await prisma!.branch.findFirstOrThrow({ where: { companyId, isHeadOffice: true } });
    const own = await prisma!.branch.create({ data: { companyId, code: `BR-6${String(stamp).slice(-8)}`, nameAr: 'فرع المستخدم' } });
    branchIds.push(own.id);
    const headDocument = await maker.post('/api/v1/manual-journals').set('X-CSRF-Token', makerCsrf).send(apiPayload('IT-JRN مستند الرئيسي')).expect(201);
    expect((await prisma!.accountingDocument.findFirstOrThrow({ where: { id: BigInt(headDocument.body.document.id), companyId } })).branchId).toBe(headOffice.id);
    await prisma!.userBranchAccess.create({ data: { companyId, userId: makerId, branchId: own.id } });
    try {
      const ownDocument = await maker.post('/api/v1/manual-journals').set('X-CSRF-Token', makerCsrf).send(apiPayload('IT-JRN مستند الفرع')).expect(201);
      const listed = await maker.get('/api/v1/manual-journals?page=1&pageSize=100').expect(200);
      const ids = listed.body.data.map((row: { document: { id: string } }) => row.document.id);
      expect(ids).toContain(ownDocument.body.document.id);
      expect(ids).not.toContain(headDocument.body.document.id);
      await maker.get(`/api/v1/manual-journals/${headDocument.body.document.id}`).expect(404);
      await maker.post(`/api/v1/manual-journals/${headDocument.body.document.id}/post`).set('X-CSRF-Token', makerCsrf).set('Idempotency-Key', `post-other-branch-${stamp}`).send({ version: 0 }).expect(404);
      await maker.get(`/api/v1/manual-journals/${ownDocument.body.document.id}`).expect(200);
    } finally {
      await prisma!.userBranchAccess.deleteMany({ where: { companyId, userId: makerId } });
    }
    // Unrestricted again: the head-office document is visible.
    await maker.get(`/api/v1/manual-journals/${headDocument.body.document.id}`).expect(200);
  });

  it('reserves unique numbers concurrently and isolates companies', async () => {
    const created = await Promise.all(Array.from({ length: 6 }, (_, index) => service.create({ userId: makerId, companyId }, servicePayload(`IT-JRN متزامن ${index}`))));
    expect(new Set(created.map((value) => value.documentNumber)).size).toBe(6);
    const base = await prisma!.company.findUniqueOrThrow({ where: { id: companyId } });
    const foreignCompany = await prisma!.company.create({ data: { organizationId: base.organizationId, baseCurrencyId: base.baseCurrencyId, name: 'IT-JRN شركة عزل', timezone: 'Asia/Riyadh' } });
    const foreignYear = await prisma!.fiscalYear.create({ data: { companyId: foreignCompany.id, name: 'IT-JRN-F-2042', startDate: new Date('2042-01-01'), endDate: new Date('2042-12-31'), periods: { create: [{ periodNumber: 1, name: '2042', startDate: new Date('2042-01-01'), endDate: new Date('2042-12-31') }] } }, include: { periods: true } });
    const foreignDocument = await prisma!.accountingDocument.create({ data: { branchId: await ensureHeadOfficeBranch(prisma!, foreignCompany.id), companyId: foreignCompany.id, fiscalPeriodId: foreignYear.periods[0]!.id, documentType: 'MANUAL_JOURNAL', documentNumber: 'FOREIGN-1', documentDate: new Date('2042-01-01'), description: 'IT-JRN أجنبي', createdBy: adminUserId } });
    try { await admin.get(`/api/v1/manual-journals/${foreignDocument.id}`).expect(404); }
    finally { await prisma!.accountingDocument.delete({ where: { id: foreignDocument.id } }); await prisma!.fiscalPeriod.deleteMany({ where: { fiscalYearId: foreignYear.id } }); await prisma!.fiscalYear.delete({ where: { id: foreignYear.id } }); await prisma!.branch.deleteMany({ where: { companyId: foreignCompany.id } }); await prisma!.masterDataCodeSequence.deleteMany({ where: { companyId: foreignCompany.id } }); await prisma!.company.delete({ where: { id: foreignCompany.id } }); }
  });

  it('serializes posting against period close with one shared period lock', async () => {
    const fiscal = new FiscalService(prisma!);
    const raceYear = await prisma!.fiscalYear.create({
      data: {
        companyId,
        name: 'IT-JRN-1900-RACE',
        startDate: new Date('1900-01-01'),
        endDate: new Date('1900-12-31'),
        periods: { create: [{ periodNumber: 1, name: '1900', startDate: new Date('1900-01-01'), endDate: new Date('1900-12-31') }] },
      },
      include: { periods: true },
    });
    const racePeriod = raceYear.periods[0]!;
    const payload = servicePayload('IT-JRN ترحيل مقابل إغلاق');
    payload.fiscalPeriodId = racePeriod.id;
    payload.documentDate = '1900-03-15';
    payload.entries = payload.entries.map((entry) => ({ ...entry, entryDate: '1900-03-15' }));
    const journal = await service.create({ userId: makerId, companyId }, payload);
    const postKey = 'post-vs-close-journal-2043';
    const closeKey = 'post-vs-close-period-2043';
    try {
      const [postOutcome, closeOutcome] = await Promise.allSettled([
        service.post({ userId: adminUserId, companyId }, journal.id, 0, postKey),
        fiscal.closePeriod({ userId: adminUserId, companyId }, racePeriod.id, {
          version: 0,
          idempotencyKey: closeKey,
          reviewConfirmed: true,
        }),
      ]);
      expect(postOutcome.status).toBe('fulfilled');
      if (closeOutcome.status === 'rejected') {
        expect(closeOutcome.reason).toBeInstanceOf(FiscalError);
        expect((closeOutcome.reason as FiscalError).reason).toBe('DRAFT_DOCUMENTS_EXIST');
      }
      const [finalDocument, finalPeriod] = await Promise.all([
        prisma!.accountingDocument.findUniqueOrThrow({ where: { id: journal.id }, include: { journalEntries: { include: { lines: true } } } }),
        prisma!.fiscalPeriod.findUniqueOrThrow({ where: { id: racePeriod.id } }),
      ]);
      expect(finalDocument.status).toBe('POSTED');
      expect(finalDocument.journalEntries).toHaveLength(1);
      const totals = finalDocument.journalEntries[0]!.lines.reduce((value, line) => ({ debit: value.debit.add(line.baseDebitAmount), credit: value.credit.add(line.baseCreditAmount) }), { debit: new Prisma.Decimal(0), credit: new Prisma.Decimal(0) });
      expect(totals.debit.equals(totals.credit)).toBe(true);
      expect(['OPEN', 'CLOSED']).toContain(finalPeriod.status);
    } finally {
      const hashKey = (value: string) => new Uint8Array(createHash('sha256').update(value).digest());
      await prisma!.idempotencyRecord.deleteMany({ where: { companyId, userId: adminUserId, OR: [{ operation: 'POST_MANUAL_JOURNAL', keyHash: hashKey(postKey) }, { operation: 'CLOSE_PERIOD', keyHash: hashKey(closeKey) }] } });
      await prisma!.auditLog.deleteMany({ where: { companyId, entityId: { in: [journal.id.toString(), racePeriod.id.toString()] } } });
      await removeYear(raceYear.id);
    }
  }, 20_000);
});
