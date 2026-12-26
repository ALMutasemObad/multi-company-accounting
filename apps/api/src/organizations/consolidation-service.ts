import { Prisma, type PrismaClient } from "@prisma/client";
import {
  ConsolidationError,
  type ConsolidationAccountBalance,
  type ConsolidationAccountClass,
  type ConsolidationLedgerQueryPort,
  type ConsolidationRange,
} from "./consolidation-ports.js";
import type {
  OrganizationCompanyDirectoryItem,
  OrganizationCompanyPermissionQueryPort,
  OrganizationTenantQueryPort,
} from "./organization-owner-ports.js";

export type ConsolidatedStatementKind = "FINANCIAL_POSITION" | "INCOME_STATEMENT";
export type ConsolidatedStatementInput =
  | { statement: "FINANCIAL_POSITION"; asOf: string; currencyCode?: string | undefined }
  | { statement: "INCOME_STATEMENT"; dateFrom: string; dateTo: string; currencyCode?: string | undefined };

/** ADR-121: each company's side of a consolidated statement needs that company's own statement permission. */
export const CONSOLIDATION_PERMISSIONS: Record<ConsolidatedStatementKind, string> = {
  FINANCIAL_POSITION: "reports.financial_position.view",
  INCOME_STATEMENT: "reports.income_statement.view",
};

type ConsolidationDependencies = {
  tenant: OrganizationTenantQueryPort;
  permissions: OrganizationCompanyPermissionQueryPort;
  ledger: ConsolidationLedgerQueryPort;
};

type Exclusion = "PERMISSION" | "CURRENCY";
const ZERO = () => new Prisma.Decimal(0);
const money = (value: Prisma.Decimal) => value.toDecimalPlaces(4).toFixed(4);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const CLASS_ORDER: ConsolidationAccountClass[] = ["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"];
const debitNatural = (accountClass: ConsolidationAccountClass) => accountClass === "ASSET" || accountClass === "EXPENSE";
/** The amount as the statement shows it: assets and expenses debit-positive, the rest credit-positive. */
const natural = (balance: ConsolidationAccountBalance) => {
  const value = new Prisma.Decimal(balance.debitMinusCredit);
  return debitNatural(balance.accountClass) ? value : value.neg();
};

type RowAccumulator = {
  accountClass: ConsolidationAccountClass;
  code: string;
  nameAr: string;
  nameEn: string | null;
  amounts: Map<string, Prisma.Decimal>;
  elimination: Prisma.Decimal;
};

export class ConsolidationService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly dependencies: ConsolidationDependencies,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async statement(userId: bigint, organizationId: bigint, input: ConsolidatedStatementInput) {
    if (input.statement === "INCOME_STATEMENT" && input.dateFrom > input.dateTo) {
      throw new ConsolidationError("CONSOLIDATION_INVALID_RANGE");
    }
    await this.membership(userId, organizationId);
    const companies = (await this.accessibleCompanies(userId, organizationId)).filter(({ isActive }) => isActive);
    const permitted = new Set((await this.dependencies.permissions.permittedCompanies(
      userId, companies.map(({ id }) => id), CONSOLIDATION_PERMISSIONS[input.statement], this.now(),
    )).map(String));
    const currencyCode = this.currency(companies, permitted, input.currencyCode);
    const exclusion = (company: OrganizationCompanyDirectoryItem): Exclusion | null =>
      !permitted.has(company.id.toString()) ? "PERMISSION" : company.baseCurrencyCode !== currencyCode ? "CURRENCY" : null;
    const included = companies.filter((company) => exclusion(company) === null);
    const includedIds = new Set(included.map(({ id }) => id.toString()));

    const links = included.length > 1 ? await this.prisma.intercompanyCounterparty.findMany({
      where: { organizationId, companyId: { in: included.map(({ id }) => id) }, counterpartyCompanyId: { in: included.map(({ id }) => id) } },
      select: { companyId: true, counterpartyCompanyId: true, customerId: true, supplierId: true },
    }) : [];
    const direction = new Map(links.map((link) => [`${link.companyId}>${link.counterpartyCompanyId}`, link]));
    const pairs = new Map<string, { a: bigint; b: bigint; eliminated: boolean }>();
    for (const link of links) {
      const [a, b] = link.companyId < link.counterpartyCompanyId
        ? [link.companyId, link.counterpartyCompanyId] : [link.counterpartyCompanyId, link.companyId];
      // Both books must name each other; a one-sided link is shown, not eliminated.
      pairs.set(`${a}:${b}`, { a, b, eliminated: direction.has(`${a}>${b}`) && direction.has(`${b}>${a}`) });
    }
    const eliminatedWith = (companyId: bigint) => [...pairs.values()]
      .filter(({ eliminated, a, b }) => eliminated && (a === companyId || b === companyId))
      .map(({ a, b }) => direction.get(`${companyId}>${a === companyId ? b : a}`)!);

    const range: ConsolidationRange = input.statement === "FINANCIAL_POSITION"
      ? { from: null, to: day(input.asOf) }
      : { from: day(input.dateFrom), to: day(input.dateTo) };
    const mode = input.statement === "FINANCIAL_POSITION" ? "BALANCES" as const : "INCOME" as const;
    const perCompany = await Promise.all(included.map(async (company) => {
      const own = eliminatedWith(company.id);
      const [balances, eliminated] = await Promise.all([
        this.dependencies.ledger.accountBalances(company.id, range),
        this.dependencies.ledger.eliminatedBalances(company.id, range, {
          customerIds: own.flatMap(({ customerId }) => (customerId == null ? [] : [customerId])),
          supplierIds: own.flatMap(({ supplierId }) => (supplierId == null ? [] : [supplierId])),
          mode,
        }),
      ]);
      return { company, balances, eliminated };
    }));

    const rows = new Map<string, RowAccumulator>();
    const row = (balance: ConsolidationAccountBalance) => {
      const key = `${balance.accountClass}|${balance.code}`;
      let current = rows.get(key);
      if (!current) {
        current = { accountClass: balance.accountClass, code: balance.code, nameAr: balance.nameAr, nameEn: balance.nameEn, amounts: new Map(), elimination: ZERO() };
        rows.set(key, current);
      }
      return current;
    };
    for (const { company, balances, eliminated } of perCompany) {
      const key = company.id.toString();
      for (const balance of balances) {
        const target = row(balance);
        target.amounts.set(key, (target.amounts.get(key) ?? ZERO()).add(natural(balance)));
      }
      for (const balance of eliminated) {
        const target = row(balance);
        target.elimination = target.elimination.sub(natural(balance));
      }
    }

    const classes = input.statement === "FINANCIAL_POSITION" ? CLASS_ORDER : (["REVENUE", "EXPENSE"] as ConsolidationAccountClass[]);
    const totals = new Map<ConsolidationAccountClass, { companies: Map<string, Prisma.Decimal>; elimination: Prisma.Decimal; consolidated: Prisma.Decimal }>();
    for (const accountClass of CLASS_ORDER) totals.set(accountClass, { companies: new Map(), elimination: ZERO(), consolidated: ZERO() });
    const rowJson = [...rows.values()]
      .sort((left, right) => CLASS_ORDER.indexOf(left.accountClass) - CLASS_ORDER.indexOf(right.accountClass) || left.code.localeCompare(right.code, "en"))
      .map((item) => {
        const total = totals.get(item.accountClass)!;
        let consolidated = item.elimination;
        const amounts = included.map((company) => {
          const amount = item.amounts.get(company.id.toString()) ?? ZERO();
          consolidated = consolidated.add(amount);
          total.companies.set(company.id.toString(), (total.companies.get(company.id.toString()) ?? ZERO()).add(amount));
          return { companyId: company.id.toString(), amount: money(amount) };
        });
        total.elimination = total.elimination.add(item.elimination);
        total.consolidated = total.consolidated.add(consolidated);
        return { item, amounts, consolidated };
      })
      .filter(({ item, amounts, consolidated }) => classes.includes(item.accountClass)
        && (!consolidated.isZero() || !item.elimination.isZero() || amounts.some(({ amount }) => Number(amount) !== 0)))
      .map(({ item, amounts, consolidated }) => ({
        accountClass: item.accountClass,
        code: item.code,
        nameAr: item.nameAr,
        nameEn: item.nameEn,
        amounts,
        elimination: money(item.elimination),
        consolidated: money(consolidated),
      }));

    const totalJson = (accountClass: ConsolidationAccountClass) => {
      const total = totals.get(accountClass)!;
      return {
        companies: included.map((company) => ({ companyId: company.id.toString(), amount: money(total.companies.get(company.id.toString()) ?? ZERO()) })),
        elimination: money(total.elimination),
        consolidated: money(total.consolidated),
      };
    };
    const consolidated = (accountClass: ConsolidationAccountClass) => totals.get(accountClass)!.consolidated;
    const earnings = consolidated("REVENUE").sub(consolidated("EXPENSE"));
    const eliminatedEarnings = totals.get("REVENUE")!.elimination.sub(totals.get("EXPENSE")!.elimination);
    // Each company's own books balance, so what is left over on the balance sheet comes
    // from settlements that the two books record differently. A difference between
    // eliminated intercompany revenue and expense changes consolidated profit instead.
    const balanceDifference = input.statement === "FINANCIAL_POSITION"
      ? consolidated("ASSET").sub(consolidated("LIABILITY")).sub(consolidated("EQUITY")).sub(earnings)
      : null;

    return {
      statement: input.statement,
      asOf: input.statement === "FINANCIAL_POSITION" ? input.asOf : null,
      dateFrom: input.statement === "INCOME_STATEMENT" ? input.dateFrom : null,
      dateTo: input.statement === "INCOME_STATEMENT" ? input.dateTo : input.asOf,
      currencyCode,
      currencyOptions: [...new Set(companies.filter(({ id }) => permitted.has(id.toString())).map(({ baseCurrencyCode }) => baseCurrencyCode))].sort(),
      companies: companies.map((company) => ({
        id: company.id.toString(),
        code: company.code,
        name: company.name,
        baseCurrencyCode: company.baseCurrencyCode,
        included: includedIds.has(company.id.toString()),
        exclusionReason: exclusion(company),
      })),
      pairs: [...pairs.values()].sort((x, y) => (x.a === y.a ? Number(x.b - y.b) : Number(x.a - y.a))).map(({ a, b, eliminated }) => ({
        companyId: a.toString(), counterpartyCompanyId: b.toString(), eliminated,
      })),
      rows: rowJson,
      totals: Object.fromEntries(classes.map((accountClass) => [accountClass, totalJson(accountClass)])),
      netIncome: money(earnings),
      intercompanyDifference: {
        balanceSheet: balanceDifference == null ? null : money(balanceDifference),
        income: money(eliminatedEarnings),
      },
      balanced: balanceDifference == null || balanceDifference.isZero(),
    };
  }

  private currency(companies: OrganizationCompanyDirectoryItem[], permitted: Set<string>, requested: string | undefined) {
    const counts = new Map<string, number>();
    for (const company of companies) {
      if (permitted.has(company.id.toString())) counts.set(company.baseCurrencyCode, (counts.get(company.baseCurrencyCode) ?? 0) + 1);
    }
    if (requested) {
      if (!counts.has(requested)) throw new ConsolidationError("CONSOLIDATION_CURRENCY_NOT_AVAILABLE");
      return requested;
    }
    // Default: the base currency most of the viewable companies share, the first company's on a tie.
    let best: string | null = null;
    for (const company of companies) {
      const code = company.baseCurrencyCode;
      if (!counts.has(code)) continue;
      if (best === null || counts.get(code)! > counts.get(best)!) best = code;
    }
    if (best === null) throw new ConsolidationError("CONSOLIDATION_CURRENCY_NOT_AVAILABLE");
    return best;
  }

  private async membership(userId: bigint, organizationId: bigint) {
    const membership = await this.prisma.organizationMembership.findFirst({
      where: { organizationId, userId, isActive: true, user: { isActive: true } },
      select: { role: true },
    });
    if (!membership) throw new ConsolidationError("ORGANIZATION_ACCESS_DENIED");
    const [organization] = await this.dependencies.tenant.organizationsByIds([organizationId]);
    if (!organization) throw new ConsolidationError("ORGANIZATION_NOT_FOUND");
  }

  private async accessibleCompanies(userId: bigint, organizationId: bigint) {
    const groupCompanyIds = await this.dependencies.tenant.organizationCompanyIds(organizationId);
    const assignments = await this.prisma.userCompany.findMany({
      where: { userId, companyId: { in: groupCompanyIds }, isActive: true, user: { isActive: true } },
      select: { companyId: true },
      orderBy: { companyId: "asc" },
    });
    return this.dependencies.tenant.companiesForOrganization(organizationId, assignments.map(({ companyId }) => companyId));
  }
}
