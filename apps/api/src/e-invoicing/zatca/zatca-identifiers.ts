/**
 * ADR-150: identifier rules from ZATCA's XML Implementation Standard (vF, 19 May 2023).
 * Pure checks, shared by settings validation and invoice generation.
 */

/** Base64 of the hex text of SHA-256("0"): the previous-invoice hash (PIH) of a chain's first document. */
export const ZATCA_INITIAL_PREVIOUS_HASH =
  "NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==";

/** BR-KSA-08: identifier schemes allowed for the seller. */
export const SELLER_ID_SCHEMES = ["CRN", "MOM", "MLS", "700", "SAG", "OTH"] as const;
export type SellerIdScheme = (typeof SELLER_ID_SCHEMES)[number];

/** BR-KSA-14: identifier schemes allowed for a buyer without a VAT number. */
export const BUYER_ID_SCHEMES = ["TIN", "CRN", "MOM", "MLS", "700", "SAG", "NAT", "GCC", "IQA", "PAS", "OTH"] as const;
export type BuyerIdScheme = (typeof BUYER_ID_SCHEMES)[number];

/** VAT exemption and zero-rating reason codes (ZATCA code list, May 2023). */
export const VAT_EXEMPTION_REASONS = {
  "VATEX-SA-29": "E",
  "VATEX-SA-29-7": "E",
  "VATEX-SA-30": "E",
  "VATEX-SA-32": "Z",
  "VATEX-SA-33": "Z",
  "VATEX-SA-34-1": "Z",
  "VATEX-SA-34-2": "Z",
  "VATEX-SA-34-3": "Z",
  "VATEX-SA-34-4": "Z",
  "VATEX-SA-34-5": "Z",
  "VATEX-SA-35": "Z",
  "VATEX-SA-36": "Z",
  "VATEX-SA-EDU": "Z",
  "VATEX-SA-HEA": "Z",
  "VATEX-SA-MLTRY": "Z",
  "VATEX-SA-OOS": "O",
} as const satisfies Record<string, "E" | "Z" | "O">;
export type VatExemptionReasonCode = keyof typeof VAT_EXEMPTION_REASONS;

/** BR-KSA-39/40/44: 15 digits, first and last digit 3. */
export const isSaudiVatNumber = (value: string) => /^3[0-9]{13}3$/u.test(value);
/** BR-KSA-37: building number is exactly 4 digits. */
export const isBuildingNumber = (value: string) => /^[0-9]{4}$/u.test(value);
/** BR-KSA-66: a Saudi postal code is 5 digits. */
export const isSaudiPostalCode = (value: string) => /^[0-9]{5}$/u.test(value);
/** BR-KSA-08/14: other identifiers are alphanumeric only. */
export const isAlphanumericIdentifier = (value: string) => /^[A-Za-z0-9]{1,50}$/u.test(value);

export const isVatExemptionReason = (value: string): value is VatExemptionReasonCode =>
  Object.prototype.hasOwnProperty.call(VAT_EXEMPTION_REASONS, value);
