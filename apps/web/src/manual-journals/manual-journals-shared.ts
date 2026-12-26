import type {
  Account,
  CostCenter,
  Currency,
  Customer,
  FiscalPeriod,
  JournalEntry,
  JournalLine,
  Supplier,
} from "../types";

export type Notice = (message: string, tone?: "success" | "error") => void;
export type References = {
  accounts: Account[];
  periods: FiscalPeriod[];
  costCenters: CostCenter[];
  currencies: Currency[];
  customers: Customer[];
  suppliers: Supplier[];
};
export const emptyReferences: References = {
  accounts: [],
  periods: [],
  costCenters: [],
  currencies: [],
  customers: [],
  suppliers: [],
};
const today = () => new Date().toISOString().slice(0, 10);
export const line = (number: number, currencyId = "", exchangeRate = "1.00000000"): JournalLine => ({
  lineNumber: number,
  accountId: "",
  costCenterId: null,
  customerId: null,
  supplierId: null,
  description: "",
  currencyId,
  exchangeRate,
  debitAmount: "",
  creditAmount: "",
});
export const entry = (number: number, currencyId = "", exchangeRate = "1.00000000", entryDate = today()): JournalEntry => ({
  entryNumber: number,
  entryDate,
  description: "",
  lines: [line(1, currencyId, exchangeRate), line(2, currencyId, exchangeRate)],
});
