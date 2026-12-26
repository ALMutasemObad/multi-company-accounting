/**
 * ADR-150 phase 2: the cryptographic stamp (XAdES-B-B enveloped signature) on a ZATCA invoice,
 * and the phase 2 QR tags 6-9. Layout follows ZATCA's Security Features Implementation Standard
 * (vF, 19 May 2023). Only for the developer portal and simulation until ZATCA's compliance checks
 * have accepted documents signed this way (ADR-150 §7).
 *
 * Signing never changes the invoice hash: UBLExtensions and cac:Signature are outside it.
 */
import { createHash, createPrivateKey, createPublicKey, sign, X509Certificate, type KeyObject } from "node:crypto";
import { buildZatcaInvoice, zatcaInvoiceHash, zatcaInvoiceXml, type ZatcaInvoiceInput } from "./ubl-invoice.js";
import { encodeZatcaQr } from "./tlv-qr.js";
import { element, serializeCanonical, type XmlElement } from "./xml-tree.js";

const DS = "http://www.w3.org/2000/09/xmldsig#";
const XADES = "http://uri.etsi.org/01903/v1.3.2#";
const C14N11 = "http://www.w3.org/2006/12/xml-c14n11";
const SHA256 = "http://www.w3.org/2001/04/xmlenc#sha256";
const XPATH = "http://www.w3.org/TR/1999/REC-xpath-19991116";

export type ZatcaSigningIdentity = {
  privateKey: KeyObject | string;
  /** The certificate ZATCA issued (binarySecurityToken decoded), PEM or Base64 DER. */
  certificate: string;
};

export type ZatcaSignedDocument = {
  xml: string;
  invoiceHash: string;
  signature: string;
  qr: string;
};

const certificateBody = (certificate: string) => certificate
  .replace(/-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----/gu, "")
  .replace(/\s+/gu, "");

/** ZATCA's certificate digest: Base64 of the hex SHA-256 of the certificate's Base64 text. */
export const zatcaCertificateDigest = (certificate: string) =>
  Buffer.from(createHash("sha256").update(certificateBody(certificate), "utf8").digest("hex"), "utf8").toString("base64");

const transform = (xpath: string) => element("ds:Transform", [element("ds:XPath", xpath)], { Algorithm: XPATH });

function signedProperties(certificate: X509Certificate, certificateText: string, signingTime: string) {
  return element("xades:SignedProperties", [
    element("xades:SignedSignatureProperties", [
      element("xades:SigningTime", signingTime),
      element("xades:SigningCertificate", [element("xades:Cert", [
        element("xades:CertDigest", [element("ds:DigestMethod", [], { Algorithm: SHA256 }), element("ds:DigestValue", zatcaCertificateDigest(certificateText))]),
        element("xades:IssuerSerial", [
          element("ds:X509IssuerName", certificate.issuer.split("\n").reverse().join(", ")),
          // Decimal, as the standard asks; X509Certificate gives hex.
          element("ds:X509SerialNumber", BigInt(`0x${certificate.serialNumber}`).toString()),
        ]),
      ])]),
    ]),
  ], { Id: "xadesSignedProperties", "xmlns:xades": XADES, "xmlns:ds": DS });
}

/** Signs an issued invoice and returns the stamped XML with the phase 2 QR (tags 1-9). */
export function signZatcaInvoice(input: Omit<ZatcaInvoiceInput, "qr">, identity: ZatcaSigningIdentity, signingTime: Date): ZatcaSignedDocument {
  const key = typeof identity.privateKey === "string" ? createPrivateKey(identity.privateKey) : identity.privateKey;
  const certificateText = certificateBody(identity.certificate);
  const certificate = new X509Certificate(Buffer.from(certificateText, "base64"));
  if (!certificate.checkPrivateKey(key)) throw new Error("ZATCA_CERTIFICATE_KEY_MISMATCH");

  const unsigned = buildZatcaInvoice(input);
  const invoiceHash = zatcaInvoiceHash(unsigned.tree);
  // ECDSA over the invoice hash bytes, DER encoded, as ZATCA's tooling does.
  const signature = sign("sha256", Buffer.from(invoiceHash, "base64"), { key, dsaEncoding: "der" }).toString("base64");
  const time = signingTime.toISOString().slice(0, 19);
  const properties = signedProperties(certificate, certificateText, time);
  const propertiesDigest = Buffer.from(createHash("sha256").update(serializeCanonical(properties), "utf8").digest("hex"), "utf8").toString("base64");

  const signatureElement = element("ds:Signature", [
    element("ds:SignedInfo", [
      element("ds:CanonicalizationMethod", [], { Algorithm: C14N11 }),
      element("ds:SignatureMethod", [], { Algorithm: "http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256" }),
      element("ds:Reference", [
        element("ds:Transforms", [
          transform("not(//ancestor-or-self::ext:UBLExtensions)"),
          transform("not(//ancestor-or-self::cac:Signature)"),
          transform("not(//ancestor-or-self::cac:AdditionalDocumentReference[cbc:ID='QR'])"),
          element("ds:Transform", [], { Algorithm: C14N11 }),
        ]),
        element("ds:DigestMethod", [], { Algorithm: SHA256 }),
        element("ds:DigestValue", invoiceHash),
      ], { Id: "invoiceSignedData", URI: "" }),
      element("ds:Reference", [
        element("ds:DigestMethod", [], { Algorithm: SHA256 }),
        element("ds:DigestValue", propertiesDigest),
      ], { Type: "http://www.w3.org/2000/09/xmldsig#SignatureProperties", URI: "#xadesSignedProperties" }),
    ]),
    element("ds:SignatureValue", signature),
    element("ds:KeyInfo", [element("ds:X509Data", [element("ds:X509Certificate", certificateText)])]),
    element("ds:Object", [element("xades:QualifyingProperties", [properties], { Target: "signature", "xmlns:xades": XADES })]),
  ], { Id: "signature", "xmlns:ds": DS });

  const extensions = element("ext:UBLExtensions", [element("ext:UBLExtension", [
    element("ext:ExtensionURI", "urn:oasis:names:specification:ubl:dsig:enveloped:xades"),
    element("ext:ExtensionContent", [element("sig:UBLDocumentSignatures", [
      element("sac:SignatureInformation", [
        element("cbc:ID", "urn:oasis:names:specification:ubl:signature:1"),
        element("sbc:ReferencedSignatureID", "urn:oasis:names:specification:ubl:signature:Invoice"),
        signatureElement,
      ]),
    ], {
      "xmlns:sig": "urn:oasis:names:specification:ubl:schema:xsd:CommonSignatureComponents-2",
      "xmlns:sac": "urn:oasis:names:specification:ubl:schema:xsd:SignatureAggregateComponents-2",
      "xmlns:sbc": "urn:oasis:names:specification:ubl:schema:xsd:SignatureBasicComponents-2",
    })]),
  ])]);

  const publicKey = createPublicKey(key).export({ type: "spki", format: "der" });
  const qr = encodeZatcaQr({
    sellerName: input.seller.name,
    vatNumber: input.seller.vatNumber,
    timestamp: `${input.issueDate}T${input.issueTime}`,
    totalWithVat: unsigned.amounts.payable.toFixed(2),
    vatTotal: unsigned.amounts.taxTotal.toFixed(2),
    invoiceHash,
    signature,
    publicKey: Buffer.from(publicKey),
    // Tag 9: ZATCA's signature on the stamp's certificate, for simplified documents.
    ...(input.kind === "SIMPLIFIED" ? { certificateSignature: certificateSignatureValue(certificate) } : {}),
  });

  const withQr = buildZatcaInvoice({ ...input, qr });
  const tree: XmlElement = { ...withQr.tree, children: [extensions, ...insertSignatureReference(withQr.tree.children ?? [])] };
  if (zatcaInvoiceHash(tree) !== invoiceHash) throw new Error("ZATCA_HASH_UNSTABLE");
  return { xml: zatcaInvoiceXml(tree), invoiceHash, signature, qr };
}

/** cac:Signature goes right after the last AdditionalDocumentReference (UBL 2.1 order). */
function insertSignatureReference(children: NonNullable<XmlElement["children"]>) {
  const reference = element("cac:Signature", [
    element("cbc:ID", "urn:oasis:names:specification:ubl:signature:Invoice"),
    element("cbc:SignatureMethod", "urn:oasis:names:specification:ubl:dsig:enveloped:xades"),
  ]);
  const last = children.reduce((found, child, index) => (typeof child !== "string" && child.name === "cac:AdditionalDocumentReference" ? index : found), -1);
  return [...children.slice(0, last + 1), reference, ...children.slice(last + 1)];
}

/** The signatureValue BIT STRING of an X.509 certificate (its issuer's signature). */
export function certificateSignatureValue(certificate: X509Certificate): Buffer {
  const der = certificate.raw;
  // Certificate ::= SEQUENCE { tbsCertificate, signatureAlgorithm, signatureValue BIT STRING }
  const readLength = (offset: number): [number, number] => {
    const first = der[offset]!;
    if (first < 0x80) return [first, offset + 1];
    const count = first & 0x7f;
    let value = 0;
    for (let index = 0; index < count; index++) value = value * 256 + der[offset + 1 + index]!;
    return [value, offset + 1 + count];
  };
  let [, offset] = readLength(1); // outer sequence content
  for (let skip = 0; skip < 2; skip++) {
    const [size, start] = readLength(offset + 1);
    offset = start + size;
  }
  if (der[offset] !== 0x03) throw new Error("ZATCA_CERTIFICATE_UNREADABLE");
  const [size, start] = readLength(offset + 1);
  return der.subarray(start + 1, start + size); // drop the unused-bits byte
}
