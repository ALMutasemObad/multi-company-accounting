import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { CashTransferService } from "../src/treasury/cash-transfer-service.js";

// ADR-070: the transfer entry debits the receiving account and credits the
// sending one, each line carrying its own cash or bank account's branch.
describe("CashTransferService.postingEntry", () => {
  const transfer = {
    currencyId: 1n,
    exchangeRate: new Prisma.Decimal("3.75000000"),
    amount: new Prisma.Decimal("100.0000"),
    baseAmount: new Prisma.Decimal("375.0000"),
    accountingDocument: { description: "تغذية صندوق الفرع", documentDate: new Date("2026-12-18T00:00:00.000Z") },
  };

  it("debits the receiving ledger and credits the sending ledger in one balanced entry", () => {
    const entry = CashTransferService.postingEntry(transfer, {
      from: { cashBankAccountId: 10n, ledgerAccountId: 100n, branchId: null },
      to: { cashBankAccountId: 20n, ledgerAccountId: 200n, branchId: 7n },
    });
    expect(entry.lines).toHaveLength(2);
    const [debit, credit] = entry.lines;
    expect(debit).toMatchObject({ accountId: 200n, branchId: 7n });
    expect(new Prisma.Decimal(debit!.debitAmount).toFixed(4)).toBe("100.0000");
    expect(new Prisma.Decimal(debit!.baseDebitAmount).toFixed(4)).toBe("375.0000");
    expect(new Prisma.Decimal(debit!.creditAmount).toFixed(4)).toBe("0.0000");
    expect(credit).toMatchObject({ accountId: 100n, branchId: null });
    expect(new Prisma.Decimal(credit!.creditAmount).toFixed(4)).toBe("100.0000");
    expect(new Prisma.Decimal(credit!.baseCreditAmount).toFixed(4)).toBe("375.0000");
    const debits = entry.lines.reduce((sum, line) => sum.add(new Prisma.Decimal(line.baseDebitAmount)), new Prisma.Decimal(0));
    const credits = entry.lines.reduce((sum, line) => sum.add(new Prisma.Decimal(line.baseCreditAmount)), new Prisma.Decimal(0));
    expect(debits.equals(credits)).toBe(true);
    expect(entry.entryDate.toISOString().slice(0, 10)).toBe("2026-12-18");
  });
});
