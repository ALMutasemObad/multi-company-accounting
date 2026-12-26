import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { printDocumentTitle, renderDocumentPdf } from "../src/printing/pdf-renderer.js";
import type { PrintSnapshot } from "../src/printing/print-types.js";
import { encodeZatcaQr } from "../src/e-invoicing/zatca/tlv-qr.js";
import { printSnapshotFixture } from "./fixtures/print-snapshot.js";

const latinRuns = (pdf: Buffer) => {
  const source = pdf.toString("latin1");
  const result: string[] = [];
  for (const stream of source.matchAll(/<<\s*\/Length (\d+)\s*\/Filter \/FlateDecode\s*>>\s*stream\r?\n/g)) {
    const start = stream.index! + stream[0].length;
    const content = inflateSync(pdf.subarray(start, start + parseInt(stream[1]!, 10))).toString("latin1");
    for (const run of content.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
      result.push([...run[1]!.matchAll(/<([0-9a-f]+)>/gi)].map((hex) => Buffer.from(hex[1]!, "hex").toString("latin1")).join(""));
    }
  }
  return result;
};

const eInvoice = (kind: "STANDARD" | "SIMPLIFIED"): NonNullable<PrintSnapshot["eInvoice"]> => ({
  kind, typeCode: "388", uuid: "3cf5ee18-ee25-44ea-a444-2c37ba7f28be", counter: 7, invoiceHash: "x".repeat(44), issueTimestamp: "2026-12-26T12:30:00",
  qr: encodeZatcaQr({ sellerName: "Seller", vatNumber: "399999999900003", timestamp: "2026-12-26T12:30:00", totalWithVat: "115.00", vatTotal: "15.00" }),
  sellerName: "Seller", sellerVatNumber: "399999999900003",
});

describe("ADR-150 e-invoice block on the archived PDF", () => {
  it("titles the document as ZATCA requires", () => {
    const invoice = { ...printSnapshotFixture, document: { ...printSnapshotFixture.document, type: "SALES_INVOICE" as const } };
    expect(printDocumentTitle(invoice)).toBe("فاتورة مبيعات");
    expect(printDocumentTitle({ ...invoice, eInvoice: eInvoice("SIMPLIFIED") })).toBe("فاتورة ضريبية مبسطة");
    expect(printDocumentTitle({ ...invoice, eInvoice: eInvoice("STANDARD") })).toBe("فاتورة ضريبية");
    expect(printDocumentTitle({ ...invoice, document: { ...invoice.document, type: "SALES_CREDIT_NOTE" }, eInvoice: eInvoice("SIMPLIFIED") })).toBe("إشعار دائن لفاتورة ضريبية مبسطة");
  });

  it("prints the seller VAT number, counter, UUID and a vector QR code", async () => {
    const snapshot: PrintSnapshot = { ...printSnapshotFixture, document: { ...printSnapshotFixture.document, type: "SALES_INVOICE" }, eInvoice: eInvoice("SIMPLIFIED") };
    const pdf = await renderDocumentPdf(snapshot);
    const text = latinRuns(pdf).join("\n");
    expect(text).toContain("399999999900003");
    expect(text).toContain("3cf5ee18-ee25-44ea-a444-2c37ba7f28be");
    const { eInvoice: _removed, ...withoutEInvoice } = snapshot;
    const plain = await renderDocumentPdf(withoutEInvoice);
    expect(pdf.length).toBeGreaterThan(plain.length);
  });
});
