import { Prisma, type PrismaClient } from "@prisma/client";
import type {
  ConsolidationAccountBalance,
  ConsolidationAccountClass,
  ConsolidationEliminationScope,
  ConsolidationLedgerQueryPort,
  ConsolidationRange,
} from "../organizations/consolidation-ports.js";

type Row = { account_id: bigint; code: string; name_ar: string; name_en: string | null; class: ConsolidationAccountClass; year: number | bigint | null; debit: Prisma.Decimal | null; credit: Prisma.Decimal | null };

const toBalance = (row: Row): ConsolidationAccountBalance => ({
  accountId: row.account_id,
  code: row.code,
  nameAr: row.name_ar,
  nameEn: row.name_en,
  accountClass: row.class,
  debitMinusCredit: new Prisma.Decimal(row.debit ?? 0).sub(row.credit ?? 0).toFixed(4),
  year: row.year == null ? null : Number(row.year),
});

const inList = (ids: readonly bigint[]) => (ids.length ? Prisma.join(ids) : Prisma.sql`NULL`);
// ADR-124: a row per calendar year lets the caller translate revenue and expense year by year.
const yearColumn = (range: ConsolidationRange) => (range.byYear ? Prisma.sql`YEAR(entry.entry_date)` : Prisma.sql`NULL`);
const yearGroup = (range: ConsolidationRange) => (range.byYear ? Prisma.sql`, YEAR(entry.entry_date)` : Prisma.empty);

/**
 * ADR-121: the same posted and reversed lines the company's own statements use
 * (ADR-006), read in the company's base currency. ADR-124 adds rows by year for translation.
 */
export class OrganizationConsolidationLedgerAdapter implements ConsolidationLedgerQueryPort {
  constructor(private readonly prisma: PrismaClient) {}

  async accountBalances(companyId: bigint, range: ConsolidationRange) {
    const rows = await this.prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT account.id AS account_id, account.code, account.name_ar, account.name_en, type.class, ${yearColumn(range)} AS year,
             SUM(line.base_debit_amount) AS debit, SUM(line.base_credit_amount) AS credit
      FROM journal_lines line
      JOIN journal_entries entry ON entry.id = line.journal_entry_id AND entry.company_id = line.company_id
      JOIN accounting_documents document ON document.id = entry.accounting_document_id AND document.company_id = entry.company_id
      JOIN accounts account ON account.id = line.account_id AND account.company_id = line.company_id
      JOIN account_types type ON type.id = account.account_type_id
      WHERE line.company_id = ${companyId}
        AND document.status IN ('POSTED', 'REVERSED')
        AND entry.entry_date <= ${range.to}
        ${range.from ? Prisma.sql`AND entry.entry_date >= ${range.from}` : Prisma.empty}
      GROUP BY account.id, account.code, account.name_ar, account.name_en, type.class${yearGroup(range)}
      ${range.byYear ? Prisma.empty : Prisma.sql`HAVING SUM(line.base_debit_amount) <> SUM(line.base_credit_amount)`}
    `);
    return rows.map(toBalance);
  }

  async eliminatedBalances(companyId: bigint, range: ConsolidationRange, scope: ConsolidationEliminationScope) {
    if (scope.customerIds.length === 0 && scope.supplierIds.length === 0) return [];
    const tagged = (alias: string) => Prisma.sql`(${Prisma.raw(alias)}.customer_id IN (${inList(scope.customerIds)}) OR ${Prisma.raw(alias)}.supplier_id IN (${inList(scope.supplierIds)}))`;
    const incomeLine = Prisma.sql`(type.class IN ('REVENUE', 'EXPENSE') AND EXISTS (
      SELECT 1 FROM journal_lines party
      WHERE party.journal_entry_id = line.journal_entry_id AND party.company_id = line.company_id AND ${tagged("party")}
    ))`;
    const selected = scope.mode === "BALANCES" ? Prisma.sql`(${tagged("line")} OR ${incomeLine})` : incomeLine;
    const rows = await this.prisma.$queryRaw<Row[]>(Prisma.sql`
      SELECT account.id AS account_id, account.code, account.name_ar, account.name_en, type.class, ${yearColumn(range)} AS year,
             SUM(line.base_debit_amount) AS debit, SUM(line.base_credit_amount) AS credit
      FROM journal_lines line
      JOIN journal_entries entry ON entry.id = line.journal_entry_id AND entry.company_id = line.company_id
      JOIN accounting_documents document ON document.id = entry.accounting_document_id AND document.company_id = entry.company_id
      JOIN accounts account ON account.id = line.account_id AND account.company_id = line.company_id
      JOIN account_types type ON type.id = account.account_type_id
      WHERE line.company_id = ${companyId}
        AND document.status IN ('POSTED', 'REVERSED')
        AND entry.entry_date <= ${range.to}
        ${range.from ? Prisma.sql`AND entry.entry_date >= ${range.from}` : Prisma.empty}
        AND ${selected}
      GROUP BY account.id, account.code, account.name_ar, account.name_en, type.class${yearGroup(range)}
    `);
    return rows.map(toBalance);
  }
}
