import type {
  Account,
  CashBankAccount,
  Currency,
  FiscalPeriod,
  PaymentMethod,
  Customer,
  SalesInvoice,
} from "../types";

export type Notice = (message: string, tone?: "success" | "error") => void;
export type References = {
  customers: Customer[];
  accounts: Account[];
  periods: FiscalPeriod[];
  cashBanks: CashBankAccount[];
  methods: PaymentMethod[];
  currencies: Currency[];
  openInvoices: SalesInvoice[];
};
export const emptyReferences: References = {
  customers: [],
  accounts: [],
  periods: [],
  cashBanks: [],
  methods: [],
  currencies: [],
  openInvoices: [],
};
