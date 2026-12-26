/**
 * ADR-150 phase 2: the few ASN.1 DER encodings a ZATCA certificate request needs.
 * Encoding only; certificates from ZATCA are parsed with node:crypto's X509Certificate.
 */

const length = (size: number) => {
  if (size < 0x80) return Buffer.from([size]);
  const bytes: number[] = [];
  for (let value = size; value > 0; value = Math.floor(value / 256)) bytes.unshift(value & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};

export const tlv = (tag: number, content: Buffer) => Buffer.concat([Buffer.from([tag]), length(content.length), content]);
export const sequence = (...items: Buffer[]) => tlv(0x30, Buffer.concat(items));
export const set = (...items: Buffer[]) => tlv(0x31, Buffer.concat(items));
export const integer = (value: number) => tlv(0x02, Buffer.from([value]));
export const utf8String = (value: string) => tlv(0x0c, Buffer.from(value, "utf8"));
export const printableString = (value: string) => {
  if (!/^[A-Za-z0-9 '()+,\-./:=?]*$/u.test(value)) throw new Error("NOT_PRINTABLE");
  return tlv(0x13, Buffer.from(value, "ascii"));
};
export const octetString = (content: Buffer) => tlv(0x04, content);
export const bitString = (content: Buffer) => tlv(0x03, Buffer.concat([Buffer.from([0]), content]));
/** Context-specific constructed tag [n]. */
export const contextConstructed = (tag: number, content: Buffer) => tlv(0xa0 | tag, content);

export function objectIdentifier(oid: string) {
  const parts = oid.split(".").map((part) => Number(part));
  if (parts.length < 2 || parts.some((part) => !Number.isInteger(part) || part < 0)) throw new Error("INVALID_OID");
  const bytes: number[] = [parts[0]! * 40 + parts[1]!];
  for (const part of parts.slice(2)) {
    const chunk: number[] = [part & 0x7f];
    for (let value = Math.floor(part / 128); value > 0; value = Math.floor(value / 128)) chunk.unshift((value & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

/** RelativeDistinguishedName with one attribute. */
export const attribute = (oid: string, value: Buffer) => set(sequence(objectIdentifier(oid), value));
