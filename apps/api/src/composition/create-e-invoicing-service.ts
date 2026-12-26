import type { PrismaClient } from "@prisma/client";
import { EInvoiceIssuer } from "../e-invoicing/e-invoice-issuer.js";
import { EInvoicingService } from "../e-invoicing/e-invoicing-service.js";
import { PrismaEInvoicingReferenceAdapter } from "../e-invoicing/prisma-e-invoicing-reference-adapter.js";

/** ADR-150: settings service and the issuer that Sales calls while posting. */
export function createEInvoicingService(prisma: PrismaClient) {
  return new EInvoicingService(prisma, new PrismaEInvoicingReferenceAdapter());
}

export function createEInvoiceIssuer() {
  return new EInvoiceIssuer(new PrismaEInvoicingReferenceAdapter());
}
