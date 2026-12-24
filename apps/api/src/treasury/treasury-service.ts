import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import { assertBranchAccess, BranchReferenceError, resolveOptionalBranch, userBranchScope } from "../branches/branch-reference.js";
import { reserveMasterDataCode } from "../platform/master-data-code-service.js";
import { TransactionExecutor } from "../platform/transaction-executor.js";
import type { ActorContext } from "../platform/actor-context.js";
import { paymentMethodDefinitions } from "./treasury-reference-data.js";
import type { AccountingAccountQueryPort, PostingAccountReference } from "../accounts/account-query-port.js";
import { PrismaAccountingAccountQueryAdapter } from "../accounts/prisma-account-query-adapter.js";
import type { AccountReferenceLockPort } from "../accounts/account-reference-lock-port.js";
import type { TreasuryLedgerAccountName, TreasuryLedgerBalanceQueryPort } from "./treasury-ledger-balance-port.js";
import { PrismaTreasuryLedgerBalanceAdapter } from "./prisma-treasury-ledger-balance-adapter.js";

export type TreasuryErrorReason =
  | "NOT_FOUND"
  | "BRANCH_NOT_FOUND"
  | "BRANCH_INACTIVE"
  | "BRANCH_ACCESS_DENIED"
  | "CODE_EXISTS"
  | "VERSION_CONFLICT"
  | "INVALID_ACCOUNT"
  | "INVALID_BANK_DETAILS"
  | "INVALID_CASH_BANK_ACCOUNT"
  | "INVALID_PAYMENT_METHOD"
  | "REFERENCE_REQUIRED"
  | "READ_ONLY_REFERENCE"
  | "CHEQUES_PENDING";

export class TreasuryError extends Error {
  constructor(public readonly reason: TreasuryErrorReason) {
    super(reason);
  }
}

// ADR-035: null keeps a cash or bank account shared by every branch. A user
// limited to some branches may only link an account to one of them, and so
// may not create or change a shared one.
async function cashBankBranch(tx: Prisma.TransactionClient, context: ActorContext, branchId: bigint | null | undefined) {
  try {
    const resolved = await resolveOptionalBranch(tx, context.companyId, branchId);
    await assertBranchAccess(tx, context.companyId, context.userId, resolved);
    return resolved;
  } catch (error) {
    if (error instanceof BranchReferenceError) throw new TreasuryError(error.reason);
    throw error;
  }
}

async function cashBankAccess(tx: Prisma.TransactionClient, context: ActorContext, branchId: bigint | null) {
  try {
    await assertBranchAccess(tx, context.companyId, context.userId, branchId);
  } catch (error) {
    if (error instanceof BranchReferenceError) throw new TreasuryError(error.reason);
    throw error;
  }
}

/** ADR-133: the ledger facts shown beside a cash or bank account in the list and details. */
export type CashBankSummary = {
  ledgerAccount: TreasuryLedgerAccountName | null;
  balance: { amount: Prisma.Decimal; currencyCode: string; asOf: string; scope: "COMPANY" | "BRANCHES" };
  sharedLedgerAccount: boolean;
};

/** The calendar day in the company's own time zone, as YYYY-MM-DD. */
function companyCalendarDay(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const field = (name: string) => parts.find((part) => part.type === name)?.value;
  return `${field("year")}-${field("month")}-${field("day")}`;
}

export type CashBankInput = {
  ledgerAccountId: bigint;
  accountType: "CASH" | "BANK";
  nameAr: string;
  nameEn?: string | null | undefined;
  bankName?: string | null | undefined;
  accountNumber?: string | null | undefined;
  iban?: string | null | undefined;
  branchId?: bigint | null | undefined;
  holdsCheques?: boolean | undefined;
};

export type CashBankUpdate = {
  version: number;
  ledgerAccountId?: bigint | undefined;
  accountType?: "CASH" | "BANK" | undefined;
  nameAr?: string | undefined;
  nameEn?: string | null | undefined;
  bankName?: string | null | undefined;
  accountNumber?: string | null | undefined;
  iban?: string | null | undefined;
  branchId?: bigint | null | undefined;
  holdsCheques?: boolean | undefined;
};

export type PaymentMethodInput = {
  nameAr: string;
  requiresReference: boolean;
};

export type PaymentMethodUpdate = {
  version: number;
  nameAr?: string | undefined;
  requiresReference?: boolean | undefined;
};

export type TreasuryInstrumentInput = {
  cashBankAccountId: bigint;
  paymentMethodId: bigint;
  referenceNumber?: string | null | undefined;
};

export type TreasuryInstrumentQuote = {
  cashBankAccountId: bigint;
  cashBankLedgerAccountId: bigint;
  paymentMethodId: bigint;
  requiresReference: boolean;
};

export interface TreasuryInstrumentPort {
  resolveInstrument(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    input: TreasuryInstrumentInput,
  ): Promise<TreasuryInstrumentQuote>;
}

const accountSelection = {
  id: true,
  companyId: true,
  isActive: true,
  allowsPosting: true,
  _count: { select: { children: true } },
} as const;

const last4 = (value?: string | null) =>
  value ? value.replace(/\s/gu, "").slice(-4) : null;

const isUniqueConflict = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

export async function upsertGlobalPaymentMethods(tx: Prisma.TransactionClient) {
  for (const method of paymentMethodDefinitions) {
    await tx.paymentMethod.upsert({
      where: { code: method.code },
      update: { ...method, isActive: true, scope: "GLOBAL", companyId: null },
      create: { ...method, scope: "GLOBAL" },
    });
  }
}

export class TreasuryService implements TreasuryInstrumentPort {
  private readonly transactions: TransactionExecutor;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly accountReferences: AccountReferenceLockPort,
    private readonly accounts: AccountingAccountQueryPort = new PrismaAccountingAccountQueryAdapter(),
    private readonly ledgerBalances: TreasuryLedgerBalanceQueryPort = new PrismaTreasuryLedgerBalanceAdapter(),
    private readonly now: () => Date = () => new Date(),
  ) {
    this.transactions = new TransactionExecutor(prisma);
  }

  listCashBankAccounts(
    context: ActorContext,
    input: {
      page: number;
      pageSize: number;
      search?: string | undefined;
      type?: "CASH" | "BANK" | undefined;
      active?: boolean | undefined;
    },
  ) {
    const where: Prisma.CashBankAccountWhereInput = {
      companyId: context.companyId,
      ...(input.type ? { accountType: input.type } : {}),
      ...(input.active === undefined ? {} : { isActive: input.active }),
      ...(input.search
        ? {
            OR: [
              { code: { contains: input.search } },
              { nameAr: { contains: input.search } },
              { bankName: { contains: input.search } },
            ],
          }
        : {}),
    };
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.cashBankAccount.findMany({
        where,
        orderBy: { code: "asc" },
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      });
      const summaries = await this.cashBankSummaries(tx, context, rows);
      return {
        data: rows.map((row) => ({ ...row, summary: summaries.get(row.id.toString()) })),
        total: await tx.cashBankAccount.count({ where }),
      };
    });
  }

  async getCashBankAccount(context: ActorContext, id: bigint) {
    return this.prisma.$transaction(async (tx) => {
      const value = await tx.cashBankAccount.findFirst({
        where: { id, companyId: context.companyId },
      });
      if (!value) throw new TreasuryError("NOT_FOUND");
      const summaries = await this.cashBankSummaries(tx, context, [value]);
      return { ...value, summary: summaries.get(value.id.toString()) };
    });
  }

  /**
   * ADR-133: one grouped read for the page's ledger accounts. A user limited
   * to some branches sees the lines of those branches only, and the balance
   * says so (scope BRANCHES), because a silent partial figure misleads.
   */
  private async cashBankSummaries(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    rows: readonly { id: bigint; ledgerAccountId: bigint }[],
  ) {
    const summaries = new Map<string, CashBankSummary>();
    if (rows.length === 0) return summaries;
    const accountIds = [...new Map(rows.map((row) => [row.ledgerAccountId.toString(), row.ledgerAccountId])).values()];
    const currency = await this.ledgerBalances.baseCurrency(tx, context.companyId);
    const asOf = companyCalendarDay(this.now(), currency.timezone);
    const branchScope = await userBranchScope(tx, context.companyId, context.userId);
    // Sequential on purpose: one interactive transaction, one connection.
    const names = await this.ledgerBalances.accountNames(tx, context.companyId, accountIds);
    const balances = await this.ledgerBalances.balances(tx, context.companyId, accountIds, new Date(`${asOf}T00:00:00.000Z`), branchScope);
    const sharing = await tx.cashBankAccount.groupBy({
      by: ["ledgerAccountId"],
      where: { companyId: context.companyId, ledgerAccountId: { in: accountIds } },
      _count: { _all: true },
      orderBy: { ledgerAccountId: "asc" },
    });
    const shared = new Set(sharing.filter((row) => row._count._all > 1).map((row) => row.ledgerAccountId.toString()));
    for (const row of rows) {
      const key = row.ledgerAccountId.toString();
      summaries.set(row.id.toString(), {
        ledgerAccount: names.get(key) ?? null,
        balance: {
          amount: balances.get(key) ?? new Prisma.Decimal(0),
          currencyCode: currency.code,
          asOf,
          scope: branchScope === null ? "COMPANY" : "BRANCHES",
        },
        sharedLedgerAccount: shared.has(key),
      });
    }
    return summaries;
  }

  async createCashBankAccount(context: ActorContext, input: CashBankInput) {
    try {
      return await this.transactions.execute(
        { operation: "CREATE_CASH_BANK_ACCOUNT", companyId: context.companyId },
        async (tx) => {
          this.validateBank(input);
          const code = await reserveMasterDataCode(
            tx,
            context.companyId,
            "CASH_BANK_ACCOUNT",
          );
          await this.lockLedgerAccounts(tx, context.companyId, [input.ledgerAccountId]);
          await this.validatePostingAccount(tx, context.companyId, input.ledgerAccountId);
          const branchId = await cashBankBranch(tx, context, input.branchId);
          const value = await tx.cashBankAccount.create({
            data: {
              companyId: context.companyId,
              branchId,
              ledgerAccountId: input.ledgerAccountId,
              accountType: input.accountType,
              code,
              nameAr: input.nameAr.trim(),
              nameEn: input.nameEn ?? null,
              bankName: input.bankName ?? null,
              accountNumberLast4: last4(input.accountNumber),
              ibanLast4: last4(input.iban),
              holdsCheques: input.holdsCheques ?? false,
            },
          });
          await this.audit(tx, context, "CASH_BANK_ACCOUNT_CREATED", "CASH_BANK_ACCOUNT", value.id);
          return value;
        },
      );
    } catch (error) {
      if (isUniqueConflict(error)) throw new TreasuryError("CODE_EXISTS");
      throw error;
    }
  }

  async updateCashBankAccount(
    context: ActorContext,
    id: bigint,
    input: CashBankUpdate,
  ) {
    try {
      return await this.transactions.execute(
        { operation: "UPDATE_CASH_BANK_ACCOUNT", companyId: context.companyId },
        async (tx) => {
          const current = await tx.cashBankAccount.findFirst({
            where: { id, companyId: context.companyId },
          });
          if (!current) throw new TreasuryError("NOT_FOUND");
          await cashBankAccess(tx, context, current.branchId);
          const ledgerAccountId = input.ledgerAccountId ?? current.ledgerAccountId;
          if (input.ledgerAccountId !== undefined) {
            await this.lockLedgerAccounts(tx, context.companyId, [input.ledgerAccountId]);
          }
          await this.validatePostingAccount(tx, context.companyId, ledgerAccountId);
          this.validateBank({
            accountType: input.accountType ?? current.accountType,
            bankName: input.bankName === undefined ? current.bankName : input.bankName,
          });
          const branchId = input.branchId === undefined
            ? undefined
            : await cashBankBranch(tx, context, input.branchId);
          // ADR-071: a holding account keeps its flag while it still holds open cheques.
          if (input.holdsCheques === false && current.holdsCheques) {
            const open = await tx.cheque.count({
              where: {
                companyId: context.companyId,
                holdingCashBankAccountId: id,
                status: { in: ["PENDING", "DEPOSITED"] },
              },
            });
            if (open > 0) throw new TreasuryError("CHEQUES_PENDING");
          }
          const changed = await tx.cashBankAccount.updateMany({
            where: { id, companyId: context.companyId, version: input.version },
            data: {
              ...(branchId === undefined ? {} : { branchId }),
              ...(input.ledgerAccountId === undefined ? {} : { ledgerAccountId: input.ledgerAccountId }),
              ...(input.accountType === undefined ? {} : { accountType: input.accountType }),
              ...(input.nameAr === undefined ? {} : { nameAr: input.nameAr.trim() }),
              ...(input.nameEn === undefined ? {} : { nameEn: input.nameEn }),
              ...(input.bankName === undefined ? {} : { bankName: input.bankName }),
              ...(input.accountNumber === undefined
                ? {}
                : { accountNumberLast4: last4(input.accountNumber) }),
              ...(input.iban === undefined ? {} : { ibanLast4: last4(input.iban) }),
              ...(input.holdsCheques === undefined ? {} : { holdsCheques: input.holdsCheques }),
              version: { increment: 1 },
            },
          });
          if (changed.count !== 1) throw new TreasuryError("VERSION_CONFLICT");
          const value = await tx.cashBankAccount.findFirstOrThrow({
            where: { id, companyId: context.companyId },
          });
          await this.audit(tx, context, "CASH_BANK_ACCOUNT_UPDATED", "CASH_BANK_ACCOUNT", id, {
            fromVersion: input.version,
            toVersion: value.version,
            ...(branchId === undefined || branchId === current.branchId
              ? {}
              : { fromBranchId: current.branchId?.toString() ?? null, toBranchId: branchId?.toString() ?? null }),
          });
          return value;
        },
      );
    } catch (error) {
      if (isUniqueConflict(error)) throw new TreasuryError("CODE_EXISTS");
      throw error;
    }
  }

  deactivateCashBankAccount(
    context: ActorContext,
    id: bigint,
    input: { version: number; reason: string },
  ) {
    return this.transactions.execute(
      { operation: "DEACTIVATE_CASH_BANK_ACCOUNT", companyId: context.companyId },
      async (tx) => {
        const current = await tx.cashBankAccount.findFirst({
          where: { id, companyId: context.companyId },
        });
        if (!current) throw new TreasuryError("NOT_FOUND");
        await cashBankAccess(tx, context, current.branchId);
        const changed = await tx.cashBankAccount.updateMany({
          where: { id, companyId: context.companyId, version: input.version },
          data: { isActive: false, version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new TreasuryError("VERSION_CONFLICT");
        const value = await tx.cashBankAccount.findFirstOrThrow({
          where: { id, companyId: context.companyId },
        });
        await this.audit(tx, context, "CASH_BANK_ACCOUNT_DEACTIVATED", "CASH_BANK_ACCOUNT", id, {
          reason: input.reason,
          fromVersion: input.version,
          toVersion: value.version,
        });
        return value;
      },
    );
  }

  listPaymentMethods(context: ActorContext, includeInactive = false) {
    return this.prisma.paymentMethod.findMany({
      where: {
        ...(includeInactive ? {} : { isActive: true }),
        OR: [
          { scope: "GLOBAL", companyId: null },
          { scope: "COMPANY", companyId: context.companyId },
        ],
      },
      orderBy: { code: "asc" },
    });
  }

  async createPaymentMethod(context: ActorContext, input: PaymentMethodInput) {
    try {
      return await this.transactions.execute(
        { operation: "CREATE_PAYMENT_METHOD", companyId: context.companyId },
        async (tx) => {
          const code = await reserveMasterDataCode(tx, context.companyId, "PAYMENT_METHOD");
          const value = await tx.paymentMethod.create({
            data: {
              companyId: context.companyId,
              scope: "COMPANY",
              code,
              nameAr: input.nameAr.trim(),
              requiresReference: input.requiresReference,
            },
          });
          await this.audit(tx, context, "PAYMENT_METHOD_CREATED", "PAYMENT_METHOD", value.id);
          return value;
        },
      );
    } catch (error) {
      if (isUniqueConflict(error)) throw new TreasuryError("CODE_EXISTS");
      throw error;
    }
  }

  async updatePaymentMethod(
    context: ActorContext,
    id: bigint,
    input: PaymentMethodUpdate,
  ) {
    return this.transactions.execute(
      { operation: "UPDATE_PAYMENT_METHOD", companyId: context.companyId },
      async (tx) => {
        const current = await this.findVisiblePaymentMethod(tx, context.companyId, id);
        if (!current) throw new TreasuryError("NOT_FOUND");
        if (current.scope === "GLOBAL") throw new TreasuryError("READ_ONLY_REFERENCE");
        const changed = await tx.paymentMethod.updateMany({
          where: {
            id,
            companyId: context.companyId,
            scope: "COMPANY",
            version: input.version,
          },
          data: {
            ...(input.nameAr === undefined ? {} : { nameAr: input.nameAr.trim() }),
            ...(input.requiresReference === undefined
              ? {}
              : { requiresReference: input.requiresReference }),
            version: { increment: 1 },
          },
        });
        if (changed.count !== 1) throw new TreasuryError("VERSION_CONFLICT");
        const value = await tx.paymentMethod.findFirstOrThrow({
          where: { id, companyId: context.companyId, scope: "COMPANY" },
        });
        await this.audit(tx, context, "PAYMENT_METHOD_UPDATED", "PAYMENT_METHOD", id, {
          fromVersion: input.version,
          toVersion: value.version,
        });
        return value;
      },
    );
  }

  deactivatePaymentMethod(
    context: ActorContext,
    id: bigint,
    input: { version: number; reason: string },
  ) {
    return this.transactions.execute(
      { operation: "DEACTIVATE_PAYMENT_METHOD", companyId: context.companyId },
      async (tx) => {
        const current = await this.findVisiblePaymentMethod(tx, context.companyId, id);
        if (!current) throw new TreasuryError("NOT_FOUND");
        if (current.scope === "GLOBAL") throw new TreasuryError("READ_ONLY_REFERENCE");
        const changed = await tx.paymentMethod.updateMany({
          where: {
            id,
            companyId: context.companyId,
            scope: "COMPANY",
            version: input.version,
          },
          data: { isActive: false, version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new TreasuryError("VERSION_CONFLICT");
        const value = await tx.paymentMethod.findFirstOrThrow({
          where: { id, companyId: context.companyId, scope: "COMPANY" },
        });
        await this.audit(tx, context, "PAYMENT_METHOD_DEACTIVATED", "PAYMENT_METHOD", id, {
          reason: input.reason,
          fromVersion: input.version,
          toVersion: value.version,
        });
        return value;
      },
    );
  }

  async resolveInstrument(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    input: TreasuryInstrumentInput,
  ): Promise<TreasuryInstrumentQuote> {
    const cash = await tx.cashBankAccount.findFirst({
      where: { id: input.cashBankAccountId, companyId, isActive: true },
      include: { ledgerAccount: { select: accountSelection } },
    });
    if (!cash || !this.isPostingAccount(cash.ledgerAccount, companyId)) {
      throw new TreasuryError("INVALID_CASH_BANK_ACCOUNT");
    }
    const method = await tx.paymentMethod.findFirst({
      where: {
        id: input.paymentMethodId,
        isActive: true,
        OR: [
          { scope: "GLOBAL", companyId: null },
          { scope: "COMPANY", companyId },
        ],
      },
    });
    if (!method) throw new TreasuryError("INVALID_PAYMENT_METHOD");
    if (method.requiresReference && !input.referenceNumber?.trim()) {
      throw new TreasuryError("REFERENCE_REQUIRED");
    }
    return {
      cashBankAccountId: cash.id,
      cashBankLedgerAccountId: cash.ledgerAccountId,
      paymentMethodId: method.id,
      requiresReference: method.requiresReference,
    };
  }

  static cashBankJson(value: {
    id: bigint;
    ledgerAccountId: bigint;
    accountType: string;
    code: string;
    nameAr: string;
    nameEn: string | null;
    bankName: string | null;
    accountNumberLast4: string | null;
    ibanLast4: string | null;
    isActive: boolean;
    version: number;
    branchId?: bigint | null;
    holdsCheques?: boolean;
    summary?: CashBankSummary | undefined;
  }) {
    const summary = value.summary;
    return {
      id: value.id.toString(),
      ledgerAccountId: value.ledgerAccountId.toString(),
      accountType: value.accountType,
      code: value.code,
      nameAr: value.nameAr,
      nameEn: value.nameEn,
      bankName: value.bankName,
      accountNumberMasked: value.accountNumberLast4 ? `****${value.accountNumberLast4}` : null,
      ibanMasked: value.ibanLast4 ? `****${value.ibanLast4}` : null,
      isActive: value.isActive,
      branchId: value.branchId?.toString() ?? null,
      holdsCheques: value.holdsCheques ?? false,
      version: value.version,
      ...(summary
        ? {
            ledgerAccount: summary.ledgerAccount
              ? { id: summary.ledgerAccount.id.toString(), code: summary.ledgerAccount.code, nameAr: summary.ledgerAccount.nameAr, nameEn: summary.ledgerAccount.nameEn }
              : null,
            balance: { amount: summary.balance.amount.toFixed(4), currencyCode: summary.balance.currencyCode, asOf: summary.balance.asOf, scope: summary.balance.scope },
            sharedLedgerAccount: summary.sharedLedgerAccount,
          }
        : {}),
    };
  }

  static paymentMethodJson(value: {
    id: bigint;
    code: string;
    nameAr: string;
    requiresReference: boolean;
    isActive: boolean;
    scope: string;
    version: number;
  }) {
    return {
      id: value.id.toString(),
      code: value.code,
      nameAr: value.nameAr,
      requiresReference: value.requiresReference,
      isActive: value.isActive,
      scope: value.scope,
      version: value.version,
    };
  }

  private async validatePostingAccount(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    id: bigint,
  ) {
    const account = await this.accounts.findById(tx, companyId, id);
    if (!this.isPostingAccount(account, companyId)) throw new TreasuryError("INVALID_ACCOUNT");
    return account;
  }

  private async lockLedgerAccounts(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    accountIds: readonly bigint[],
  ) {
    const sortedAccountIds = [...new Set(accountIds.map(String))]
      .map(BigInt)
      .sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
    for (const accountId of sortedAccountIds) {
      const locked = await this.accountReferences.lockPostingAccount(tx, companyId, accountId);
      if (!locked.eligible) throw new TreasuryError("INVALID_ACCOUNT");
    }
  }

  private isPostingAccount(
    account: PostingAccountReference | {
      companyId: bigint;
      isActive: boolean;
      allowsPosting: boolean;
      _count: { children: number };
    } | null,
    companyId: bigint,
  ) {
    const childCount = account && "childCount" in account ? account.childCount : account?._count.children;
    return Boolean(
      account
      && account.companyId === companyId
      && account.isActive
      && account.allowsPosting
      && childCount === 0,
    );
  }

  private validateBank(input: Pick<CashBankInput, "accountType" | "bankName">) {
    if (input.accountType === "BANK" && !input.bankName?.trim()) {
      throw new TreasuryError("INVALID_BANK_DETAILS");
    }
  }

  private findVisiblePaymentMethod(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    id: bigint,
  ) {
    return tx.paymentMethod.findFirst({
      where: {
        id,
        OR: [
          { scope: "GLOBAL", companyId: null },
          { scope: "COMPANY", companyId },
        ],
      },
    });
  }

  private audit(
    tx: Prisma.TransactionClient,
    context: ActorContext,
    action: string,
    entityType: string,
    id: bigint,
    details?: Prisma.InputJsonValue,
  ) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType,
        entityId: id.toString(),
        ...(details ? { details } : {}),
      },
    });
  }
}
