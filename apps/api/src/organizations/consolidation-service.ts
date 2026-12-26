import { Prisma, type PrismaClient } from "@prisma/client";
import {
  ConsolidationError,
  type ConsolidationAccountBalance,
  type ConsolidationAccountClass,
  type ConsolidationLedgerQueryPort,
  type ConsolidationRange,
  type ConsolidationRateQueryPort,
} from "./consolidation-ports.js";
import { planTranslation, rateFor, type TranslationPeriod, type TranslationRates } from "./consolidation-translation.js";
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
  rates: ConsolidationRateQueryPort;
};

/** ADR-124 replaced CURRENCY: a company in another currency is translated, or left out for a missing rate. */
type Exclusion = "PERMISSION" | "RATE_MISSING";
const ZERO = () => new Prisma.Decimal(0);
const money = (value: Prisma.Decimal) => value.toDecimalPlaces(4).toFixed(4);
const rate = (value: Prisma.Decimal) => value.toDecimalPlaces(8).toFixed(8);
const percent = (value: Prisma.Decimal) => value.toDecimalPlaces(4).toFixed(4);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const isoDay = (value: Date) => value.toISOString().slice(0, 10);
const HUNDRED = new Prisma.Decimal(100);
const CLASS_ORDER: ConsolidationAccountClass[] = ["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"];
const debitNatural = (accountClass: ConsolidationAccountClass) => accountClass === "ASSET" || accountClass === "EXPENSE";
/** The amount as the statement shows it: assets and expenses debit-positive, the rest credit-positive. */
const natural = (balance: ConsolidationAccountBalance) => {
  const value = new Prisma.Decimal(balance.debitMinusCredit);
  return debitNatural(balance.accountClass) ? value : value.neg();
};
/** One company's own totals per class, in the presentation currency. */
const classSums = () => new Map<ConsolidationAccountClass, Prisma.Decimal>(CLASS_ORDER.map((accountClass) => [accountClass, ZERO()]));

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
    const candidates = companies.filter(({ id }) => permitted.has(id.toString()));
    const foreign = (company: OrganizationCompanyDirectoryItem) => company.baseCurrencyCode !== currencyCode;
    // ADR-124: one rate table for the whole group, the lowest-id viewable company that reports in the presentation currency.
    const rateCompany = candidates.filter((company) => !foreign(company)).sort((left, right) => (left.id < right.id ? -1 : 1))[0]!;
    const ownership = await this.ownershipPercents(organizationId, companies.map(({ id }) => id));

    const range: ConsolidationRange = input.statement === "FINANCIAL_POSITION"
      ? { from: null, to: day(input.asOf) }
      : { from: day(input.dateFrom), to: day(input.dateTo) };
    const period: TranslationPeriod = input.statement === "FINANCIAL_POSITION"
      ? { statement: "FINANCIAL_POSITION", asOf: range.to }
      : { statement: "INCOME_STATEMENT", dateFrom: range.from!, dateTo: range.to };
    const companyRange = (company: OrganizationCompanyDirectoryItem): ConsolidationRange =>
      ({ ...range, byYear: input.statement === "FINANCIAL_POSITION" && foreign(company) });
    const own = await Promise.all(candidates.map(async (company) => {
      const balances = await this.dependencies.ledger.accountBalances(company.id, companyRange(company));
      const plan = foreign(company)
        ? await planTranslation(this.dependencies.rates, rateCompany.id, company.baseCurrencyCode, period, balances)
        : null;
      return { company, balances, plan };
    }));
    const missingRate = new Map(own.flatMap(({ company, plan }) =>
      (plan && "missingRateDate" in plan ? [[company.id.toString(), plan.missingRateDate] as const] : [])));
    const exclusion = (company: OrganizationCompanyDirectoryItem): Exclusion | null =>
      !permitted.has(company.id.toString()) ? "PERMISSION" : missingRate.has(company.id.toString()) ? "RATE_MISSING" : null;
    const translated = own.filter(({ company }) => exclusion(company) === null).map(({ company, balances, plan }) => ({
      company, balances, rates: plan && "rates" in plan ? plan.rates : null,
    }));
    const included = translated.map(({ company }) => company);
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

    const mode = input.statement === "FINANCIAL_POSITION" ? "BALANCES" as const : "INCOME" as const;
    const perCompany = await Promise.all(translated.map(async ({ company, balances, rates }) => {
      const mine = eliminatedWith(company.id);
      const eliminated = await this.dependencies.ledger.eliminatedBalances(company.id, companyRange(company), {
        customerIds: mine.flatMap(({ customerId }) => (customerId == null ? [] : [customerId])),
        supplierIds: mine.flatMap(({ supplierId }) => (supplierId == null ? [] : [supplierId])),
        mode,
      });
      return { company, balances, eliminated, rates };
    }));

    // Every amount below is in the presentation currency, rounded per account and year.
    const present = (rates: TranslationRates | null, balance: ConsolidationAccountBalance) =>
      (rates ? natural(balance).mul(rateFor(rates, balance, input.statement)).toDecimalPlaces(4) : natural(balance));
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
    const ownSums = new Map<string, Map<ConsolidationAccountClass, Prisma.Decimal>>();
    for (const { company, balances, eliminated, rates } of perCompany) {
      const key = company.id.toString();
      const sums = classSums();
      ownSums.set(key, sums);
      for (const balance of balances) {
        const amount = present(rates, balance);
        const target = row(balance);
        target.amounts.set(key, (target.amounts.get(key) ?? ZERO()).add(amount));
        sums.set(balance.accountClass, sums.get(balance.accountClass)!.add(amount));
      }
      for (const balance of eliminated) {
        const target = row(balance);
        target.elimination = target.elimination.sub(present(rates, balance));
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
    const position = input.statement === "FINANCIAL_POSITION";

    // ADR-124: a translated book no longer balances by itself. What it lacks is the cumulative
    // translation difference, shown on its own line in equity, company by company.
    const ownProfit = (sums: Map<ConsolidationAccountClass, Prisma.Decimal>) => sums.get("REVENUE")!.sub(sums.get("EXPENSE")!);
    const translationDifference = (companyId: string, rates: TranslationRates | null) => {
      if (!position || !rates) return ZERO();
      const sums = ownSums.get(companyId)!;
      return sums.get("ASSET")!.sub(sums.get("LIABILITY")!).sub(sums.get("EQUITY")!).sub(ownProfit(sums));
    };
    const translationCompanies = perCompany.filter(({ rates }) => rates).map(({ company, rates }) => ({
      companyId: company.id.toString(),
      currencyCode: company.baseCurrencyCode,
      closingRate: { rate: rate(rates!.closing.rate), rateDate: isoDay(rates!.closing.rateDate) },
      averageRates: [...rates!.averages.values()].map((average) => ({
        dateFrom: isoDay(average.dateFrom),
        dateTo: isoDay(average.dateTo),
        rate: rate(average.rate),
        ratesCount: average.count,
        fallbackRateDate: average.fallbackRateDate ? isoDay(average.fallbackRateDate) : null,
      })),
      difference: position ? money(translationDifference(company.id.toString(), rates)) : null,
    }));
    const totalTranslation = perCompany.reduce((sum, { company, rates }) => sum.add(translationDifference(company.id.toString(), rates)), ZERO());

    // Each company's own books balance, so what is left over on the balance sheet comes
    // from settlements that the two books record differently (or, after translation, from an
    // intercompany balance the two books carry at different rates). A difference between
    // eliminated intercompany revenue and expense changes consolidated profit instead.
    const balanceDifference = position
      ? consolidated("ASSET").sub(consolidated("LIABILITY")).sub(consolidated("EQUITY")).sub(earnings).sub(totalTranslation)
      : null;

    // ADR-124 full consolidation: every line at 100%, then the outside holders' share of each
    // partly owned company's own (translated, pre-elimination) net assets and profit.
    const percentOf = (companyId: bigint) => ownership.get(companyId.toString()) ?? HUNDRED;
    const minority = perCompany.filter(({ company }) => percentOf(company.id).lt(HUNDRED)).map(({ company }) => {
      const sums = ownSums.get(company.id.toString())!;
      const share = HUNDRED.sub(percentOf(company.id)).div(HUNDRED);
      const profit = ownProfit(sums);
      const netAssets = position ? sums.get("ASSET")!.sub(sums.get("LIABILITY")!) : null;
      return {
        companyId: company.id.toString(),
        ownershipPercent: percent(percentOf(company.id)),
        netAssets,
        profit,
        equityShare: netAssets == null ? null : netAssets.mul(share).toDecimalPlaces(4),
        profitShare: profit.mul(share).toDecimalPlaces(4),
      };
    });
    const minorityProfit = minority.reduce((sum, item) => sum.add(item.profitShare), ZERO());
    const minorityEquity = minority.reduce((sum, item) => sum.add(item.equityShare ?? ZERO()), ZERO());
    const totalEquity = position ? consolidated("EQUITY").add(earnings).add(totalTranslation) : null;

    return {
      statement: input.statement,
      asOf: input.statement === "FINANCIAL_POSITION" ? input.asOf : null,
      dateFrom: input.statement === "INCOME_STATEMENT" ? input.dateFrom : null,
      dateTo: input.statement === "INCOME_STATEMENT" ? input.dateTo : input.asOf,
      currencyCode,
      currencyOptions: [...new Set(candidates.map(({ baseCurrencyCode }) => baseCurrencyCode))].sort(),
      companies: companies.map((company) => ({
        id: company.id.toString(),
        code: company.code,
        name: company.name,
        baseCurrencyCode: company.baseCurrencyCode,
        included: includedIds.has(company.id.toString()),
        exclusionReason: exclusion(company),
        missingRateDate: missingRate.has(company.id.toString()) ? isoDay(missingRate.get(company.id.toString())!) : null,
        ownershipPercent: percent(percentOf(company.id)),
      })),
      pairs: [...pairs.values()].sort((x, y) => (x.a === y.a ? Number(x.b - y.b) : Number(x.a - y.a))).map(({ a, b, eliminated }) => ({
        companyId: a.toString(), counterpartyCompanyId: b.toString(), eliminated,
      })),
      rows: rowJson,
      totals: Object.fromEntries(classes.map((accountClass) => [accountClass, totalJson(accountClass)])),
      netIncome: money(earnings),
      translation: {
        method: "CURRENT_RATE" as const,
        rateSourceCompanyId: rateCompany.id.toString(),
        companies: translationCompanies,
        difference: position ? money(totalTranslation) : null,
      },
      nonControllingInterest: {
        companies: minority.map((item) => ({
          companyId: item.companyId,
          ownershipPercent: item.ownershipPercent,
          netAssets: item.netAssets == null ? null : money(item.netAssets),
          profit: money(item.profit),
          equity: item.equityShare == null ? null : money(item.equityShare),
          profitShare: money(item.profitShare),
        })),
        equity: position ? money(minorityEquity) : null,
        profit: money(minorityProfit),
      },
      attributableToOwners: {
        equity: totalEquity == null ? null : money(totalEquity.sub(minorityEquity)),
        profit: money(earnings.sub(minorityProfit)),
      },
      totalEquity: totalEquity == null ? null : money(totalEquity),
      intercompanyDifference: {
        balanceSheet: balanceDifference == null ? null : money(balanceDifference),
        income: money(eliminatedEarnings),
      },
      balanced: balanceDifference == null || balanceDifference.isZero(),
    };
  }

  /** ADR-124: the group's stated share of each company; a company with no row is wholly owned. */
  private async ownershipPercents(organizationId: bigint, companyIds: readonly bigint[]) {
    if (!companyIds.length) return new Map<string, Prisma.Decimal>();
    const rows = await this.prisma.organizationCompanyOwnership.findMany({
      where: { companyId: { in: [...companyIds] }, organizationId },
      select: { companyId: true, ownershipPercent: true },
    });
    return new Map(rows.map((item) => [item.companyId.toString(), new Prisma.Decimal(item.ownershipPercent)]));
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
