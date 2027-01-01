import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { appendAudit } from '../audit/prisma-audit-append-adapter.js';
import type { ActorContext } from '../platform/actor-context.js';
import type { CompanyCurrencyUsageQueryPort } from './company-currency-usage-port.js';
import { CompanyProfileService } from './company-profile-service.js';

export type CompanyCurrencyErrorReason = 'CURRENCY_NOT_FOUND' | 'CURRENCY_NOT_ENABLED' | 'CURRENCY_CODE_EXISTS' | 'CURRENCY_IN_USE' | 'BASE_CURRENCY_RATE' | 'RATE_NOT_FOUND';

export class CompanyCurrencyError extends Error {
  constructor(public readonly reason: CompanyCurrencyErrorReason) { super(reason); }
}

export type ExchangeRateInput = { currencyId: bigint; rateDate: string; rate: string; source?: string | null | undefined };
export type CompanyCurrencyCreateInput = { code: string; nameAr: string; decimals: number };

// A bounded, strict read contract, shared by HTTP and internal callers.
export const enabledCurrencyOptionsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().regex(/^[^\u0000-\u001f\u007f]*$/u).trim().max(100).optional(),
}).strict();
export type EnabledCurrencyOptionsQuery = z.output<typeof enabledCurrencyOptionsQuerySchema>;

export class CompanyService {
  readonly profiles: CompanyProfileService;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly currencyUsage: readonly CompanyCurrencyUsageQueryPort[],
  ) {
    if (currencyUsage.length === 0) {
      throw new TypeError('CompanyService requires at least one currency usage owner port');
    }
    this.profiles = new CompanyProfileService(prisma);
  }

  get(context: ActorContext) {
    return this.prisma.company.findUniqueOrThrow({ where: { id: context.companyId }, include: { baseCurrency: true } });
  }

  /** One transaction for everything the company form saves. Each change is audited once. */
  async update(context: ActorContext, input: { name?: string | undefined; timezone?: string | undefined; manualJournalMakerCheckerEnabled?: boolean | undefined }) {
    const { manualJournalMakerCheckerEnabled: makerChecker, ...details } = input;
    const data = {
      ...(details.name !== undefined ? { name: details.name } : {}),
      ...(details.timezone !== undefined ? { timezone: details.timezone } : {}),
    };
    const audit = { companyId: context.companyId, actorUserId: context.userId, entityType: 'COMPANY', entityId: context.companyId.toString() };
    return this.prisma.$transaction(async (tx) => {
      // The form always sends the control. It is written, and audited under its own action, only when its value changes.
      const control = makerChecker === undefined ? { count: 0 } : await tx.company.updateMany({
        where: { id: context.companyId, manualJournalMakerCheckerEnabled: !makerChecker },
        data: { manualJournalMakerCheckerEnabled: makerChecker },
      });
      const updated = await tx.company.update({ where: { id: context.companyId }, data, include: { baseCurrency: true } });
      if (Object.keys(data).length > 0) await appendAudit(tx, { data: { ...audit, action: 'COMPANY_UPDATED', details: data } });
      if (control.count > 0) await appendAudit(tx, { data: { ...audit, action: 'COMPANY_SETTING_UPDATED', details: { key: 'accounting.manual_journal_maker_checker_enabled', value: makerChecker! } } });
      return updated;
    });
  }

  async updateMakerChecker(context: ActorContext, enabled: boolean) {
    const company = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.company.update({ where: { id: context.companyId }, data: { manualJournalMakerCheckerEnabled: enabled }, include: { baseCurrency: true } });
      await appendAudit(tx, { data: { companyId: context.companyId, actorUserId: context.userId, action: 'COMPANY_SETTING_UPDATED', entityType: 'COMPANY', entityId: context.companyId.toString(), details: { key: 'accounting.manual_journal_maker_checker_enabled', value: enabled } } });
      return updated;
    });
    return company;
  }

  async listCurrencyCatalog(context: ActorContext) {
    const company = await this.prisma.company.findUniqueOrThrow({ where: { id: context.companyId }, select: { baseCurrencyId: true } });
    const currencies = await this.prisma.currency.findMany({
      where: { isActive: true, OR: [{ scope: 'GLOBAL', ownerCompanyId: null }, { scope: 'COMPANY', ownerCompanyId: context.companyId }] },
      orderBy: { code: 'asc' },
      include: {
        companyCurrencies: {
          where: { companyId: context.companyId },
          include: { rates: { orderBy: { rateDate: 'desc' }, take: 1 } },
        },
      },
    });
    return currencies.map((currency) => {
      const setting = currency.companyCurrencies[0];
      const latest = setting?.rates[0];
      const isBase = currency.id === company.baseCurrencyId;
      return {
        id: currency.id,
        code: currency.code,
        nameAr: currency.nameAr,
        decimals: currency.decimals,
        isBase,
        isCustom: currency.scope === 'COMPANY',
        isEnabled: isBase || Boolean(setting?.isActive),
        latestExchangeRate: isBase ? new Prisma.Decimal(1) : latest?.rate ?? null,
        latestExchangeRateDate: isBase ? null : latest?.rateDate ?? null,
      };
    });
  }

  listEnabledCurrencies(context: ActorContext) {
    return this.prisma.companyCurrency.findMany({
      where: {
        companyId: context.companyId,
        isActive: true,
        currency: {
          isActive: true,
          OR: [
            { scope: 'GLOBAL', ownerCompanyId: null },
            { scope: 'COMPANY', ownerCompanyId: context.companyId },
          ],
        },
      },
      orderBy: { currency: { code: 'asc' } },
      include: {
        company: { select: { baseCurrencyId: true } },
        currency: true,
        rates: { orderBy: { rateDate: 'desc' }, take: 1 },
      },
    });
  }

  listEnabledCurrencyOptions(context: ActorContext, input: EnabledCurrencyOptionsQuery) {
    const query = enabledCurrencyOptionsQuerySchema.parse(input);
    const where: Prisma.CompanyCurrencyWhereInput = {
      companyId: context.companyId,
      isActive: true,
      currency: {
        isActive: true,
        OR: [
          { scope: 'GLOBAL', ownerCompanyId: null },
          { scope: 'COMPANY', ownerCompanyId: context.companyId },
        ],
        ...(query.search ? { AND: [{ OR: [
          { code: { contains: query.search } },
          { nameAr: { contains: query.search } },
        ] }] } : {}),
      },
    };
    return this.prisma.$transaction(async (tx) => ({
      data: (await tx.companyCurrency.findMany({
        where,
        select: { currency: { select: { id: true, code: true, nameAr: true, decimals: true } } },
        orderBy: [{ currency: { code: 'asc' } }, { currencyId: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      })).map(({ currency }) => currency),
      total: await tx.companyCurrency.count({ where }),
    }), { maxWait: 2000, timeout: 8000 });
  }

  async createCompanyCurrency(context: ActorContext, input: CompanyCurrencyCreateInput) {
    const code = input.code.trim().toUpperCase();
    const nameAr = input.nameAr.trim();
    const existing = await this.prisma.currency.findFirst({
      where: {
        code,
        OR: [{ scope: 'GLOBAL', ownerCompanyId: null }, { scope: 'COMPANY', ownerCompanyId: context.companyId }],
      },
      select: { id: true },
    });
    if (existing) throw new CompanyCurrencyError('CURRENCY_CODE_EXISTS');

    try {
      return await this.prisma.$transaction(async (tx) => {
        const currency = await tx.currency.create({
          data: {
            code,
            nameAr,
            decimals: input.decimals,
            scope: 'COMPANY',
            scopeKey: `COMPANY:${context.companyId}`,
            ownerCompanyId: context.companyId,
          },
        });
        await tx.companyCurrency.create({ data: { companyId: context.companyId, currencyId: currency.id } });
        await appendAudit(tx, {
          data: {
            companyId: context.companyId,
            actorUserId: context.userId,
            action: 'COMPANY_CURRENCY_CREATED',
            entityType: 'CURRENCY',
            entityId: currency.id.toString(),
            details: { code, nameAr, decimals: input.decimals, scope: 'COMPANY' },
          },
        });
        return {
          id: currency.id,
          code: currency.code,
          nameAr: currency.nameAr,
          decimals: currency.decimals,
          isBase: false,
          isCustom: true,
          isEnabled: true,
          latestExchangeRate: null,
          latestExchangeRateDate: null,
        };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new CompanyCurrencyError('CURRENCY_CODE_EXISTS');
      }
      throw error;
    }
  }

  async updateCompanyCurrencies(context: ActorContext, requestedCurrencyIds: bigint[]) {
    const company = await this.prisma.company.findUniqueOrThrow({ where: { id: context.companyId }, select: { baseCurrencyId: true } });
    const currencyIds = [...new Set([...requestedCurrencyIds, company.baseCurrencyId].map(String))].map((value) => BigInt(value));
    const currencies = await this.prisma.currency.findMany({
      where: {
        id: { in: currencyIds },
        isActive: true,
        OR: [{ scope: 'GLOBAL', ownerCompanyId: null }, { scope: 'COMPANY', ownerCompanyId: context.companyId }],
      },
      select: { id: true, code: true },
    });
    if (currencies.length !== currencyIds.length) throw new CompanyCurrencyError('CURRENCY_NOT_FOUND');

    await this.prisma.$transaction(async (tx) => {
      const currenciesToDisable = await tx.companyCurrency.findMany({
        where: { companyId: context.companyId, currencyId: { notIn: currencyIds }, isActive: true },
        select: { currencyId: true },
      });
      const disabledCurrencyIds = currenciesToDisable.map(({ currencyId }) => currencyId);
      if (disabledCurrencyIds.length) {
        const usage = await Promise.all(this.currencyUsage.map((port) => (
          port.isAnyCurrencyUsed(tx, context.companyId, disabledCurrencyIds)
        )));
        if (usage.some(Boolean)) throw new CompanyCurrencyError('CURRENCY_IN_USE');
      }
      await tx.companyCurrency.updateMany({
        where: { companyId: context.companyId, currencyId: { notIn: currencyIds }, isActive: true },
        data: { isActive: false },
      });
      for (const currencyId of currencyIds) {
        await tx.companyCurrency.upsert({
          where: { companyId_currencyId: { companyId: context.companyId, currencyId } },
          update: { isActive: true },
          create: { companyId: context.companyId, currencyId },
        });
      }
      await appendAudit(tx, {
        data: {
          companyId: context.companyId,
          actorUserId: context.userId,
          action: 'COMPANY_CURRENCIES_UPDATED',
          entityType: 'COMPANY',
          entityId: context.companyId.toString(),
          details: { enabledCurrencyCodes: currencies.map(({ code }) => code).sort() },
        },
      });
    });
    return this.listCurrencyCatalog(context);
  }

  async listExchangeRates(context: ActorContext, filter: { currencyId?: bigint | undefined; dateFrom?: string | undefined; dateTo?: string | undefined; page: number; pageSize: number }) {
    const where: Prisma.CompanyExchangeRateWhereInput = {
      companyId: context.companyId,
      companyCurrency: { currency: { OR: [{ scope: 'GLOBAL', ownerCompanyId: null }, { scope: 'COMPANY', ownerCompanyId: context.companyId }] } },
      ...(filter.currencyId ? { currencyId: filter.currencyId } : {}),
      ...(filter.dateFrom || filter.dateTo ? { rateDate: { ...(filter.dateFrom ? { gte: this.date(filter.dateFrom) } : {}), ...(filter.dateTo ? { lte: this.date(filter.dateTo) } : {}) } } : {}),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.companyExchangeRate.findMany({
        where,
        orderBy: [{ rateDate: 'desc' }, { id: 'desc' }],
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: { companyCurrency: { include: { currency: true } }, updatedBy: { select: { id: true, displayName: true } } },
      }),
      this.prisma.companyExchangeRate.count({ where }),
    ]);
    return { data, total };
  }

  async upsertExchangeRate(context: ActorContext, input: ExchangeRateInput) {
    const company = await this.prisma.company.findUniqueOrThrow({ where: { id: context.companyId }, select: { baseCurrencyId: true } });
    if (input.currencyId === company.baseCurrencyId) throw new CompanyCurrencyError('BASE_CURRENCY_RATE');
    const setting = await this.prisma.companyCurrency.findFirst({
      where: {
        companyId: context.companyId,
        currencyId: input.currencyId,
        currency: { OR: [{ scope: 'GLOBAL', ownerCompanyId: null }, { scope: 'COMPANY', ownerCompanyId: context.companyId }] },
      },
      include: { currency: true },
    });
    if (!setting?.isActive || !setting.currency.isActive) throw new CompanyCurrencyError('CURRENCY_NOT_ENABLED');
    const rateDate = this.date(input.rateDate);
    const rate = new Prisma.Decimal(input.rate);

    return this.prisma.$transaction(async (tx) => {
      const previous = await tx.companyExchangeRate.findUnique({
        where: { companyId_currencyId_rateDate: { companyId: context.companyId, currencyId: input.currencyId, rateDate } },
        select: { rate: true, source: true },
      });
      const value = await tx.companyExchangeRate.upsert({
        where: { companyId_currencyId_rateDate: { companyId: context.companyId, currencyId: input.currencyId, rateDate } },
        update: { rate, source: input.source ?? null, updatedById: context.userId },
        create: { companyId: context.companyId, currencyId: input.currencyId, rateDate, rate, source: input.source ?? null, updatedById: context.userId },
        include: { companyCurrency: { include: { currency: true } }, updatedBy: { select: { id: true, displayName: true } } },
      });
      await appendAudit(tx, {
        data: {
          companyId: context.companyId,
          actorUserId: context.userId,
          action: 'EXCHANGE_RATE_UPSERTED',
          entityType: 'COMPANY_EXCHANGE_RATE',
          entityId: value.id.toString(),
          details: { currencyCode: setting.currency.code, rateDate: input.rateDate, rate: rate.toFixed(8), source: input.source ?? null, previousRate: previous?.rate.toFixed(8) ?? null, previousSource: previous?.source ?? null },
        },
      });
      return value;
    });
  }

  async resolveExchangeRate(context: ActorContext, currencyId: bigint, rateDate: string) {
    const company = await this.prisma.company.findUniqueOrThrow({ where: { id: context.companyId }, select: { baseCurrencyId: true } });
    if (currencyId === company.baseCurrencyId) return { rate: new Prisma.Decimal(1), rateDate: null, source: 'BASE_CURRENCY' };
    const setting = await this.prisma.companyCurrency.findFirst({
      where: {
        companyId: context.companyId,
        currencyId,
        currency: { OR: [{ scope: 'GLOBAL', ownerCompanyId: null }, { scope: 'COMPANY', ownerCompanyId: context.companyId }] },
      },
      include: { currency: true },
    });
    if (!setting?.isActive || !setting.currency.isActive) throw new CompanyCurrencyError('CURRENCY_NOT_ENABLED');
    const value = await this.prisma.companyExchangeRate.findFirst({
      where: { companyId: context.companyId, currencyId, rateDate: { lte: this.date(rateDate) } },
      orderBy: { rateDate: 'desc' },
    });
    if (!value) throw new CompanyCurrencyError('RATE_NOT_FOUND');
    return { rate: value.rate, rateDate: value.rateDate, source: value.source };
  }

  private date(value: string) {
    return new Date(`${value}T00:00:00.000Z`);
  }
}
