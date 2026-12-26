import type { PrismaClient } from "@prisma/client";
import type { SalesEInvoicePort } from "../sales/sales-invoice-ports.js";
import {
  RealizedFxAccountService,
  type RealizedFxAccountPort,
} from "../core-accounting/realized-fx-account-service.js";
import {
  InventoryCatalogService,
  type InventoryInvoiceCatalogPort,
} from "../inventory/inventory-catalog-service.js";
import {
  InventoryMovementService,
  type InventoryInvoiceStockPort,
} from "../inventory/inventory-movement-service.js";
import {
  PayableItemService,
  type PayableInvoicePort,
  type PayableSettlementPort,
} from "../payables/payable-item-service.js";
import { PaymentService } from "../payments/payment-service.js";
import { PurchaseInvoiceService } from "../purchases/purchase-invoice-service.js";
import { ReceiptService } from "../receipts/receipt-service.js";
import {
  ReceivableItemService,
  type ReceivableInvoicePort,
  type ReceivableSettlementPort,
} from "../receivables/receivable-item-service.js";
import { SalesInvoiceService } from "../sales/sales-invoice-service.js";
import type { TaxQuotePort } from "../tax/tax-service.js";
import type { TreasuryInstrumentPort } from "../treasury/treasury-service.js";
import type { AccountReferenceLockPort } from "../accounts/account-reference-lock-port.js";
import { PrismaFixedAssetPurchaseLinkAdapter } from "../fixed-assets/fixed-asset-acquisition-service.js";
import { PrismaAccountReferenceLockAdapter } from "../accounts/prisma-account-reference-lock-adapter.js";

export type FinancialDocumentCompositionDependencies = {
  taxes: TaxQuotePort;
  inventory: InventoryInvoiceCatalogPort;
  stock: InventoryInvoiceStockPort;
  treasury: TreasuryInstrumentPort;
  accountReferences: AccountReferenceLockPort;
  /** ADR-150: issues ZATCA e-invoices while sales documents post. */
  eInvoices?: SalesEInvoicePort;
};

export type SalesInvoiceCompositionDependencies = {
  taxes: TaxQuotePort;
  inventory?: InventoryInvoiceCatalogPort;
  stock?: InventoryInvoiceStockPort;
  receivables?: ReceivableInvoicePort;
  accountReferences?: AccountReferenceLockPort;
  eInvoices?: SalesEInvoicePort;
};

export type PurchaseInvoiceCompositionDependencies = {
  taxes: TaxQuotePort;
  inventory?: InventoryInvoiceCatalogPort;
  stock?: InventoryInvoiceStockPort;
  payables?: PayableInvoicePort;
  accountReferences?: AccountReferenceLockPort;
};

export type ReceiptCompositionDependencies = {
  treasury: TreasuryInstrumentPort;
  fxAccounts?: RealizedFxAccountPort;
  receivables?: ReceivableSettlementPort;
  accountReferences?: AccountReferenceLockPort;
};

export type PaymentCompositionDependencies = {
  treasury: TreasuryInstrumentPort;
  fxAccounts?: RealizedFxAccountPort;
  payables?: PayableSettlementPort;
  accountReferences?: AccountReferenceLockPort;
};

export function createSalesInvoiceService(
  prisma: PrismaClient,
  dependencies: SalesInvoiceCompositionDependencies,
) {
  return new SalesInvoiceService(prisma, {
    taxes: dependencies.taxes,
    inventory: dependencies.inventory ?? new InventoryCatalogService(prisma),
    stock: dependencies.stock ?? new InventoryMovementService(prisma),
    receivables: dependencies.receivables ?? new ReceivableItemService(),
    accountReferences: dependencies.accountReferences ?? new PrismaAccountReferenceLockAdapter(),
    ...(dependencies.eInvoices ? { eInvoices: dependencies.eInvoices } : {}),
  });
}

export function createPurchaseInvoiceService(
  prisma: PrismaClient,
  dependencies: PurchaseInvoiceCompositionDependencies,
) {
  return new PurchaseInvoiceService(prisma, {
    taxes: dependencies.taxes,
    inventory: dependencies.inventory ?? new InventoryCatalogService(prisma),
    stock: dependencies.stock ?? new InventoryMovementService(prisma),
    payables: dependencies.payables ?? new PayableItemService(),
    accountReferences: dependencies.accountReferences ?? new PrismaAccountReferenceLockAdapter(),
    fixedAssetLinks: new PrismaFixedAssetPurchaseLinkAdapter(),
  });
}

export function createReceiptService(
  prisma: PrismaClient,
  dependencies: ReceiptCompositionDependencies,
) {
  return new ReceiptService(prisma, {
    treasury: dependencies.treasury,
    fxAccounts: dependencies.fxAccounts ?? new RealizedFxAccountService(),
    receivables: dependencies.receivables ?? new ReceivableItemService(),
    accountReferences: dependencies.accountReferences ?? new PrismaAccountReferenceLockAdapter(),
    refunds: new ReceivableItemService(),
  });
}

export function createPaymentService(
  prisma: PrismaClient,
  dependencies: PaymentCompositionDependencies,
) {
  return new PaymentService(prisma, {
    treasury: dependencies.treasury,
    fxAccounts: dependencies.fxAccounts ?? new RealizedFxAccountService(),
    payables: dependencies.payables ?? new PayableItemService(),
    accountReferences: dependencies.accountReferences ?? new PrismaAccountReferenceLockAdapter(),
  });
}

export function createFinancialDocumentServices(
  prisma: PrismaClient,
  dependencies: FinancialDocumentCompositionDependencies,
) {
  const receivables = new ReceivableItemService();
  const payables = new PayableItemService();
  const fxAccounts = new RealizedFxAccountService();

  return {
    salesInvoices: new SalesInvoiceService(prisma, {
      taxes: dependencies.taxes,
      inventory: dependencies.inventory,
      stock: dependencies.stock,
      receivables,
      accountReferences: dependencies.accountReferences,
      ...(dependencies.eInvoices ? { eInvoices: dependencies.eInvoices } : {}),
    }),
    purchaseInvoices: new PurchaseInvoiceService(prisma, {
      taxes: dependencies.taxes,
      inventory: dependencies.inventory,
      stock: dependencies.stock,
      payables,
      accountReferences: dependencies.accountReferences,
      fixedAssetLinks: new PrismaFixedAssetPurchaseLinkAdapter(),
    }),
    receipts: new ReceiptService(prisma, {
      treasury: dependencies.treasury,
      fxAccounts,
      receivables,
      accountReferences: dependencies.accountReferences,
      refunds: receivables,
    }),
    payments: new PaymentService(prisma, {
      treasury: dependencies.treasury,
      fxAccounts,
      payables,
      accountReferences: dependencies.accountReferences,
    }),
  };
}
