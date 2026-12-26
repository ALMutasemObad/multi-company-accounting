import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { XMLParser } from "fast-xml-parser";
import { describe, expect, it } from "vitest";
import { decodeZatcaQr, encodeZatcaQr, ZatcaQrError } from "../src/e-invoicing/zatca/tlv-qr.js";
import { buildZatcaInvoice, computeZatcaAmounts, ZatcaInvoiceError, zatcaInvoiceHash, type ZatcaIssueInput } from "../src/e-invoicing/zatca/index.js";
import { issueZatcaDocument } from "../src/e-invoicing/zatca/issue-zatca-document.js";
import { element, serializeCanonical, XmlSerializationError } from "../src/e-invoicing/zatca/xml-tree.js";
import { isBuildingNumber, isSaudiPostalCode, isSaudiVatNumber, ZATCA_INITIAL_PREVIOUS_HASH } from "../src/e-invoicing/zatca/zatca-identifiers.js";

const seller = {
  name: "شركة الاختبار للتجارة",
  vatNumber: "399999999900003",
  otherId: { scheme: "CRN" as const, value: "1010010000" },
  address: { street: "طريق الملك فهد", buildingNumber: "1234", district: "العليا", city: "الرياض", postalCode: "12211", countryCode: "SA" },
};

const simplified = (overrides: Partial<ZatcaIssueInput> = {}): ZatcaIssueInput => ({
  kind: "SIMPLIFIED",
  documentType: "INVOICE",
  number: "SI-2026-0001",
  uuid: "3cf5ee18-ee25-44ea-a444-2c37ba7f28be",
  issueDate: "2026-12-26",
  issueTime: "12:30:00",
  currencyCode: "SAR",
  exchangeRateToSar: "1",
  seller,
  buyer: { name: "عميل نقدي" },
  lines: [
    { name: "كتاب", quantity: "2.000000", unitPrice: "50.0000", discount: "0.0000", taxPercent: "15.0000", taxCategory: "S" },
    { name: "دفتر & قلم <مجموعة>", quantity: "3.000000", unitPrice: "3.3300", discount: "1.0000", taxPercent: "15.0000", taxCategory: "S" },
  ],
  paymentMeansCode: "10",
  icv: 1,
  previousHash: ZATCA_INITIAL_PREVIOUS_HASH,
  ...overrides,
});

describe("ZATCA identifiers", () => {
  it("accepts the documented VAT number shape only", () => {
    expect(isSaudiVatNumber("399999999900003")).toBe(true);
    expect(isSaudiVatNumber("399999999900004")).toBe(false);
    expect(isSaudiVatNumber("29999999990000")).toBe(false);
    expect(isBuildingNumber("1234")).toBe(true);
    expect(isBuildingNumber("123")).toBe(false);
    expect(isSaudiPostalCode("12211")).toBe(true);
    expect(isSaudiPostalCode("1221")).toBe(false);
  });

  it("keeps the documented initial previous-invoice hash", () => {
    const hexOfZero = createHash("sha256").update("0").digest("hex");
    expect(Buffer.from(hexOfZero).toString("base64")).toBe(ZATCA_INITIAL_PREVIOUS_HASH);
  });
});

describe("ZATCA QR (TLV)", () => {
  it("encodes tags 1-5 as tag, length, UTF-8 value in Base64", () => {
    const qr = encodeZatcaQr({ sellerName: "Bobs Records", vatNumber: "310122393500003", timestamp: "2022-04-25T15:30:00Z", totalWithVat: "1000.00", vatTotal: "150.00" });
    // The worked example in ZATCA's QR guidance.
    expect(qr).toBe("AQxCb2JzIFJlY29yZHMCDzMxMDEyMjM5MzUwMDAwMwMUMjAyMi0wNC0yNVQxNTozMDowMFoEBzEwMDAuMDAFBjE1MC4wMA==");
    const fields = decodeZatcaQr(qr);
    expect([...fields.keys()]).toEqual([1, 2, 3, 4, 5]);
    expect(fields.get(1)!.toString("utf8")).toBe("Bobs Records");
  });

  it("counts Arabic names in bytes, not characters", () => {
    const fields = decodeZatcaQr(encodeZatcaQr({ sellerName: "شركة", vatNumber: "399999999900003", timestamp: "2026-12-26T12:30:00", totalWithVat: "1.15", vatTotal: "0.15" }));
    expect(fields.get(1)!.length).toBe(8);
    expect(fields.get(1)!.toString("utf8")).toBe("شركة");
  });

  it("refuses an over-long field or payload", () => {
    expect(() => encodeZatcaQr({ sellerName: "x".repeat(256), vatNumber: "1", timestamp: "t", totalWithVat: "1", vatTotal: "1" })).toThrow(ZatcaQrError);
    expect(() => encodeZatcaQr({ sellerName: "x".repeat(255), vatNumber: "x".repeat(255), timestamp: "t".repeat(30), totalWithVat: "1", vatTotal: "1" })).toThrow(ZatcaQrError);
  });
});

describe("canonical XML serializer", () => {
  it("sorts namespace declarations then attributes, escapes per C14N and writes empty elements as pairs", () => {
    const xml = serializeCanonical(element("Invoice", [element("cbc:Note", "a & b < c > d\r\n"), element("cbc:Empty")], { b: "\"1\"\n", "xmlns:cbc": "urn:b", xmlns: "urn:a", a: "x" }));
    expect(xml).toBe('<Invoice xmlns="urn:a" xmlns:cbc="urn:b" a="x" b="&quot;1&quot;&#xA;"><cbc:Note>a &amp; b &lt; c &gt; d\n</cbc:Note><cbc:Empty></cbc:Empty></Invoice>');
  });

  it("refuses control characters XML cannot carry", () => {
    expect(() => serializeCanonical(element("a", "x\u0001"))).toThrow(XmlSerializationError);
  });
});

describe("ZATCA amounts", () => {
  it("rounds lines and VAT categories half-up to two decimals", () => {
    const amounts = computeZatcaAmounts(simplified());
    expect(amounts.lines.map((line) => line.net.toFixed(2))).toEqual(["100.00", "8.99"]);
    expect(amounts.lines[1]!.discount.toFixed(2)).toBe("1.00");
    expect(amounts.categories).toHaveLength(1);
    expect(amounts.taxTotal.toFixed(2)).toBe("16.35");
    expect(amounts.payable.toFixed(2)).toBe("125.34");
  });

  it("needs an exemption reason for zero-rated, exempt and out-of-scope lines", () => {
    const line = { name: "x", quantity: "1", unitPrice: "10", discount: "0", taxPercent: "0", taxCategory: "Z" as const };
    expect(() => computeZatcaAmounts({ exchangeRateToSar: "1", lines: [line] })).toThrow(ZatcaInvoiceError);
    const amounts = computeZatcaAmounts({ exchangeRateToSar: "1", lines: [{ ...line, exemptionReasonCode: "VATEX-SA-32" }] });
    expect(amounts.taxTotal.toFixed(2)).toBe("0.00");
    expect(() => computeZatcaAmounts({ exchangeRateToSar: "1", lines: [{ ...line, taxCategory: "S" }] })).toThrow(ZatcaInvoiceError);
  });

  it("reports VAT in SAR for a foreign-currency document", () => {
    const amounts = computeZatcaAmounts({ exchangeRateToSar: "3.75", lines: [{ name: "x", quantity: "1", unitPrice: "100", discount: "0", taxPercent: "15", taxCategory: "S" }] });
    expect(amounts.taxTotal.toFixed(2)).toBe("15.00");
    expect(amounts.taxTotalSar.toFixed(2)).toBe("56.25");
  });
});

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@" });

describe("ZATCA UBL document", () => {
  it("builds a simplified invoice with the codes, chain references and QR", () => {
    const issued = issueZatcaDocument(simplified());
    expect(issued.xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"')).toBe(true);
    const invoice = parser.parse(issued.xml).Invoice;
    expect(invoice["cbc:ProfileID"]).toBe("reporting:1.0");
    expect(invoice["cbc:InvoiceTypeCode"]).toEqual({ "#text": 388, "@name": "0200000" });
    const references = invoice["cac:AdditionalDocumentReference"];
    expect(references.map((reference: { "cbc:ID": string }) => reference["cbc:ID"])).toEqual(["ICV", "PIH", "QR"]);
    expect(references[1]["cac:Attachment"]["cbc:EmbeddedDocumentBinaryObject"]["#text"]).toBe(ZATCA_INITIAL_PREVIOUS_HASH);
    expect(invoice["cac:LegalMonetaryTotal"]["cbc:PayableAmount"]["#text"]).toBe(125.34);
    expect(invoice["cac:TaxTotal"][0]["cbc:TaxAmount"]).toEqual({ "#text": 16.35, "@currencyID": "SAR" });
    expect(invoice["cac:Delivery"]).toBeUndefined();
    const qr = decodeZatcaQr(issued.qr);
    expect(qr.get(2)!.toString()).toBe("399999999900003");
    expect(qr.get(3)!.toString()).toBe("2026-12-26T12:30:00");
    expect(qr.get(4)!.toString()).toBe("125.34");
    expect(qr.get(5)!.toString()).toBe("16.35");
  });

  it("hashes the canonical document without the QR reference, so adding the QR keeps the hash", () => {
    const issued = issueZatcaDocument(simplified());
    const withoutQr = buildZatcaInvoice(simplified());
    expect(zatcaInvoiceHash(withoutQr.tree)).toBe(issued.invoiceHash);
    expect(issued.invoiceHash).toMatch(/^[A-Za-z0-9+/]{43}=$/u);
    // A change to any covered value changes the hash.
    expect(issueZatcaDocument(simplified({ icv: 2 })).invoiceHash).not.toBe(issued.invoiceHash);
  });

  it("builds a standard credit note with the buyer, billing reference and reason", () => {
    const issued = issueZatcaDocument(simplified({
      kind: "STANDARD",
      documentType: "CREDIT_NOTE",
      number: "SCN-2026-0001",
      buyer: { name: "شركة المشتري", vatNumber: "300000000000003", address: { street: "شارع العليا", buildingNumber: "4321", district: "الملز", city: "الرياض", postalCode: "12345", countryCode: "SA" } },
      billingReference: "SI-2026-0001",
      noteReason: "إرجاع بضاعة",
      paymentMeansCode: "30",
    }));
    const invoice = parser.parse(issued.xml).Invoice;
    expect(invoice["cbc:InvoiceTypeCode"]).toEqual({ "#text": 381, "@name": "0100000" });
    expect(invoice["cac:BillingReference"]["cac:InvoiceDocumentReference"]["cbc:ID"]).toBe("SI-2026-0001");
    expect(invoice["cac:PaymentMeans"]["cbc:InstructionNote"]).toBe("إرجاع بضاعة");
    expect(invoice["cac:Delivery"]["cbc:ActualDeliveryDate"]).toBe("2026-12-26");
    expect(invoice["cac:AccountingCustomerParty"]["cac:Party"]["cac:PartyTaxScheme"]["cbc:CompanyID"]).toBe(300000000000003);
  });

  it("refuses a note without a reference or reason, and a standard invoice without buyer details", () => {
    expect(() => buildZatcaInvoice(simplified({ documentType: "CREDIT_NOTE" }))).toThrow(ZatcaInvoiceError);
    expect(() => buildZatcaInvoice(simplified({ kind: "STANDARD" }))).toThrow(ZatcaInvoiceError);
  });

  const xmllint = (() => {
    try { execFileSync("xmllint", ["--version"], { stdio: "ignore" }); return true; } catch { return false; }
  })();

  it.skipIf(!xmllint)("matches an independent C14N 1.1 canonicalization (xmllint)", () => {
    const issued = issueZatcaDocument(simplified());
    const directory = mkdtempSync(join(tmpdir(), "zatca-c14n-"));
    const file = join(directory, "invoice.xml");
    // Drop the QR reference the way ZATCA's transform does, then let libxml2 canonicalize.
    writeFileSync(file, issued.xml.replace(/<cac:AdditionalDocumentReference><cbc:ID>QR<\/cbc:ID>.*?<\/cac:AdditionalDocumentReference>/u, ""));
    const canonical = execFileSync("xmllint", ["--c14n11", file]);
    expect(createHash("sha256").update(canonical).digest("base64")).toBe(issued.invoiceHash);
  });
});
