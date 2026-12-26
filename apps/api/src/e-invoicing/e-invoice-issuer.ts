/**
 * ADR-150: issues the ZATCA e-invoice for a posted sales invoice or credit note, inside the
 * posting transaction. Locks the company's chain row, takes the next counter and the previous
 * hash, builds the XML, hash and QR, stores the document and advances the chain.
 * No network I/O here: reporting and clearance (phase 2) run after commit.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import {
  SalesEInvoiceRefusal,
  type SalesEInvoicePort,
  type SalesEInvoiceSource,
} from "../sales/sales-invoice-ports.js";
import type { EInvoicingReferencePort } from "./e-invoicing-ports.js";
import { issueZatcaDocument, ZatcaInvoiceError, type ZatcaBuyer, type ZatcaInvoiceKind, type ZatcaLineInput } from "./zatca/index.js";
import { ZATCA_INITIAL_PREVIOUS_HASH, type BuyerIdScheme, type SellerIdScheme, type VatExemptionReasonCode } from "./zatca/zatca-identifiers.js";

const ROUNDING_TOLERANCE = new Prisma.Decimal("0.01");

/** HH:mm:ss of an instant in the company's time zone. */
export function companyClockTime(instant: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(instant);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "00";
  return `${part("hour")}:${part("minute")}:${part("second")}`;
}

export class EInvoiceIssuer implements SalesEInvoicePort {
  constructor(
    private readonly references: EInvoicingReferencePort,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async assertReversibleInTransaction(tx: Prisma.TransactionClient, companyId: bigint, salesInvoiceId: bigint) {
    const issued = await tx.eInvoiceDocument.findFirst({ where: { companyId, salesInvoiceId }, select: { id: true } });
    if (issued) throw new SalesEInvoiceRefusal("EINVOICE_ISSUED_USE_CREDIT_NOTE");
  }

  async issueInTransaction(tx: Prisma.TransactionClient, source: SalesEInvoiceSource) {
    const settings = await tx.eInvoicingSettings.findUnique({ where: { companyId: source.companyId } });
    if (!settings?.isEnabled) return;
    const company = await this.references.company(tx, source.companyId);
    if (!company) throw new SalesEInvoiceRefusal("EINVOICE_SETTINGS_INCOMPLETE");
    if (company.baseCurrencyCode !== "SAR") throw new SalesEInvoiceRefusal("EINVOICE_CURRENCY_UNSUPPORTED");
    const currencyCode = await this.references.currencyCode(tx, source.currencyId);
    if (!currencyCode) throw new SalesEInvoiceRefusal("EINVOICE_CURRENCY_UNSUPPORTED");

    const kind = await this.kindFor(tx, source, settings.invoiceTypeMode);
    const buyer = await this.buyerFor(tx, source, kind);
    const lines = await this.linesFor(tx, source);

    // Lock order (ADR-150): after the posting engine's locks, one chain row per company.
    await tx.$executeRaw`INSERT IGNORE INTO e_invoice_chains (company_id, last_counter, last_hash, updated_at) VALUES (${source.companyId}, 0, NULL, CURRENT_TIMESTAMP(3))`;
    const chain = await tx.$queryRaw<Array<{ last_counter: number | bigint; last_hash: string | null }>>`
      SELECT last_counter, last_hash FROM e_invoice_chains WHERE company_id=${source.companyId} FOR UPDATE
    `;
    if (chain.length !== 1) throw new Error("E_INVOICE_CHAIN_MISSING");
    const counter = Number(chain[0]!.last_counter) + 1;
    const previousHash = chain[0]!.last_hash ?? ZATCA_INITIAL_PREVIOUS_HASH;
    const isNote = source.documentType === "SALES_CREDIT_NOTE";

    let issued;
    try {
      issued = issueZatcaDocument({
        kind,
        documentType: isNote ? "CREDIT_NOTE" : "INVOICE",
        number: source.documentNumber,
        uuid: randomUUID(),
        issueDate: source.documentDate,
        issueTime: companyClockTime(this.clock(), company.timezone),
        supplyDate: source.documentDate,
        currencyCode,
        exchangeRateToSar: currencyCode === "SAR" ? "1" : source.exchangeRate,
        seller: {
          name: settings.sellerName,
          vatNumber: settings.vatNumber,
          otherId: { scheme: settings.otherIdScheme as SellerIdScheme, value: settings.otherIdValue },
          address: {
            street: settings.street,
            buildingNumber: settings.buildingNumber,
            additionalNumber: settings.additionalNumber,
            district: settings.district,
            city: settings.city,
            postalCode: settings.postalCode,
            countryCode: "SA",
          },
        },
        buyer,
        lines,
        paymentMeansCode: source.channel === "POS" ? "10" : "30",
        billingReference: source.source?.documentNumber ?? null,
        noteReason: isNote ? (source.notes?.trim() || source.description) : null,
        icv: counter,
        previousHash,
      });
    } catch (error) {
      if (error instanceof ZatcaInvoiceError) {
        throw new SalesEInvoiceRefusal(error.reason === "MISSING_BUYER" ? "EINVOICE_BUYER_INCOMPLETE" : error.reason === "INVALID_TAX_CATEGORY" ? "EINVOICE_TAX_CATEGORY_MISSING" : "EINVOICE_SETTINGS_INCOMPLETE");
      }
      throw error;
    }

    // The QR and XML must not state amounts that differ from the ledger (ADR-150 §4).
    if (issued.amounts.payable.sub(source.total).abs().gt(ROUNDING_TOLERANCE)
      || issued.amounts.taxTotal.sub(source.taxTotal).abs().gt(ROUNDING_TOLERANCE)) {
      throw new SalesEInvoiceRefusal("EINVOICE_ROUNDING_MISMATCH");
    }

    const document = await tx.eInvoiceDocument.create({
      data: {
        companyId: source.companyId,
        salesInvoiceId: source.salesInvoiceId,
        accountingDocumentId: source.accountingDocumentId,
        documentNumber: source.documentNumber,
        counter,
        uuid: issued.uuid,
        invoiceKind: kind,
        typeCode: isNote ? "381" : "388",
        issueTimestamp: issued.timestamp,
        previousHash,
        invoiceHash: issued.invoiceHash,
        qr: issued.qr,
        xml: issued.xml,
        currencyCode,
        payableAmount: issued.amounts.payable,
        taxAmount: issued.amounts.taxTotal,
        createdById: source.actorUserId,
      },
      select: { id: true },
    });
    await tx.eInvoiceChain.update({
      where: { companyId: source.companyId },
      data: { lastCounter: counter, lastHash: issued.invoiceHash },
    });
    await appendAudit(tx, {
      data: {
        companyId: source.companyId,
        actorUserId: source.actorUserId,
        action: "E_INVOICE_ISSUED",
        entityType: "E_INVOICE_DOCUMENT",
        entityId: document.id.toString(),
        details: { salesInvoiceId: source.salesInvoiceId.toString(), counter, invoiceKind: kind, invoiceHash: issued.invoiceHash },
      },
    });
  }

  private async kindFor(tx: Prisma.TransactionClient, source: SalesEInvoiceSource, mode: "SIMPLIFIED_ONLY" | "BY_BUYER"): Promise<ZatcaInvoiceKind> {
    if (source.source) {
      // A note follows the kind of the invoice it corrects, when that invoice was issued electronically.
      const original = await tx.eInvoiceDocument.findFirst({
        where: { companyId: source.companyId, salesInvoiceId: source.source.salesInvoiceId },
        select: { invoiceKind: true },
      });
      if (original) return original.invoiceKind;
    }
    if (mode === "SIMPLIFIED_ONLY" || source.channel === "POS") return "SIMPLIFIED";
    const profile = await tx.eInvoiceBuyerProfile.findFirst({
      where: { companyId: source.companyId, customerId: source.customerId },
      select: { id: true },
    });
    return profile ? "STANDARD" : "SIMPLIFIED";
  }

  private async buyerFor(tx: Prisma.TransactionClient, source: SalesEInvoiceSource, kind: ZatcaInvoiceKind): Promise<ZatcaBuyer> {
    if (kind === "SIMPLIFIED") return { name: source.customerName };
    const profile = await tx.eInvoiceBuyerProfile.findFirst({ where: { companyId: source.companyId, customerId: source.customerId } });
    if (!profile || !profile.street || !profile.city) throw new SalesEInvoiceRefusal("EINVOICE_BUYER_INCOMPLETE");
    return {
      name: source.customerName,
      vatNumber: profile.vatNumber,
      otherId: profile.otherIdScheme && profile.otherIdValue ? { scheme: profile.otherIdScheme as BuyerIdScheme, value: profile.otherIdValue } : null,
      address: {
        street: profile.street,
        buildingNumber: profile.buildingNumber,
        additionalNumber: profile.additionalNumber,
        district: profile.district,
        city: profile.city,
        postalCode: profile.postalCode,
        countryCode: profile.countryCode,
      },
    };
  }

  private async linesFor(tx: Prisma.TransactionClient, source: SalesEInvoiceSource): Promise<ZatcaLineInput[]> {
    const zeroRateIds = [...new Set(source.lines
      .filter((line) => line.taxRateId !== null && new Prisma.Decimal(line.taxRatePercent).isZero())
      .map((line) => line.taxRateId!))];
    const categories = zeroRateIds.length
      ? await tx.eInvoiceTaxCategory.findMany({ where: { companyId: source.companyId, taxRateId: { in: zeroRateIds } } })
      : [];
    return source.lines.map((line) => {
      if (line.taxRateId === null) throw new SalesEInvoiceRefusal("EINVOICE_TAX_CATEGORY_MISSING");
      const base = { name: line.description, quantity: line.quantity, unitPrice: line.unitPrice, discount: line.discountAmount, taxPercent: line.taxRatePercent };
      if (!new Prisma.Decimal(line.taxRatePercent).isZero()) return { ...base, taxCategory: "S" as const };
      const category = categories.find((entry) => entry.taxRateId === line.taxRateId);
      if (!category) throw new SalesEInvoiceRefusal("EINVOICE_TAX_CATEGORY_MISSING");
      return {
        ...base,
        taxCategory: category.category,
        exemptionReasonCode: category.exemptionReasonCode as VatExemptionReasonCode,
        exemptionReason: category.exemptionReason,
      };
    });
  }
}
