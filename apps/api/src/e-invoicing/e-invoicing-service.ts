/**
 * ADR-150: company e-invoicing settings, buyer profiles for standard invoices, zero-rate tax
 * categories, and read access to issued e-invoices. Owns the e_invoice* tables.
 */
import { Prisma, type PrismaClient, type EInvoiceBuyerProfile, type EInvoiceDocument, type EInvoicingSettings, type EInvoiceTaxCategory } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { EInvoicingError, type EInvoicingReferencePort } from "./e-invoicing-ports.js";
import {
  BUYER_ID_SCHEMES,
  isAlphanumericIdentifier,
  isBuildingNumber,
  isSaudiPostalCode,
  isSaudiVatNumber,
  isVatExemptionReason,
  SELLER_ID_SCHEMES,
  VAT_EXEMPTION_REASONS,
} from "./zatca/zatca-identifiers.js";
import { decodeZatcaQr } from "./zatca/tlv-qr.js";

export type EInvoicingSettingsInput = {
  version?: number | undefined;
  isEnabled: boolean;
  invoiceTypeMode: "SIMPLIFIED_ONLY" | "BY_BUYER";
  sellerName: string;
  vatNumber: string;
  otherIdScheme: string;
  otherIdValue: string;
  street: string;
  buildingNumber: string;
  additionalNumber?: string | null | undefined;
  district: string;
  city: string;
  postalCode: string;
};

export type EInvoiceBuyerProfileInput = {
  version?: number | undefined;
  vatNumber?: string | null | undefined;
  otherIdScheme?: string | null | undefined;
  otherIdValue?: string | null | undefined;
  street: string;
  buildingNumber?: string | null | undefined;
  additionalNumber?: string | null | undefined;
  district?: string | null | undefined;
  city: string;
  postalCode?: string | null | undefined;
  countryCode: string;
};

export type EInvoiceTaxCategoryInput = {
  version?: number | undefined;
  category: "Z" | "E" | "O";
  exemptionReasonCode: string;
  exemptionReason: string;
};

const trimmed = (value: string | null | undefined) => {
  const text = value?.trim();
  return text ? text : null;
};
const required = (value: string, maximum: number) => {
  const text = value.trim();
  if (!text || text.length > maximum) throw new EInvoicingError("INVALID_ADDRESS");
  return text;
};

export class EInvoicingService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly references: EInvoicingReferencePort,
  ) {}

  static settingsJson(settings: EInvoicingSettings) {
    return {
      isEnabled: settings.isEnabled,
      invoiceTypeMode: settings.invoiceTypeMode,
      sellerName: settings.sellerName,
      vatNumber: settings.vatNumber,
      otherIdScheme: settings.otherIdScheme,
      otherIdValue: settings.otherIdValue,
      street: settings.street,
      buildingNumber: settings.buildingNumber,
      additionalNumber: settings.additionalNumber,
      district: settings.district,
      city: settings.city,
      postalCode: settings.postalCode,
      environment: settings.environment,
      enabledAt: settings.enabledAt?.toISOString() ?? null,
      version: settings.version,
      updatedAt: settings.updatedAt.toISOString(),
    };
  }

  static buyerProfileJson(profile: EInvoiceBuyerProfile) {
    return {
      customerId: profile.customerId.toString(),
      vatNumber: profile.vatNumber,
      otherIdScheme: profile.otherIdScheme,
      otherIdValue: profile.otherIdValue,
      street: profile.street,
      buildingNumber: profile.buildingNumber,
      additionalNumber: profile.additionalNumber,
      district: profile.district,
      city: profile.city,
      postalCode: profile.postalCode,
      countryCode: profile.countryCode,
      version: profile.version,
    };
  }

  static documentJson(document: EInvoiceDocument) {
    return {
      id: document.id.toString(),
      salesInvoiceId: document.salesInvoiceId.toString(),
      documentNumber: document.documentNumber,
      counter: document.counter,
      uuid: document.uuid,
      invoiceKind: document.invoiceKind,
      typeCode: document.typeCode,
      issueTimestamp: document.issueTimestamp,
      previousHash: document.previousHash,
      invoiceHash: document.invoiceHash,
      currencyCode: document.currencyCode,
      payableAmount: document.payableAmount.toFixed(2),
      taxAmount: document.taxAmount.toFixed(2),
      submissionStatus: document.submissionStatus,
      createdAt: document.createdAt.toISOString(),
    };
  }

  async getSettings(context: ActorContext) {
    const [settings, company, chain, missing] = await Promise.all([
      this.prisma.eInvoicingSettings.findUnique({ where: { companyId: context.companyId } }),
      this.references.company(this.prisma, context.companyId),
      this.prisma.eInvoiceChain.findUnique({ where: { companyId: context.companyId } }),
      this.zeroRatesWithoutCategory(this.prisma, context.companyId),
    ]);
    return {
      settings: settings ? EInvoicingService.settingsJson(settings) : null,
      readiness: {
        baseCurrencyCode: company?.baseCurrencyCode ?? null,
        currencySupported: company?.baseCurrencyCode === "SAR",
        zeroRateTaxRatesWithoutCategory: missing.map((rate) => ({ id: rate.id.toString(), code: rate.code, nameAr: rate.nameAr })),
      },
      chain: { lastCounter: chain?.lastCounter ?? 0 },
    };
  }

  async saveSettings(context: ActorContext, input: EInvoicingSettingsInput) {
    const sellerName = trimmed(input.sellerName);
    if (!sellerName || sellerName.length > 200) throw new EInvoicingError("INVALID_ADDRESS");
    if (!isSaudiVatNumber(input.vatNumber)) throw new EInvoicingError("INVALID_VAT_NUMBER");
    if (!(SELLER_ID_SCHEMES as readonly string[]).includes(input.otherIdScheme) || !isAlphanumericIdentifier(input.otherIdValue)) {
      throw new EInvoicingError("INVALID_IDENTIFIER");
    }
    if (!isBuildingNumber(input.buildingNumber)) throw new EInvoicingError("INVALID_BUILDING_NUMBER");
    if (!isSaudiPostalCode(input.postalCode)) throw new EInvoicingError("INVALID_POSTAL_CODE");
    const additionalNumber = trimmed(input.additionalNumber);
    if (additionalNumber && !/^[0-9]{4}$/u.test(additionalNumber)) throw new EInvoicingError("INVALID_ADDRESS");
    const data = {
      isEnabled: input.isEnabled,
      invoiceTypeMode: input.invoiceTypeMode,
      sellerName,
      vatNumber: input.vatNumber,
      otherIdScheme: input.otherIdScheme,
      otherIdValue: input.otherIdValue,
      street: required(input.street, 200),
      buildingNumber: input.buildingNumber,
      additionalNumber,
      district: required(input.district, 120),
      city: required(input.city, 120),
      postalCode: input.postalCode,
    };
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.eInvoicingSettings.findUnique({ where: { companyId: context.companyId } });
      if (input.isEnabled) {
        const company = await this.references.company(tx, context.companyId);
        if (company?.baseCurrencyCode !== "SAR") throw new EInvoicingError("CURRENCY_UNSUPPORTED");
      }
      let saved: EInvoicingSettings;
      if (!current) {
        if (input.version !== undefined && input.version !== 0) throw new EInvoicingError("VERSION_CONFLICT");
        saved = await tx.eInvoicingSettings.create({
          data: { companyId: context.companyId, ...data, enabledAt: input.isEnabled ? new Date() : null },
        });
      } else {
        if (input.version !== current.version) throw new EInvoicingError("VERSION_CONFLICT");
        const changed = await tx.eInvoicingSettings.updateMany({
          where: { companyId: context.companyId, version: current.version },
          data: {
            ...data,
            enabledAt: input.isEnabled ? (current.enabledAt ?? new Date()) : current.enabledAt,
            version: { increment: 1 },
          },
        });
        if (changed.count !== 1) throw new EInvoicingError("VERSION_CONFLICT");
        saved = await tx.eInvoicingSettings.findUniqueOrThrow({ where: { companyId: context.companyId } });
      }
      await appendAudit(tx, {
        data: {
          companyId: context.companyId,
          actorUserId: context.userId,
          action: "E_INVOICING_SETTINGS_SAVED",
          entityType: "E_INVOICING_SETTINGS",
          entityId: context.companyId.toString(),
          details: { isEnabled: saved.isEnabled, invoiceTypeMode: saved.invoiceTypeMode, wasEnabled: current?.isEnabled ?? false },
        },
      });
      return EInvoicingService.settingsJson(saved);
    });
  }

  async getBuyerProfile(context: ActorContext, customerId: bigint) {
    const customer = await this.references.customer(this.prisma, context.companyId, customerId);
    if (!customer) throw new EInvoicingError("NOT_FOUND");
    const profile = await this.prisma.eInvoiceBuyerProfile.findFirst({ where: { companyId: context.companyId, customerId } });
    return { customer: { id: customer.id.toString(), code: customer.code, nameAr: customer.nameAr }, profile: profile ? EInvoicingService.buyerProfileJson(profile) : null };
  }

  async saveBuyerProfile(context: ActorContext, customerId: bigint, input: EInvoiceBuyerProfileInput) {
    const vatNumber = trimmed(input.vatNumber);
    const otherIdScheme = trimmed(input.otherIdScheme);
    const otherIdValue = trimmed(input.otherIdValue);
    if (vatNumber && !isSaudiVatNumber(vatNumber)) throw new EInvoicingError("INVALID_VAT_NUMBER");
    if (!vatNumber && (!otherIdScheme || !otherIdValue)) throw new EInvoicingError("INVALID_IDENTIFIER");
    if (otherIdScheme && (!(BUYER_ID_SCHEMES as readonly string[]).includes(otherIdScheme) || !otherIdValue || !isAlphanumericIdentifier(otherIdValue))) {
      throw new EInvoicingError("INVALID_IDENTIFIER");
    }
    if (!/^[A-Z]{2}$/u.test(input.countryCode)) throw new EInvoicingError("INVALID_ADDRESS");
    const isSaudi = input.countryCode === "SA";
    const buildingNumber = trimmed(input.buildingNumber);
    const postalCode = trimmed(input.postalCode);
    const district = trimmed(input.district);
    // BR-KSA-63: a Saudi buyer address carries the building number, postal code and district.
    if (isSaudi && (!buildingNumber || !isBuildingNumber(buildingNumber))) throw new EInvoicingError("INVALID_BUILDING_NUMBER");
    if (isSaudi && (!postalCode || !isSaudiPostalCode(postalCode))) throw new EInvoicingError("INVALID_POSTAL_CODE");
    if (isSaudi && !district) throw new EInvoicingError("INVALID_ADDRESS");
    const data = {
      vatNumber,
      otherIdScheme: vatNumber ? null : otherIdScheme,
      otherIdValue: vatNumber ? null : otherIdValue,
      street: required(input.street, 200),
      buildingNumber,
      additionalNumber: trimmed(input.additionalNumber),
      district: district && district.length <= 120 ? district : null,
      city: required(input.city, 120),
      postalCode: postalCode && postalCode.length <= 10 ? postalCode : null,
      countryCode: input.countryCode,
    };
    return this.prisma.$transaction(async (tx) => {
      const customer = await this.references.customer(tx, context.companyId, customerId);
      if (!customer) throw new EInvoicingError("INVALID_CUSTOMER");
      const current = await tx.eInvoiceBuyerProfile.findFirst({ where: { companyId: context.companyId, customerId } });
      let saved: EInvoiceBuyerProfile;
      if (!current) {
        saved = await tx.eInvoiceBuyerProfile.create({ data: { companyId: context.companyId, customerId, ...data } });
      } else {
        if (input.version !== current.version) throw new EInvoicingError("VERSION_CONFLICT");
        const changed = await tx.eInvoiceBuyerProfile.updateMany({
          where: { id: current.id, companyId: context.companyId, version: current.version },
          data: { ...data, version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new EInvoicingError("VERSION_CONFLICT");
        saved = await tx.eInvoiceBuyerProfile.findFirstOrThrow({ where: { id: current.id, companyId: context.companyId } });
      }
      await appendAudit(tx, {
        data: {
          companyId: context.companyId,
          actorUserId: context.userId,
          action: "E_INVOICE_BUYER_PROFILE_SAVED",
          entityType: "CUSTOMER",
          entityId: customerId.toString(),
          details: { hasVatNumber: Boolean(vatNumber), countryCode: input.countryCode },
        },
      });
      return EInvoicingService.buyerProfileJson(saved);
    });
  }

  async listTaxCategories(context: ActorContext) {
    const [rates, categories] = await Promise.all([
      this.references.taxRates(this.prisma, context.companyId),
      this.prisma.eInvoiceTaxCategory.findMany({ where: { companyId: context.companyId } }),
    ]);
    return {
      reasons: Object.entries(VAT_EXEMPTION_REASONS).map(([code, category]) => ({ code, category })),
      items: rates.filter((rate) => rate.rate.isZero()).map((rate) => {
        const category = categories.find((entry) => entry.taxRateId === rate.id);
        return {
          taxRate: { id: rate.id.toString(), code: rate.code, nameAr: rate.nameAr, rate: rate.rate.toFixed(4), isActive: rate.isActive },
          category: category ? EInvoicingService.taxCategoryJson(category) : null,
        };
      }),
    };
  }

  static taxCategoryJson(category: EInvoiceTaxCategory) {
    return {
      category: category.category,
      exemptionReasonCode: category.exemptionReasonCode,
      exemptionReason: category.exemptionReason,
      version: category.version,
    };
  }

  async saveTaxCategory(context: ActorContext, taxRateId: bigint, input: EInvoiceTaxCategoryInput) {
    if (!isVatExemptionReason(input.exemptionReasonCode) || VAT_EXEMPTION_REASONS[input.exemptionReasonCode] !== input.category) {
      throw new EInvoicingError("INVALID_EXEMPTION_REASON");
    }
    const exemptionReason = input.exemptionReason.trim();
    if (!exemptionReason || exemptionReason.length > 300) throw new EInvoicingError("INVALID_EXEMPTION_REASON");
    return this.prisma.$transaction(async (tx) => {
      const rate = (await this.references.taxRates(tx, context.companyId)).find((entry) => entry.id === taxRateId);
      if (!rate || !rate.rate.isZero()) throw new EInvoicingError("INVALID_TAX_RATE");
      const current = await tx.eInvoiceTaxCategory.findFirst({ where: { companyId: context.companyId, taxRateId } });
      const data = { category: input.category, exemptionReasonCode: input.exemptionReasonCode, exemptionReason };
      let saved: EInvoiceTaxCategory;
      if (!current) {
        saved = await tx.eInvoiceTaxCategory.create({ data: { companyId: context.companyId, taxRateId, ...data } });
      } else {
        if (input.version !== current.version) throw new EInvoicingError("VERSION_CONFLICT");
        const changed = await tx.eInvoiceTaxCategory.updateMany({
          where: { id: current.id, companyId: context.companyId, version: current.version },
          data: { ...data, version: { increment: 1 } },
        });
        if (changed.count !== 1) throw new EInvoicingError("VERSION_CONFLICT");
        saved = await tx.eInvoiceTaxCategory.findFirstOrThrow({ where: { id: current.id, companyId: context.companyId } });
      }
      await appendAudit(tx, {
        data: {
          companyId: context.companyId,
          actorUserId: context.userId,
          action: "E_INVOICE_TAX_CATEGORY_SAVED",
          entityType: "TAX_RATE",
          entityId: taxRateId.toString(),
          details: { category: input.category, exemptionReasonCode: input.exemptionReasonCode },
        },
      });
      return EInvoicingService.taxCategoryJson(saved);
    });
  }

  async listDocuments(context: ActorContext, input: { page: number; pageSize: number }) {
    const where = { companyId: context.companyId };
    const [items, total] = await Promise.all([
      this.prisma.eInvoiceDocument.findMany({
        where,
        orderBy: { counter: "desc" },
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
        omit: { xml: true, qr: true },
      }),
      this.prisma.eInvoiceDocument.count({ where }),
    ]);
    return {
      items: items.map((document) => EInvoicingService.documentJson({ ...document, xml: "", qr: "" })),
      page: input.page,
      pageSize: input.pageSize,
      total,
    };
  }

  async forSalesInvoice(context: ActorContext, salesInvoiceId: bigint) {
    const document = await this.prisma.eInvoiceDocument.findFirst({ where: { companyId: context.companyId, salesInvoiceId } });
    if (!document) throw new EInvoicingError("NOT_FOUND");
    const qr = decodeZatcaQr(document.qr);
    return {
      ...EInvoicingService.documentJson(document),
      qr: document.qr,
      sellerName: qr.get(1)?.toString("utf8") ?? null,
      sellerVatNumber: qr.get(2)?.toString("utf8") ?? null,
    };
  }

  async xmlForSalesInvoice(context: ActorContext, salesInvoiceId: bigint) {
    const document = await this.prisma.eInvoiceDocument.findFirst({
      where: { companyId: context.companyId, salesInvoiceId },
      select: { xml: true, documentNumber: true, uuid: true },
    });
    if (!document) throw new EInvoicingError("NOT_FOUND");
    return { xml: document.xml, filename: `${document.documentNumber.replace(/[^A-Za-z0-9_-]/gu, "_")}-${document.uuid}.xml` };
  }

  private async zeroRatesWithoutCategory(client: Prisma.TransactionClient, companyId: bigint) {
    const [rates, categories] = await Promise.all([
      this.references.taxRates(client, companyId),
      client.eInvoiceTaxCategory.findMany({ where: { companyId }, select: { taxRateId: true } }),
    ]);
    const mapped = new Set(categories.map((entry) => entry.taxRateId));
    return rates.filter((rate) => rate.isActive && rate.rate.isZero() && !mapped.has(rate.id));
  }
}
