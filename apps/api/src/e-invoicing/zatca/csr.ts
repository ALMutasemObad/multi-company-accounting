/**
 * ADR-150 phase 2: ZATCA certificate signing request (CSR) for an e-invoice generating unit.
 * Fields from ZATCA's Security Features Implementation Standard (vF, 19 May 2023) and the
 * onboarding guidance: secp256k1 key, ECDSA-SHA256 signature, certificateTemplateName
 * extension, and a subjectAltName dirName with SN, UID, title, registeredAddress, businessCategory.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { attribute, bitString, contextConstructed, integer, objectIdentifier, octetString, printableString, sequence, set, utf8String } from "./der.js";
import { isSaudiVatNumber } from "./zatca-identifiers.js";

/** The environments this code may talk to. Production is deliberately absent (ADR-150 §7). */
export type ZatcaEnvironment = "DEVELOPER_PORTAL" | "SIMULATION";

export const ZATCA_CERTIFICATE_TEMPLATES: Record<ZatcaEnvironment, string> = {
  DEVELOPER_PORTAL: "TSTZATCA-Code-Signing",
  SIMULATION: "PREZATCA-Code-Signing",
};

const OID = {
  ecPublicKey: "1.2.840.10045.2.1",
  secp256k1: "1.3.132.0.10",
  ecdsaWithSha256: "1.2.840.10045.4.3.2",
  extensionRequest: "1.2.840.113549.1.9.14",
  certificateTemplateName: "1.3.6.1.4.1.311.20.2",
  subjectAltName: "2.5.29.17",
  country: "2.5.4.6",
  organization: "2.5.4.10",
  organizationalUnit: "2.5.4.11",
  commonName: "2.5.4.3",
  surname: "2.5.4.4",
  userId: "0.9.2342.19200300.100.1.1",
  title: "2.5.4.12",
  registeredAddress: "2.5.4.26",
  businessCategory: "2.5.4.15",
} as const;

export type ZatcaCsrInput = {
  environment: ZatcaEnvironment;
  /** CN: a unique name of the generating unit. */
  commonName: string;
  /** SN: "1-<solution>|2-<model or version>|3-<serial>". */
  serialNumber: string;
  /** UID: the 15-digit VAT number. */
  vatNumber: string;
  /** OU: branch name (or the 10-digit TIN of a VAT group member). */
  organizationUnit: string;
  /** O: taxpayer name. */
  organizationName: string;
  /** title: four flags T S C Z, e.g. "1100" for standard and simplified invoices. */
  invoiceTypes: string;
  /** registeredAddress: where the unit operates. */
  location: string;
  /** businessCategory: industry. */
  industry: string;
};

export class ZatcaCsrError extends Error {
  constructor(public readonly reason: "INVALID_VAT_NUMBER" | "INVALID_INVOICE_TYPES" | "INVALID_SERIAL_NUMBER" | "EMPTY_FIELD") {
    super(reason);
  }
}

/** A new secp256k1 key pair for one generating unit. */
export function generateZatcaKeyPair() {
  return generateKeyPairSync("ec", { namedCurve: "secp256k1" });
}

function subjectPublicKeyInfo(publicKey: KeyObject) {
  // SPKI DER from node already carries the ecPublicKey + secp256k1 algorithm identifier.
  const der = publicKey.export({ type: "spki", format: "der" });
  return Buffer.from(der);
}

export type ZatcaCsr = {
  /** PEM text of the PKCS#10 request. */
  pem: string;
  /** What ZATCA's compliance API takes as `csr`: Base64 of the PEM text. */
  base64: string;
};

export function createZatcaCsr(input: ZatcaCsrInput, privateKey: KeyObject | string): ZatcaCsr {
  if (!isSaudiVatNumber(input.vatNumber)) throw new ZatcaCsrError("INVALID_VAT_NUMBER");
  if (!/^[01]{4}$/u.test(input.invoiceTypes) || input.invoiceTypes === "0000") throw new ZatcaCsrError("INVALID_INVOICE_TYPES");
  if (!/^1-[^|]+\|2-[^|]+\|3-[^|]+$/u.test(input.serialNumber)) throw new ZatcaCsrError("INVALID_SERIAL_NUMBER");
  for (const value of [input.commonName, input.organizationUnit, input.organizationName, input.location, input.industry]) {
    if (!value.trim()) throw new ZatcaCsrError("EMPTY_FIELD");
  }
  const key = typeof privateKey === "string" ? createPrivateKey(privateKey) : privateKey;
  const subject = sequence(
    attribute(OID.country, printableString("SA")),
    attribute(OID.organizationalUnit, utf8String(input.organizationUnit)),
    attribute(OID.organization, utf8String(input.organizationName)),
    attribute(OID.commonName, utf8String(input.commonName)),
  );
  const alternativeName = sequence(
    attribute(OID.surname, utf8String(input.serialNumber)),
    attribute(OID.userId, utf8String(input.vatNumber)),
    attribute(OID.title, utf8String(input.invoiceTypes)),
    attribute(OID.registeredAddress, utf8String(input.location)),
    attribute(OID.businessCategory, utf8String(input.industry)),
  );
  const extensions = sequence(
    sequence(objectIdentifier(OID.certificateTemplateName), octetString(printableString(ZATCA_CERTIFICATE_TEMPLATES[input.environment]))),
    // GeneralName directoryName is [4] EXPLICIT Name.
    sequence(objectIdentifier(OID.subjectAltName), octetString(sequence(contextConstructed(4, alternativeName)))),
  );
  const attributes = contextConstructed(0, sequence(objectIdentifier(OID.extensionRequest), set(extensions)));
  const certificationRequestInfo = sequence(integer(0), subject, subjectPublicKeyInfo(createPublicKey(key)), attributes);
  const signature = sign("sha256", certificationRequestInfo, { key, dsaEncoding: "der" });
  const request = sequence(certificationRequestInfo, sequence(objectIdentifier(OID.ecdsaWithSha256)), bitString(signature));
  const body = request.toString("base64").replace(/(.{64})/gu, "$1\n").trimEnd();
  const pem = `-----BEGIN CERTIFICATE REQUEST-----\n${body}\n-----END CERTIFICATE REQUEST-----\n`;
  return { pem, base64: Buffer.from(pem, "utf8").toString("base64") };
}
