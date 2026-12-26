/**
 * ADR-150: produces one link of a company's e-invoice chain: XML, hash and QR for the
 * next counter value. Pure: the caller locks the chain, persists the result and advances it.
 */
import { buildZatcaInvoice, zatcaInvoiceHash, zatcaInvoiceXml, type ZatcaAmounts, type ZatcaInvoiceInput } from "./ubl-invoice.js";
import { encodeZatcaQr } from "./tlv-qr.js";

export type ZatcaIssueInput = Omit<ZatcaInvoiceInput, "qr">;

export type ZatcaIssuedDocument = {
  icv: number;
  uuid: string;
  previousHash: string;
  invoiceHash: string;
  qr: string;
  xml: string;
  amounts: ZatcaAmounts;
  /** ISO 8601 local timestamp used in the QR (IssueDate + IssueTime). */
  timestamp: string;
};

export function issueZatcaDocument(input: ZatcaIssueInput): ZatcaIssuedDocument {
  // The hash covers everything except the QR reference, so it is computed first.
  const unsigned = buildZatcaInvoice(input);
  const invoiceHash = zatcaInvoiceHash(unsigned.tree);
  const timestamp = `${input.issueDate}T${input.issueTime}`;
  const qr = encodeZatcaQr({
    sellerName: input.seller.name,
    vatNumber: input.seller.vatNumber,
    timestamp,
    totalWithVat: unsigned.amounts.payable.toFixed(2),
    vatTotal: unsigned.amounts.taxTotal.toFixed(2),
  });
  const withQr = buildZatcaInvoice({ ...input, qr });
  const hashWithQr = zatcaInvoiceHash(withQr.tree);
  if (hashWithQr !== invoiceHash) throw new Error("ZATCA_HASH_UNSTABLE");
  return {
    icv: input.icv,
    uuid: input.uuid,
    previousHash: input.previousHash,
    invoiceHash,
    qr,
    xml: zatcaInvoiceXml(withQr.tree),
    amounts: unsigned.amounts,
    timestamp,
  };
}
