/**
 * ADR-150: builds a ZATCA UBL 2.1 invoice, credit note or debit note.
 * Element order follows the UBL 2.1 Invoice schema; codes and rules follow ZATCA's
 * XML Implementation Standard (vF, 19 May 2023).
 */
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { element, serializeCanonical, XML_DECLARATION, type XmlElement, type XmlNode } from "./xml-tree.js";
import type { BuyerIdScheme, SellerIdScheme, VatExemptionReasonCode } from "./zatca-identifiers.js";

export type ZatcaInvoiceKind = "STANDARD" | "SIMPLIFIED";
export type ZatcaDocumentType = "INVOICE" | "CREDIT_NOTE" | "DEBIT_NOTE";
export type ZatcaTaxCategory = "S" | "Z" | "E" | "O";

export type ZatcaAddress = {
  street: string;
  buildingNumber?: string | null;
  additionalNumber?: string | null;
  district?: string | null;
  city: string;
  postalCode?: string | null;
  countryCode: string;
};

export type ZatcaSeller = {
  name: string;
  vatNumber: string;
  otherId: { scheme: SellerIdScheme; value: string };
  address: ZatcaAddress;
};

export type ZatcaBuyer = {
  name: string;
  vatNumber?: string | null;
  otherId?: { scheme: BuyerIdScheme; value: string } | null;
  address?: ZatcaAddress | null;
};

export type ZatcaLineInput = {
  name: string;
  /** Decimal strings as the ledger keeps them (quantity 6 places, money 4). */
  quantity: string;
  unitPrice: string;
  discount: string;
  /** VAT percentage, e.g. "15.0000". */
  taxPercent: string;
  taxCategory: ZatcaTaxCategory;
  exemptionReasonCode?: VatExemptionReasonCode | null;
  exemptionReason?: string | null;
};

export type ZatcaInvoiceInput = {
  kind: ZatcaInvoiceKind;
  documentType: ZatcaDocumentType;
  number: string;
  uuid: string;
  /** YYYY-MM-DD */
  issueDate: string;
  /** HH:mm:ss (UTC) */
  issueTime: string;
  supplyDate?: string | null;
  currencyCode: string;
  /** Rate from the document currency to SAR. */
  exchangeRateToSar: string;
  seller: ZatcaSeller;
  buyer: ZatcaBuyer;
  lines: ZatcaLineInput[];
  /** UNTDID 4461 payment means code: 10 cash, 30 credit transfer, 48 card, 1 not defined. */
  paymentMeansCode: string;
  /** Credit and debit notes: the original invoice number (BT-25) and the reason (KSA-10). */
  billingReference?: string | null;
  noteReason?: string | null;
  icv: number;
  previousHash: string;
  /** Optional QR payload to embed (excluded from the hash). */
  qr?: string | null;
};

export type ZatcaAmounts = {
  lines: Array<{
    gross: Prisma.Decimal;
    discount: Prisma.Decimal;
    net: Prisma.Decimal;
    tax: Prisma.Decimal;
    total: Prisma.Decimal;
  }>;
  categories: Array<{
    category: ZatcaTaxCategory;
    percent: Prisma.Decimal;
    exemptionReasonCode: string | null;
    exemptionReason: string | null;
    taxable: Prisma.Decimal;
    tax: Prisma.Decimal;
  }>;
  lineExtension: Prisma.Decimal;
  taxExclusive: Prisma.Decimal;
  taxTotal: Prisma.Decimal;
  taxTotalSar: Prisma.Decimal;
  taxInclusive: Prisma.Decimal;
  payable: Prisma.Decimal;
};

export class ZatcaInvoiceError extends Error {
  constructor(public readonly reason: "INVALID_LINE" | "INVALID_TAX_CATEGORY" | "MISSING_BILLING_REFERENCE" | "MISSING_BUYER" | "INVALID_DATE") {
    super(reason);
  }
}

const decimal = (value: Prisma.Decimal.Value) => new Prisma.Decimal(value);
const round2 = (value: Prisma.Decimal) => value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
const amount = (value: Prisma.Decimal) => value.toFixed(2);
/** Trims trailing zeros of a fixed decimal without converting to a JavaScript number. */
const plain = (value: Prisma.Decimal) => {
  const fixed = value.toFixed();
  return fixed.includes(".") ? fixed.replace(/0+$/u, "").replace(/\.$/u, "") : fixed;
};

/** Line and document amounts at two decimals, rounded half-up (ZATCA chapter 10). */
export function computeZatcaAmounts(input: Pick<ZatcaInvoiceInput, "lines" | "exchangeRateToSar">): ZatcaAmounts {
  if (input.lines.length === 0) throw new ZatcaInvoiceError("INVALID_LINE");
  const lines = input.lines.map((line) => {
    const quantity = decimal(line.quantity);
    const unitPrice = decimal(line.unitPrice);
    const percent = decimal(line.taxPercent);
    if (!quantity.isFinite() || quantity.lte(0) || !unitPrice.isFinite() || unitPrice.lt(0) || !percent.isFinite() || percent.lt(0)) {
      throw new ZatcaInvoiceError("INVALID_LINE");
    }
    if (line.taxCategory === "S" ? percent.lte(0) : !percent.isZero()) throw new ZatcaInvoiceError("INVALID_TAX_CATEGORY");
    if (line.taxCategory !== "S" && !line.exemptionReasonCode) throw new ZatcaInvoiceError("INVALID_TAX_CATEGORY");
    const gross = round2(quantity.mul(unitPrice));
    const net = round2(quantity.mul(unitPrice).sub(decimal(line.discount)));
    if (net.lt(0)) throw new ZatcaInvoiceError("INVALID_LINE");
    const tax = round2(net.mul(percent).div(100));
    return { gross, discount: gross.sub(net), net, tax, total: net.add(tax) };
  });
  const categories: ZatcaAmounts["categories"] = [];
  input.lines.forEach((line, index) => {
    const percent = decimal(line.taxPercent);
    const key = (entry: ZatcaAmounts["categories"][number]) => entry.category === line.taxCategory
      && entry.percent.equals(percent) && entry.exemptionReasonCode === (line.exemptionReasonCode ?? null);
    let category = categories.find(key);
    if (!category) {
      category = {
        category: line.taxCategory,
        percent,
        exemptionReasonCode: line.exemptionReasonCode ?? null,
        exemptionReason: line.exemptionReason ?? null,
        taxable: decimal(0),
        tax: decimal(0),
      };
      categories.push(category);
    }
    category.taxable = category.taxable.add(lines[index]!.net);
  });
  for (const category of categories) category.tax = round2(category.taxable.mul(category.percent).div(100));
  const lineExtension = lines.reduce((sum, line) => sum.add(line.net), decimal(0));
  const taxTotal = categories.reduce((sum, category) => sum.add(category.tax), decimal(0));
  const rate = decimal(input.exchangeRateToSar);
  if (!rate.isFinite() || rate.lte(0)) throw new ZatcaInvoiceError("INVALID_LINE");
  return {
    lines,
    categories,
    lineExtension,
    taxExclusive: lineExtension,
    taxTotal,
    taxTotalSar: round2(taxTotal.mul(rate)),
    taxInclusive: lineExtension.add(taxTotal),
    payable: lineExtension.add(taxTotal),
  };
}

const NAMESPACES = {
  xmlns: "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
  "xmlns:cac": "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
  "xmlns:cbc": "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
  "xmlns:ext": "urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2",
};

const TYPE_CODES: Record<ZatcaDocumentType, string> = { INVOICE: "388", CREDIT_NOTE: "381", DEBIT_NOTE: "383" };

/** KSA-2: NNPNESB. Only the standard/simplified pair is used; the other flags stay 0 (ADR-150). */
export const invoiceSubtype = (kind: ZatcaInvoiceKind) => (kind === "STANDARD" ? "0100000" : "0200000");

const money = (name: string, value: Prisma.Decimal, currency: string) => element(name, amount(value), { currencyID: currency });
const optional = (name: string, value: string | null | undefined): XmlElement[] => (value ? [element(name, value)] : []);

const address = (value: ZatcaAddress) => element("cac:PostalAddress", [
  ...optional("cbc:StreetName", value.street),
  ...optional("cbc:BuildingNumber", value.buildingNumber),
  ...optional("cbc:PlotIdentification", value.additionalNumber),
  ...optional("cbc:CitySubdivisionName", value.district),
  ...optional("cbc:CityName", value.city),
  ...optional("cbc:PostalZone", value.postalCode),
  element("cac:Country", [element("cbc:IdentificationCode", value.countryCode)]),
]);

const taxScheme = () => element("cac:TaxScheme", [element("cbc:ID", "VAT")]);

const sellerParty = (seller: ZatcaSeller) => element("cac:AccountingSupplierParty", [element("cac:Party", [
  element("cac:PartyIdentification", [element("cbc:ID", seller.otherId.value, { schemeID: seller.otherId.scheme })]),
  address(seller.address),
  element("cac:PartyTaxScheme", [element("cbc:CompanyID", seller.vatNumber), taxScheme()]),
  element("cac:PartyLegalEntity", [element("cbc:RegistrationName", seller.name)]),
])]);

const buyerParty = (buyer: ZatcaBuyer) => {
  const children: XmlNode[] = [];
  if (!buyer.vatNumber && buyer.otherId) {
    children.push(element("cac:PartyIdentification", [element("cbc:ID", buyer.otherId.value, { schemeID: buyer.otherId.scheme })]));
  }
  if (buyer.address) children.push(address(buyer.address));
  if (buyer.vatNumber) children.push(element("cac:PartyTaxScheme", [element("cbc:CompanyID", buyer.vatNumber), taxScheme()]));
  else children.push(element("cac:PartyTaxScheme", [taxScheme()]));
  children.push(element("cac:PartyLegalEntity", [element("cbc:RegistrationName", buyer.name)]));
  return element("cac:AccountingCustomerParty", [element("cac:Party", children)]);
};

const taxCategory = (name: "cac:TaxCategory" | "cac:ClassifiedTaxCategory", category: ZatcaTaxCategory, percent: Prisma.Decimal, reasonCode?: string | null, reason?: string | null) => element(name, [
  element("cbc:ID", category),
  element("cbc:Percent", percent.toFixed(2)),
  ...(name === "cac:TaxCategory" && category !== "S" && reasonCode ? [element("cbc:TaxExemptionReasonCode", reasonCode)] : []),
  ...(name === "cac:TaxCategory" && category !== "S" && reason ? [element("cbc:TaxExemptionReason", reason)] : []),
  taxScheme(),
]);

const documentReference = (id: string, children: XmlNode[]) => element("cac:AdditionalDocumentReference", [element("cbc:ID", id), ...children]);
const attachment = (value: string) => element("cac:Attachment", [element("cbc:EmbeddedDocumentBinaryObject", value, { mimeCode: "text/plain" })]);

export type BuiltZatcaInvoice = {
  tree: XmlElement;
  amounts: ZatcaAmounts;
};

export function buildZatcaInvoice(input: ZatcaInvoiceInput): BuiltZatcaInvoice {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(input.issueDate) || !/^\d{2}:\d{2}:\d{2}$/u.test(input.issueTime)) {
    throw new ZatcaInvoiceError("INVALID_DATE");
  }
  const isNote = input.documentType !== "INVOICE";
  if (isNote && (!input.billingReference || !input.noteReason)) throw new ZatcaInvoiceError("MISSING_BILLING_REFERENCE");
  if (input.kind === "STANDARD" && (!input.buyer.address || (!input.buyer.vatNumber && !input.buyer.otherId))) {
    throw new ZatcaInvoiceError("MISSING_BUYER");
  }
  const amounts = computeZatcaAmounts(input);
  const currency = input.currencyCode;
  const lines = input.lines.map((line, index) => {
    const computed = amounts.lines[index]!;
    const hasDiscount = computed.discount.gt(0);
    const price = hasDiscount
      ? element("cac:Price", [
        money("cbc:PriceAmount", computed.net, currency),
        element("cbc:BaseQuantity", plain(decimal(line.quantity)), { unitCode: "PCE" }),
        element("cac:AllowanceCharge", [
          element("cbc:ChargeIndicator", "false"),
          element("cbc:AllowanceChargeReason", "discount"),
          money("cbc:Amount", computed.discount, currency),
          money("cbc:BaseAmount", computed.gross, currency),
        ]),
      ])
      : element("cac:Price", [element("cbc:PriceAmount", plain(decimal(line.unitPrice)), { currencyID: currency })]);
    return element("cac:InvoiceLine", [
      element("cbc:ID", String(index + 1)),
      element("cbc:InvoicedQuantity", plain(decimal(line.quantity)), { unitCode: "PCE" }),
      money("cbc:LineExtensionAmount", computed.net, currency),
      element("cac:TaxTotal", [money("cbc:TaxAmount", computed.tax, currency), money("cbc:RoundingAmount", computed.total, currency)]),
      element("cac:Item", [element("cbc:Name", line.name), taxCategory("cac:ClassifiedTaxCategory", line.taxCategory, decimal(line.taxPercent))]),
      price,
    ]);
  });

  const children: XmlNode[] = [
    element("cbc:ProfileID", "reporting:1.0"),
    element("cbc:ID", input.number),
    element("cbc:UUID", input.uuid),
    element("cbc:IssueDate", input.issueDate),
    element("cbc:IssueTime", input.issueTime),
    element("cbc:InvoiceTypeCode", TYPE_CODES[input.documentType], { name: invoiceSubtype(input.kind) }),
    element("cbc:DocumentCurrencyCode", currency),
    element("cbc:TaxCurrencyCode", "SAR"),
    ...(isNote ? [element("cac:BillingReference", [element("cac:InvoiceDocumentReference", [element("cbc:ID", input.billingReference!)])])] : []),
    documentReference("ICV", [element("cbc:UUID", String(input.icv))]),
    documentReference("PIH", [attachment(input.previousHash)]),
    ...(input.qr ? [documentReference("QR", [attachment(input.qr)])] : []),
    sellerParty(input.seller),
    buyerParty(input.buyer),
    ...(input.kind === "STANDARD" ? [element("cac:Delivery", [element("cbc:ActualDeliveryDate", input.supplyDate ?? input.issueDate)])] : []),
    element("cac:PaymentMeans", [
      element("cbc:PaymentMeansCode", input.paymentMeansCode),
      ...(isNote ? [element("cbc:InstructionNote", input.noteReason!)] : []),
    ]),
    element("cac:TaxTotal", [money("cbc:TaxAmount", amounts.taxTotalSar, "SAR")]),
    element("cac:TaxTotal", [
      money("cbc:TaxAmount", amounts.taxTotal, currency),
      ...amounts.categories.map((category) => element("cac:TaxSubtotal", [
        money("cbc:TaxableAmount", category.taxable, currency),
        money("cbc:TaxAmount", category.tax, currency),
        taxCategory("cac:TaxCategory", category.category, category.percent, category.exemptionReasonCode, category.exemptionReason),
      ])),
    ]),
    element("cac:LegalMonetaryTotal", [
      money("cbc:LineExtensionAmount", amounts.lineExtension, currency),
      money("cbc:TaxExclusiveAmount", amounts.taxExclusive, currency),
      money("cbc:TaxInclusiveAmount", amounts.taxInclusive, currency),
      money("cbc:AllowanceTotalAmount", decimal(0), currency),
      money("cbc:PrepaidAmount", decimal(0), currency),
      money("cbc:PayableAmount", amounts.payable, currency),
    ]),
    ...lines,
  ];
  return { tree: element("Invoice", children, NAMESPACES), amounts };
}

const HASH_EXCLUDED = (node: XmlElement) => node.name === "ext:UBLExtensions"
  || node.name === "cac:Signature"
  || (node.name === "cac:AdditionalDocumentReference" && node.children?.some((child) => typeof child !== "string" && child.name === "cbc:ID" && child.children?.[0] === "QR") === true);

/** Base64 SHA-256 of the canonical invoice without UBLExtensions, Signature and the QR reference. */
export function zatcaInvoiceHash(tree: XmlElement): string {
  return createHash("sha256").update(serializeCanonical(tree, HASH_EXCLUDED), "utf8").digest("base64");
}

/** The document as stored and transmitted: XML declaration + canonical body. */
export const zatcaInvoiceXml = (tree: XmlElement) => `${XML_DECLARATION}\n${serializeCanonical(tree)}`;
