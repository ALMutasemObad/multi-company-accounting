/**
 * ADR-150 phase 2: client for ZATCA's FATOORA e-invoicing APIs (onboarding, compliance checks,
 * reporting and clearance). Off unless ZATCA_INTEGRATION_ENABLED=true, and it only knows the
 * developer portal and simulation hosts: there is no way to point it at production yet.
 *
 * No retries here. The caller runs outside any database transaction and decides, by the error's
 * `retryable` flag, whether to try again within its own deadline (CONCURRENCY_DEADLOCK_DEADLINE policy).
 */
import type { ZatcaEnvironment } from "./csr.js";

export const FATOORA_BASE_URLS: Record<ZatcaEnvironment, string> = {
  DEVELOPER_PORTAL: "https://gw-fatoora.zatca.gov.sa/e-invoicing/developer-portal",
  SIMULATION: "https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation",
};

export type FatooraCredentials = { binarySecurityToken: string; secret: string };
export type FatooraCsidResponse = FatooraCredentials & { requestID: number | string; dispositionMessage?: string };
export type FatooraValidationResults = {
  status?: string;
  infoMessages?: unknown[];
  warningMessages?: Array<{ code?: string; message?: string }>;
  errorMessages?: Array<{ code?: string; message?: string }>;
};
export type FatooraSubmissionResponse = {
  validationResults?: FatooraValidationResults;
  reportingStatus?: string;
  clearanceStatus?: string;
  clearedInvoice?: string;
};
export type FatooraDocument = { invoiceHash: string; uuid: string; invoice: string };

export class FatooraError extends Error {
  constructor(
    public readonly reason: "INTEGRATION_DISABLED" | "UNSUPPORTED_ENVIRONMENT" | "REJECTED" | "UNAUTHORIZED" | "UNAVAILABLE" | "TIMEOUT" | "MALFORMED_RESPONSE",
    public readonly status: number | null = null,
    public readonly retryable = false,
    public readonly body: unknown = null,
  ) {
    super(reason);
  }
}

export type FatooraClientOptions = {
  environment: ZatcaEnvironment;
  enabled: boolean;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

/** Reads the switch and environment from the process environment; anything unknown keeps it off. */
export function fatooraOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): FatooraClientOptions {
  const environment = env.ZATCA_ENVIRONMENT === "simulation" ? "SIMULATION" : "DEVELOPER_PORTAL";
  return { environment, enabled: env.ZATCA_INTEGRATION_ENABLED === "true" };
}

const basic = (credentials: FatooraCredentials) =>
  `Basic ${Buffer.from(`${credentials.binarySecurityToken}:${credentials.secret}`, "utf8").toString("base64")}`;

export class FatooraClient {
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: FatooraClientOptions) {
    const baseUrl = FATOORA_BASE_URLS[options.environment];
    if (!baseUrl) throw new FatooraError("UNSUPPORTED_ENVIRONMENT");
    this.baseUrl = baseUrl;
    this.fetcher = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  /** Step 1: a compliance CSID from the CSR and the portal's one-time password. */
  requestComplianceCsid(csrBase64: string, otp: string) {
    return this.call<FatooraCsidResponse>("/compliance", { csr: csrBase64 }, { OTP: otp });
  }

  /** Step 2: a sample document checked against ZATCA's rules with the compliance CSID. */
  checkCompliance(credentials: FatooraCredentials, document: FatooraDocument) {
    return this.call<FatooraSubmissionResponse>("/compliance/invoices", document, { Authorization: basic(credentials) });
  }

  /** Step 3: the (simulation) production CSID once the compliance checks passed. */
  requestProductionCsid(credentials: FatooraCredentials, complianceRequestId: string | number) {
    return this.call<FatooraCsidResponse>("/production/csids", { compliance_request_id: String(complianceRequestId) }, { Authorization: basic(credentials) });
  }

  /** Simplified invoices and their notes, within 24 hours. */
  report(credentials: FatooraCredentials, document: FatooraDocument) {
    return this.call<FatooraSubmissionResponse>("/invoices/reporting/single", document, { Authorization: basic(credentials), "Clearance-Status": "0" });
  }

  /** Standard invoices and their notes, before they reach the buyer. */
  clear(credentials: FatooraCredentials, document: FatooraDocument) {
    return this.call<FatooraSubmissionResponse>("/invoices/clearance/single", document, { Authorization: basic(credentials), "Clearance-Status": "1" });
  }

  private async call<T>(path: string, body: unknown, headers: Record<string, string>): Promise<T> {
    if (!this.options.enabled) throw new FatooraError("INTEGRATION_DISABLED");
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: { Accept: "application/json", "Accept-Language": "en", "Accept-Version": "V2", "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      throw new FatooraError(timedOut ? "TIMEOUT" : "UNAVAILABLE", null, true);
    }
    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try { parsed = JSON.parse(text); } catch { parsed = text; }
    }
    // 200 = accepted, 202 = accepted with warnings (reporting/clearance).
    if (response.status === 200 || response.status === 202) {
      if (parsed === null || typeof parsed !== "object") throw new FatooraError("MALFORMED_RESPONSE", response.status, false, parsed);
      return parsed as T;
    }
    if (response.status === 401 || response.status === 403) throw new FatooraError("UNAUTHORIZED", response.status, false, parsed);
    if (response.status === 429 || response.status >= 500) throw new FatooraError("UNAVAILABLE", response.status, true, parsed);
    throw new FatooraError("REJECTED", response.status, false, parsed);
  }
}
