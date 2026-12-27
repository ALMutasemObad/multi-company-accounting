import type {
  Account,
  CashBankAccount,
  Currency,
  FiscalPeriod,
  PaymentMethod,
  PurchaseInvoice,
  Supplier,
} from "../types";

export type Notice = (message: string, tone?: "success" | "error") => void;
export type References = {
  suppliers: Supplier[];
  accounts: Account[];
  periods: FiscalPeriod[];
  cashBanks: CashBankAccount[];
  methods: PaymentMethod[];
  currencies: Currency[];
  purchaseInvoices: PurchaseInvoice[];
};
export const emptyReferences: References = {
  suppliers: [],
  accounts: [],
  periods: [],
  cashBanks: [],
  methods: [],
  currencies: [],
  purchaseInvoices: [],
};
