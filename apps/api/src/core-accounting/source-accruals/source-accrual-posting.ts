import { BranchReferenceError, branchDocumentSequence, resolveActiveBranch } from "../../branches/branch-reference.js";
import { Prisma, type AccountingDocumentType, type FiscalPeriod } from "@prisma/client";
import {
  AccountingDefaultMappingError,
  resolveAccountingDefaultForCommand,
} from "../default-mappings/accounting-default-mappings.js";
import {
  lockFiscalPeriod,
  PostingEngine,
  type PostingFailureReason,
  type PostingLinePlan,
} from "../posting-engine.js";
import {
  SourceAccrualError,
  type SourceAccrualDocument,
  type SourceAccrualFailure,
  type SourceAccrualPort,
} from "./source-accrual-port.js";

const SOURCE_DOCUMENT_TYPES: AccountingDocumentType[] = ["PAYROLL_ACCRUAL", "EMPLOYEE_EXPENSE_ACCRUAL", "POS_CASH_VARIANCE", "EMPLOYEE_ADVANCE"];
const iso = (value: Date) => value.toISOString().slice(0, 10);
const money = (value: Prisma.Decimal.Value) =>
  new Prisma.Decimal(value).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

function postingFailure(reason: PostingFailureReason): SourceAccrualFailure {
  switch (reason) {
    case "PERIOD_CLOSED":
    case "DATE_OUTSIDE_PERIOD":
      return "PERIOD_CLOSED";
    case "INVALID_COST_CENTER":
      return "INVALID_COST_CENTER";
    case "INVALID_BRANCH":
      return "INVALID_BRANCH";
    case "UNBALANCED":
      return "UNBALANCED";
    case "ALREADY_REVERSED":
      return "ALREADY_REVERSED";
    case "NOT_FOUND":
      return "NOT_FOUND";
    case "INVALID_ACCOUNT":
      return "ACCOUNTING_DEFAULT_MAPPING_INVALID";
    default:
      return "INVALID_STATE";
  }
}
const postingError = (reason: PostingFailureReason) => new SourceAccrualError(postingFailure(reason));

/**
 * ADR-030 implementation of SourceAccrualPort. Lock order inside the caller's
 * transaction: fiscal period, document number sequence, accounting document
 * (PostingEngine), then each mapped Account followed by its mapping row.
 */
export class SourceAccrualPostingService implements SourceAccrualPort {
  private readonly posting = new PostingEngine();

  async post(tx: Prisma.TransactionClient, input: Parameters<SourceAccrualPort["post"]>[1]): Promise<SourceAccrualDocument> {
    if (!input.lines.length) throw new SourceAccrualError("UNBALANCED");
    let debit = new Prisma.Decimal(0);
    let credit = new Prisma.Decimal(0);
    for (const line of input.lines) {
      const amount = money(line.amount);
      if (!amount.gt(0)) throw new SourceAccrualError("UNBALANCED");
      if (line.side === "DEBIT") debit = debit.add(amount);
      else credit = credit.add(amount);
    }
    if (!debit.equals(credit)) throw new SourceAccrualError("UNBALANCED");

    const period = await this.lockOpenPeriod(tx, input.companyId, input.documentDate);
    const company = await tx.company.findUniqueOrThrow({
      where: { id: input.companyId },
      select: { baseCurrencyId: true },
    });
    // ADR-035 phase 3b-3: the source names the branch (the employee's, the
    // till's); without one the accrual belongs to the head office.
    const branchId = await this.documentBranch(tx, input.companyId, input.branchId ?? null);
    const documentNumber = await this.reserveDocumentNumber(tx, input.companyId, period.fiscalYearId, input.documentType, branchId);
    const document = await tx.accountingDocument.create({
      data: {
        companyId: input.companyId,
        branchId,
        fiscalPeriodId: period.id,
        documentType: input.documentType,
        documentNumber,
        documentDate: input.documentDate,
        description: input.description,
        createdBy: input.actorUserId,
      },
    });

    // Resolve each distinct key once, in key order, so concurrent accruals
    // contend on the same Account -> mapping sequence.
    const keys = [...new Set(input.lines.flatMap((line) => (line.key ? [line.key] : [])))].sort();
    const accounts = new Map<string, bigint>();
    try {
      for (const key of keys) {
        const ref = await resolveAccountingDefaultForCommand(tx, input.companyId, key);
        accounts.set(key, ref.accountId);
      }
    } catch (error) {
      if (error instanceof AccountingDefaultMappingError) throw new SourceAccrualError(error.reason);
      throw error;
    }

    const lines: PostingLinePlan[] = input.lines.map((line, index) => {
      const amount = money(line.amount);
      const isDebit = line.side === "DEBIT";
      return {
        lineNumber: index + 1,
        accountId: line.key ? accounts.get(line.key)! : line.accountId!,
        costCenterId: line.costCenterId ?? null,
        branchId: line.branchId ?? null,
        description: line.description ?? input.description,
        currencyId: company.baseCurrencyId,
        exchangeRate: 1,
        debitAmount: isDebit ? amount : 0,
        creditAmount: isDebit ? 0 : amount,
        baseDebitAmount: isDebit ? amount : 0,
        baseCreditAmount: isDebit ? 0 : amount,
      };
    });
    await this.posting.postPlan(tx, {
      companyId: input.companyId,
      documentId: document.id,
      expectedVersion: document.version,
      actorUserId: input.actorUserId,
      entries: [{ entryNumber: 1, entryDate: input.documentDate, description: input.description, lines }],
      error: postingError,
    });
    const found = await this.find(tx, input.companyId, document.id);
    if (!found) throw new SourceAccrualError("NOT_FOUND");
    return found;
  }

  private async documentBranch(tx: Prisma.TransactionClient, companyId: bigint, branchId: bigint | null) {
    try {
      return await resolveActiveBranch(tx, companyId, branchId);
    } catch (error) {
      if (error instanceof BranchReferenceError) throw new SourceAccrualError("INVALID_BRANCH");
      throw error;
    }
  }

  async reverse(tx: Prisma.TransactionClient, input: Parameters<SourceAccrualPort["reverse"]>[1]) {
    const original = await tx.accountingDocument.findFirst({
      where: { id: input.documentId, companyId: input.companyId },
    });
    if (!original || !SOURCE_DOCUMENT_TYPES.includes(original.documentType)) {
      throw new SourceAccrualError("NOT_FOUND");
    }
    const result = await this.posting.reverse(tx, {
      companyId: input.companyId,
      documentId: original.id,
      expectedVersion: original.version,
      actorUserId: input.actorUserId,
      reversalDate: input.reversalDate,
      description: () => input.description,
      reserveDocumentNumber: (postingTx, period, documentType, branchId) =>
        this.reserveDocumentNumber(postingTx, input.companyId, period.fiscalYearId, documentType, branchId),
      error: postingError,
    });
    return {
      reversalDocumentId: result.reversalDocument.id,
      reversalDocumentNumber: result.reversalDocument.documentNumber,
    };
  }

  async find(tx: Prisma.TransactionClient, companyId: bigint, documentId: bigint,
    options: { settlementLineNumber?: number } = {}): Promise<SourceAccrualDocument | null> {
    const document = await tx.accountingDocument.findFirst({
      where: { id: documentId, companyId, documentType: { in: SOURCE_DOCUMENT_TYPES } },
      include: {
        journalEntries: {
          where: { reversalOfJournalEntryId: null },
          include: { lines: { where: { creditAmount: { gt: 0 } }, select: { accountId: true, lineNumber: true } } },
        },
      },
    });
    if (!document) return null;
    const creditLines = document.journalEntries.flatMap((entry) => entry.lines);
    const creditAccounts = options.settlementLineNumber === undefined
      ? [...new Set(creditLines.map((line) => line.accountId.toString()))]
      : creditLines.filter((line) => line.lineNumber === options.settlementLineNumber).map((line) => line.accountId.toString());
    return {
      documentId: document.id,
      documentNumber: document.documentNumber,
      status: document.status,
      documentDate: iso(document.documentDate),
      branchId: document.branchId,
      liabilityAccountId: creditAccounts.length === 1 ? BigInt(creditAccounts[0]!) : null,
    };
  }

  private async lockOpenPeriod(tx: Prisma.TransactionClient, companyId: bigint, documentDate: Date): Promise<FiscalPeriod> {
    const candidate = await tx.fiscalPeriod.findFirst({
      where: { companyId, startDate: { lte: documentDate }, endDate: { gte: documentDate } },
    });
    if (!candidate || candidate.status === "CLOSED") throw new SourceAccrualError("PERIOD_CLOSED");
    if (!(await lockFiscalPeriod(tx, companyId, candidate.id))) throw new SourceAccrualError("PERIOD_CLOSED");
    const locked = await tx.fiscalPeriod.findFirst({ where: { id: candidate.id, companyId } });
    if (!locked || locked.status === "CLOSED") throw new SourceAccrualError("PERIOD_CLOSED");
    return locked;
  }

  private async reserveDocumentNumber(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    fiscalYearId: bigint,
    baseDocumentType: string,
    branchId: bigint,
  ) {
    const year = await tx.fiscalYear.findFirst({
      where: { id: fiscalYearId, companyId },
      select: { startDate: true, endDate: true },
    });
    if (!year) throw new SourceAccrualError("PERIOD_CLOSED");
    const { documentType, prefix } = await branchDocumentSequence(tx, companyId, branchId, baseDocumentType, `${iso(year.startDate).replaceAll("-", "")}-${iso(year.endDate).replaceAll("-", "")}-`);
    const sequence = await tx.documentSequence.upsert({
      where: { fiscalYearId_documentType: { fiscalYearId, documentType } },
      update: {},
      create: { companyId, fiscalYearId, documentType, prefix },
    });
    if (sequence.companyId !== companyId) throw new SourceAccrualError("PERIOD_CLOSED");
    await tx.$executeRaw`
      UPDATE document_sequences
      SET next_number = LAST_INSERT_ID(next_number + 1), updated_at = CURRENT_TIMESTAMP(3)
      WHERE id = ${sequence.id}
    `;
    const rows = await tx.$queryRaw<Array<{ value: bigint }>>`SELECT LAST_INSERT_ID() AS value`;
    return `${prefix}${(rows[0]!.value - 1n).toString().padStart(sequence.padding, "0")}`;
  }
}
