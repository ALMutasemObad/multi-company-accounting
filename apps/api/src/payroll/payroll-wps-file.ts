import { Prisma } from "@prisma/client";

/**
 * ADR-112: the Wages Protection System wages file of the Ministry of Human Resources
 * (WPS Wages File Technical Specification): one TAB-separated header record, one record per
 * employee, then a line holding "-". Fields only the bank fills are left empty.
 */

/** SARIE bank identifiers (the first four letters of each bank's BIC) by Saudi IBAN bank code. */
export const SARIE_BANK_IDS: Readonly<Record<string, string>> = {
  "05": "INMA", "10": "NCBK", "15": "ALBI", "20": "RIBL", "30": "ARNB", "45": "SABB", "50": "SABB",
  "55": "BSFR", "60": "BJAZ", "65": "SIBC", "71": "NBOB", "75": "NBOK", "76": "BMUS", "80": "RJHI",
  "81": "DEUT", "82": "NBOP", "83": "SBOI", "84": "TCZT", "86": "CHAS", "87": "ICBK", "90": "GULF", "95": "EBIL",
};

export const sarieBankId = (saudiIban: string) => (saudiIban.startsWith("SA") ? SARIE_BANK_IDS[saudiIban.slice(4, 6)] : undefined);

/** A Saudi national ID starts with 1, an iqama with 2; both are ten digits. */
export const normalizeNationalId = (value: string) => {
  const digits = value.replace(/\s/gu, "");
  return /^[12][0-9]{9}$/u.test(digits) ? digits : null;
};

export type NameScript = "ARABIC" | "LATIN" | "MIXED" | "OTHER";
export function nameScript(name: string): NameScript {
  const arabic = /[\u0600-\u06FF]/u.test(name);
  const latin = /[A-Za-z]/u.test(name);
  if (arabic && latin) return "MIXED";
  if (arabic) return "ARABIC";
  return latin ? "LATIN" : "OTHER";
}

/** "1234.5" becomes "1234,50": the specification's digits with a comma before the decimals. */
export const wpsAmount = (value: Prisma.Decimal.Value) => new Prisma.Decimal(value).toFixed(2).replace(".", ",");

const clean = (value: string) => value.replace(/[\t\r\n]+/gu, " ").trim();
const compactDate = (date: string) => date.replaceAll("-", "");

export type WpsHeader = {
  debitIban: string;
  establishmentBankId: string;
  molEstablishmentId: string;
  valueDate: string;
  fileReference: string;
};

export type WpsRecord = {
  netAmount: string;
  iban: string;
  beneficiaryName: string;
  beneficiaryBankId: string;
  description: string;
  basicSalary: string;
  housingAllowance: string;
  otherEarnings: string;
  deductions: string;
  nationalId: string;
};

/** Field order follows the header and repeating groups of the specification exactly. */
export function buildWpsFile(header: WpsHeader, records: readonly WpsRecord[]) {
  const total = records.reduce((sum, record) => sum.add(record.netAmount), new Prisma.Decimal(0));
  const headerFields = [
    sarieBankId(header.debitIban) ?? "", header.establishmentBankId, header.debitIban, "SAR", compactDate(header.valueDate),
    wpsAmount(total), "", header.fileReference, "", header.molEstablishmentId,
  ];
  const lines = [headerFields.join("\t")];
  for (const record of records) {
    lines.push([
      wpsAmount(record.netAmount), record.iban, clean(record.beneficiaryName), record.beneficiaryBankId, clean(record.description), "",
      wpsAmount(record.basicSalary), wpsAmount(record.housingAllowance), wpsAmount(record.otherEarnings), wpsAmount(record.deductions),
      record.nationalId, "", "", "",
    ].join("\t"));
  }
  lines.push("-");
  return `${lines.join("\r\n")}\r\n`;
}
