/**
 * ADR-150 phase 2: onboarding of one e-invoice generating unit against the developer portal or
 * the simulation environment. Pure orchestration: it keeps nothing. Storing the private key and
 * certificates needs an encryption key the owner provides, and a real OTP comes from the owner's
 * FATOORA portal; both are outside this code (ADR-150 §7).
 */
import { createZatcaCsr, generateZatcaKeyPair, type ZatcaCsrInput } from "./csr.js";
import { FatooraClient, type FatooraCredentials, type FatooraSubmissionResponse } from "./fatoora-client.js";
import { signZatcaInvoice } from "./sign-invoice.js";
import type { ZatcaDocumentType, ZatcaInvoiceInput, ZatcaInvoiceKind } from "./ubl-invoice.js";

export type ZatcaComplianceSample = Omit<ZatcaInvoiceInput, "qr" | "icv" | "previousHash" | "uuid">;

export type ZatcaOnboardingResult = {
  privateKeyPem: string;
  compliance: FatooraCredentials & { requestId: string };
  production: FatooraCredentials & { requestId: string };
  checks: Array<{ kind: ZatcaInvoiceKind; documentType: ZatcaDocumentType; status: string | undefined; warnings: number; errors: number }>;
};

/** The document kinds ZATCA wants checked for the invoice types a unit issues ("title" flags). */
export function requiredComplianceChecks(invoiceTypes: string): Array<{ kind: ZatcaInvoiceKind; documentType: ZatcaDocumentType }> {
  const kinds: ZatcaInvoiceKind[] = [];
  if (invoiceTypes[0] === "1") kinds.push("STANDARD");
  if (invoiceTypes[1] === "1") kinds.push("SIMPLIFIED");
  return kinds.flatMap((kind) => (["INVOICE", "CREDIT_NOTE", "DEBIT_NOTE"] as const).map((documentType) => ({ kind, documentType })));
}

export async function onboardZatcaUnit(input: {
  client: FatooraClient;
  csr: ZatcaCsrInput;
  otp: string;
  /** Builds a sample document of the asked kind and type, signed with the compliance certificate. */
  sample: (kind: ZatcaInvoiceKind, documentType: ZatcaDocumentType) => ZatcaComplianceSample;
  uuid: () => string;
  now: () => Date;
}): Promise<ZatcaOnboardingResult> {
  const { privateKey } = generateZatcaKeyPair();
  const csr = createZatcaCsr(input.csr, privateKey);
  const compliance = await input.client.requestComplianceCsid(csr.base64, input.otp);
  const credentials = { binarySecurityToken: compliance.binarySecurityToken, secret: compliance.secret };
  const certificate = Buffer.from(compliance.binarySecurityToken, "base64").toString("utf8");

  const checks: ZatcaOnboardingResult["checks"] = [];
  let previousHash = "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==";
  let icv = 1;
  for (const { kind, documentType } of requiredComplianceChecks(input.csr.invoiceTypes)) {
    const uuid = input.uuid();
    const signed = signZatcaInvoice({ ...input.sample(kind, documentType), kind, documentType, uuid, icv, previousHash }, { privateKey, certificate }, input.now());
    const response: FatooraSubmissionResponse = await input.client.checkCompliance(credentials, { invoiceHash: signed.invoiceHash, uuid, invoice: Buffer.from(signed.xml, "utf8").toString("base64") });
    checks.push({
      kind,
      documentType,
      status: response.validationResults?.status,
      warnings: response.validationResults?.warningMessages?.length ?? 0,
      errors: response.validationResults?.errorMessages?.length ?? 0,
    });
    previousHash = signed.invoiceHash;
    icv += 1;
  }
  const production = await input.client.requestProductionCsid(credentials, compliance.requestID);
  return {
    privateKeyPem: privateKey.export({ type: "sec1", format: "pem" }).toString(),
    compliance: { ...credentials, requestId: String(compliance.requestID) },
    production: { binarySecurityToken: production.binarySecurityToken, secret: production.secret, requestId: String(production.requestID) },
    checks,
  };
}
