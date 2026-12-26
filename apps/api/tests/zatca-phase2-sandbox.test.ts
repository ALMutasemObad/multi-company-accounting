import { createPublicKey, verify, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createZatcaCsr, generateZatcaKeyPair, ZatcaCsrError, type ZatcaCsrInput } from "../src/e-invoicing/zatca/csr.js";
import { FATOORA_BASE_URLS, FatooraClient, FatooraError, fatooraOptionsFromEnv } from "../src/e-invoicing/zatca/fatoora-client.js";
import { onboardZatcaUnit, requiredComplianceChecks } from "../src/e-invoicing/zatca/onboarding.js";
import { certificateSignatureValue, signZatcaInvoice, zatcaCertificateDigest } from "../src/e-invoicing/zatca/sign-invoice.js";
import { decodeZatcaQr } from "../src/e-invoicing/zatca/tlv-qr.js";
import { buildZatcaInvoice, zatcaInvoiceHash, type ZatcaIssueInput } from "../src/e-invoicing/zatca/index.js";
import { ZATCA_INITIAL_PREVIOUS_HASH } from "../src/e-invoicing/zatca/zatca-identifiers.js";

const openssl = (() => { try { execFileSync("openssl", ["version"], { stdio: "ignore" }); return true; } catch { return false; } })();

const csrInput: ZatcaCsrInput = {
  environment: "SIMULATION", commonName: "EGS-1", serialNumber: "1-MCAP|2-1.0|3-ed22f1d8-e6a2-1118-9b58-d9a8f11e445f", vatNumber: "399999999900003",
  organizationUnit: "الفرع الرئيسي", organizationName: "شركة الاختبار", invoiceTypes: "1100", location: "الرياض", industry: "Publishing",
};

const invoice = (overrides: Partial<ZatcaIssueInput> = {}): ZatcaIssueInput => ({
  kind: "SIMPLIFIED", documentType: "INVOICE", number: "SI-1", uuid: "3cf5ee18-ee25-44ea-a444-2c37ba7f28be", issueDate: "2026-12-26", issueTime: "12:30:00",
  currencyCode: "SAR", exchangeRateToSar: "1",
  seller: { name: "شركة الاختبار", vatNumber: "399999999900003", otherId: { scheme: "CRN", value: "1010010000" }, address: { street: "طريق الملك فهد", buildingNumber: "1234", district: "العليا", city: "الرياض", postalCode: "12211", countryCode: "SA" } },
  buyer: { name: "عميل" }, lines: [{ name: "كتاب", quantity: "1", unitPrice: "100", discount: "0", taxPercent: "15", taxCategory: "S" }],
  paymentMeansCode: "10", icv: 1, previousHash: ZATCA_INITIAL_PREVIOUS_HASH, ...overrides,
});

/** A throwaway self-signed certificate for a secp256k1 key; ZATCA's own come from the compliance API. */
function selfSigned() {
  const { privateKey } = generateZatcaKeyPair();
  const directory = mkdtempSync(join(tmpdir(), "zatca-cert-"));
  const keyFile = join(directory, "key.pem");
  writeFileSync(keyFile, privateKey.export({ type: "sec1", format: "pem" }));
  execFileSync("openssl", ["req", "-new", "-x509", "-key", keyFile, "-subj", "/C=SA/O=Test/CN=TST", "-days", "1", "-sha256", "-out", join(directory, "cert.pem")], { stdio: "ignore" });
  return { privateKey, certificate: readFileSync(join(directory, "cert.pem"), "utf8") };
}

describe("ZATCA CSR (phase 2 groundwork)", () => {
  it("refuses a bad VAT number, invoice type flags or serial number", () => {
    const { privateKey } = generateZatcaKeyPair();
    expect(() => createZatcaCsr({ ...csrInput, vatNumber: "123" }, privateKey)).toThrow(ZatcaCsrError);
    expect(() => createZatcaCsr({ ...csrInput, invoiceTypes: "0000" }, privateKey)).toThrow(ZatcaCsrError);
    expect(() => createZatcaCsr({ ...csrInput, serialNumber: "EGS" }, privateKey)).toThrow(ZatcaCsrError);
  });

  it.skipIf(!openssl)("produces a self-verifying PKCS#10 request with ZATCA's template and alternative name", () => {
    const { privateKey } = generateZatcaKeyPair();
    const csr = createZatcaCsr(csrInput, privateKey);
    expect(Buffer.from(csr.base64, "base64").toString()).toBe(csr.pem);
    const file = join(mkdtempSync(join(tmpdir(), "zatca-csr-")), "unit.csr");
    writeFileSync(file, csr.pem);
    const text = execFileSync("openssl", ["req", "-in", file, "-noout", "-verify", "-text"], { stdio: ["ignore", "pipe", "pipe"] }).toString();
    expect(text).toContain("ASN1 OID: secp256k1");
    expect(text).toContain("PREZATCA-Code-Signing");
    expect(text).toContain("UID=399999999900003/title=1100");
    expect(text).toContain("ecdsa-with-SHA256");
  });
});

describe.skipIf(!openssl)("ZATCA stamp (phase 2 groundwork)", () => {
  it("signs the invoice hash, embeds the certificate and keeps the hash unchanged", () => {
    const identity = selfSigned();
    const signed = signZatcaInvoice(invoice(), identity, new Date("2026-12-26T09:30:00Z"));
    expect(signed.invoiceHash).toBe(zatcaInvoiceHash(buildZatcaInvoice(invoice()).tree));
    expect(verify("sha256", Buffer.from(signed.invoiceHash, "base64"), { key: createPublicKey(identity.privateKey), dsaEncoding: "der" }, Buffer.from(signed.signature, "base64"))).toBe(true);
    expect(signed.xml.indexOf("<ext:UBLExtensions>")).toBeLessThan(signed.xml.indexOf("<cbc:ProfileID>"));
    expect(signed.xml.indexOf("<cac:Signature>")).toBeGreaterThan(signed.xml.indexOf("<cbc:ID>QR</cbc:ID>"));
    expect(signed.xml.indexOf("<cac:Signature>")).toBeLessThan(signed.xml.indexOf("<cac:AccountingSupplierParty>"));
    expect(signed.xml).toContain(`<ds:DigestValue>${zatcaCertificateDigest(identity.certificate)}</ds:DigestValue>`);
    const serial = BigInt(`0x${new X509Certificate(identity.certificate).serialNumber}`).toString();
    expect(signed.xml).toContain(`<ds:X509SerialNumber>${serial}</ds:X509SerialNumber>`);
  });

  it("puts tags 6-9 in the simplified invoice QR", () => {
    const identity = selfSigned();
    const signed = signZatcaInvoice(invoice(), identity, new Date("2026-12-26T09:30:00Z"));
    const qr = decodeZatcaQr(signed.qr);
    expect([...qr.keys()]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(qr.get(6)!.toString()).toBe(signed.invoiceHash);
    expect(qr.get(7)!.toString()).toBe(signed.signature);
    expect(qr.get(9)!.equals(certificateSignatureValue(new X509Certificate(identity.certificate)))).toBe(true);
    const standard = signZatcaInvoice(invoice({ kind: "STANDARD", buyer: { name: "شركة", vatNumber: "300000000000003", address: { street: "شارع", buildingNumber: "1234", district: "حي", city: "الرياض", postalCode: "12345", countryCode: "SA" } } }), identity, new Date());
    expect([...decodeZatcaQr(standard.qr).keys()]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("refuses a certificate that does not belong to the key", () => {
    const identity = selfSigned();
    const other = generateZatcaKeyPair().privateKey;
    expect(() => signZatcaInvoice(invoice(), { privateKey: other, certificate: identity.certificate }, new Date())).toThrow("ZATCA_CERTIFICATE_KEY_MISMATCH");
  });
});

describe("FATOORA client (phase 2 groundwork)", () => {
  it("is off unless switched on, and knows only the developer portal and simulation", async () => {
    expect(fatooraOptionsFromEnv({})).toEqual({ environment: "DEVELOPER_PORTAL", enabled: false });
    expect(fatooraOptionsFromEnv({ ZATCA_INTEGRATION_ENABLED: "true", ZATCA_ENVIRONMENT: "production" })).toEqual({ environment: "DEVELOPER_PORTAL", enabled: true });
    expect(Object.values(FATOORA_BASE_URLS).some((url) => url.endsWith("/core"))).toBe(false);
    const fetcher = vi.fn();
    await expect(new FatooraClient({ environment: "SIMULATION", enabled: false, fetch: fetcher }).report({ binarySecurityToken: "a", secret: "b" }, { invoiceHash: "h", uuid: "u", invoice: "i" }))
      .rejects.toMatchObject({ reason: "INTEGRATION_DISABLED" });
    expect(fetcher).not.toHaveBeenCalled();
    expect(() => new FatooraClient({ environment: "PRODUCTION" as never, enabled: true })).toThrow(FatooraError);
  });

  it("sends ZATCA's headers and basic credentials, and classifies failures", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ reportingStatus: "REPORTED", validationResults: { status: "PASS" } }), { status: 200 }));
    const client = new FatooraClient({ environment: "SIMULATION", enabled: true, fetch: fetcher as unknown as typeof fetch });
    const result = await client.report({ binarySecurityToken: "token", secret: "secret" }, { invoiceHash: "h", uuid: "u", invoice: "i" });
    expect(result.reportingStatus).toBe("REPORTED");
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation/invoices/reporting/single");
    expect(init.headers).toMatchObject({ "Accept-Version": "V2", "Clearance-Status": "0", Authorization: `Basic ${Buffer.from("token:secret").toString("base64")}` });
    expect(JSON.parse(init.body as string)).toEqual({ invoiceHash: "h", uuid: "u", invoice: "i" });

    const failing = (status: number) => new FatooraClient({ environment: "SIMULATION", enabled: true, fetch: (async () => new Response("{}", { status })) as unknown as typeof fetch });
    await expect(failing(400).clear({ binarySecurityToken: "a", secret: "b" }, { invoiceHash: "h", uuid: "u", invoice: "i" })).rejects.toMatchObject({ reason: "REJECTED", retryable: false });
    await expect(failing(401).clear({ binarySecurityToken: "a", secret: "b" }, { invoiceHash: "h", uuid: "u", invoice: "i" })).rejects.toMatchObject({ reason: "UNAUTHORIZED" });
    await expect(failing(503).clear({ binarySecurityToken: "a", secret: "b" }, { invoiceHash: "h", uuid: "u", invoice: "i" })).rejects.toMatchObject({ reason: "UNAVAILABLE", retryable: true });
    const offline = new FatooraClient({ environment: "SIMULATION", enabled: true, fetch: (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch });
    await expect(offline.report({ binarySecurityToken: "a", secret: "b" }, { invoiceHash: "h", uuid: "u", invoice: "i" })).rejects.toMatchObject({ reason: "UNAVAILABLE", retryable: true });
  });
});

describe.skipIf(!openssl)("onboarding orchestration against a fake developer portal", () => {
  it("asks for a compliance CSID, checks every required document, then asks for the production CSID", () => {
    expect(requiredComplianceChecks("1100")).toHaveLength(6);
    expect(requiredComplianceChecks("0100").map((check) => check.kind)).toEqual(["SIMPLIFIED", "SIMPLIFIED", "SIMPLIFIED"]);
  });

  it("runs the steps in order with the issued certificate", async () => {
    const calls: string[] = [];
    let certificate = "";
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      const path = url.replace(FATOORA_BASE_URLS.DEVELOPER_PORTAL, "");
      calls.push(path);
      if (path === "/compliance") {
        // Stand in for ZATCA: certify the CSR's key with a self-signed certificate.
        const csrPem = Buffer.from(JSON.parse(init.body as string).csr, "base64").toString();
        const directory = mkdtempSync(join(tmpdir(), "zatca-fake-"));
        writeFileSync(join(directory, "unit.csr"), csrPem);
        const ca = selfSigned();
        writeFileSync(join(directory, "ca.pem"), ca.certificate);
        writeFileSync(join(directory, "ca.key"), ca.privateKey.export({ type: "sec1", format: "pem" }));
        execFileSync("openssl", ["x509", "-req", "-in", join(directory, "unit.csr"), "-CA", join(directory, "ca.pem"), "-CAkey", join(directory, "ca.key"), "-CAcreateserial", "-days", "1", "-out", join(directory, "unit.pem")], { stdio: "ignore" });
        certificate = readFileSync(join(directory, "unit.pem"), "utf8").replace(/-----[A-Z ]+-----|\s/gu, "");
        expect((init.headers as Record<string, string>).OTP).toBe("123345");
        return new Response(JSON.stringify({ requestID: 1234, binarySecurityToken: Buffer.from(certificate).toString("base64"), secret: "s" }), { status: 200 });
      }
      if (path === "/compliance/invoices") return new Response(JSON.stringify({ validationResults: { status: "PASS", warningMessages: [], errorMessages: [] } }), { status: 200 });
      return new Response(JSON.stringify({ requestID: 5678, binarySecurityToken: "cHJvZA==", secret: "p" }), { status: 200 });
    });
    const client = new FatooraClient({ environment: "DEVELOPER_PORTAL", enabled: true, fetch: fetcher as unknown as typeof fetch });
    let n = 0;
    const result = await onboardZatcaUnit({
      client, otp: "123345", csr: { ...csrInput, environment: "DEVELOPER_PORTAL" }, uuid: () => `00000000-0000-4000-8000-00000000000${n++}`, now: () => new Date("2026-12-26T09:30:00Z"),
      sample: (kind, documentType) => ({
        ...invoice({ kind }), documentType, number: `T-${documentType}`,
        ...(kind === "STANDARD" ? { buyer: { name: "شركة", vatNumber: "300000000000003", address: { street: "شارع", buildingNumber: "1234", district: "حي", city: "الرياض", postalCode: "12345", countryCode: "SA" } } } : {}),
        ...(documentType === "INVOICE" ? {} : { billingReference: "T-INVOICE", noteReason: "تصحيح" }),
      }),
    });
    expect(calls).toEqual(["/compliance", ...Array(6).fill("/compliance/invoices"), "/production/csids"]);
    expect(result.checks.every((check) => check.status === "PASS")).toBe(true);
    expect(result.production).toMatchObject({ requestId: "5678", secret: "p" });
    expect(result.privateKeyPem).toContain("BEGIN EC PRIVATE KEY");
  }, 30_000);
});
