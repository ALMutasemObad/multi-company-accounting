/**
 * ADR-150: ZATCA QR payload. Security Features Implementation Standard (vF, 19 May 2023):
 * each field is Tag (1 byte) + Length (1 byte) + Value, concatenated and Base64 encoded,
 * at most 700 characters.
 */

export const ZATCA_QR_MAX_LENGTH = 700;

export type ZatcaQrFields = {
  /** Tag 1. */
  sellerName: string;
  /** Tag 2. */
  vatNumber: string;
  /** Tag 3: ISO 8601 timestamp of the invoice. */
  timestamp: string;
  /** Tag 4: invoice total including VAT. */
  totalWithVat: string;
  /** Tag 5: VAT total. */
  vatTotal: string;
  /** Tags 6-9 (phase 2): set only when the invoice is signed. */
  invoiceHash?: string;
  signature?: string;
  publicKey?: Uint8Array;
  certificateSignature?: Uint8Array;
};

export class ZatcaQrError extends Error {
  constructor(public readonly reason: "FIELD_TOO_LONG" | "QR_TOO_LONG" | "EMPTY_FIELD" | "MALFORMED") {
    super(reason);
  }
}

const field = (tag: number, value: Uint8Array) => {
  if (value.length === 0) throw new ZatcaQrError("EMPTY_FIELD");
  if (value.length > 255) throw new ZatcaQrError("FIELD_TOO_LONG");
  return Buffer.concat([Buffer.from([tag, value.length]), Buffer.from(value)]);
};
const text = (value: string) => Buffer.from(value, "utf8");

export function encodeZatcaQr(fields: ZatcaQrFields): string {
  const parts = [
    field(1, text(fields.sellerName)),
    field(2, text(fields.vatNumber)),
    field(3, text(fields.timestamp)),
    field(4, text(fields.totalWithVat)),
    field(5, text(fields.vatTotal)),
  ];
  if (fields.invoiceHash !== undefined) parts.push(field(6, text(fields.invoiceHash)));
  if (fields.signature !== undefined) parts.push(field(7, text(fields.signature)));
  if (fields.publicKey !== undefined) parts.push(field(8, fields.publicKey));
  if (fields.certificateSignature !== undefined) parts.push(field(9, fields.certificateSignature));
  const encoded = Buffer.concat(parts).toString("base64");
  if (encoded.length > ZATCA_QR_MAX_LENGTH) throw new ZatcaQrError("QR_TOO_LONG");
  return encoded;
}

/** Reads a TLV payload back into tag -> bytes. Used by tests and the invoice detail view. */
export function decodeZatcaQr(encoded: string): Map<number, Buffer> {
  const bytes = Buffer.from(encoded, "base64");
  const result = new Map<number, Buffer>();
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 2 > bytes.length) throw new ZatcaQrError("MALFORMED");
    const tag = bytes[offset]!;
    const length = bytes[offset + 1]!;
    const end = offset + 2 + length;
    if (end > bytes.length || result.has(tag)) throw new ZatcaQrError("MALFORMED");
    result.set(tag, bytes.subarray(offset + 2, end));
    offset = end;
  }
  return result;
}
