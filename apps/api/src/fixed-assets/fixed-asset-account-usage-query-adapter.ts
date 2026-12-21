import type { Prisma } from "@prisma/client";
import type { AccountUsageQueryPort } from "../accounts/account-usage-query-port.js";

// ADR-037: a fixed-asset category is a current reference to its accounts;
// changing the category is the only way to free an account.
export class FixedAssetAccountUsageQueryAdapter implements AccountUsageQueryPort {
  readonly owner = "FIXED_ASSETS" as const;

  async queryAccountUsage(
    tx: Prisma.TransactionClient,
    companyId: bigint,
    accountId: bigint,
  ) {
    const count = await tx.fixedAssetCategory.count({
      where: {
        companyId,
        OR: [
          { assetAccountId: accountId },
          { accumulatedDepreciationAccountId: accountId },
          { depreciationExpenseAccountId: accountId },
        ],
      },
    });

    return [{
      category: "FIXED_ASSET_CATEGORY_ACCOUNT" as const,
      count,
      hasImmutableHistory: false,
    }];
  }
}
