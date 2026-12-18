import type { PermissionPolicy } from "./authorization";

const permission = <Code extends string>(code: Code) =>
  ({ permission: code }) as const satisfies PermissionPolicy;

export const treasuryPermissionPolicies = {
  view: permission("cash_bank_accounts.view"),
  manage: permission("cash_bank_accounts.manage"),
} as const;

// ADR-070: internal transfers have their own view, manage and post permissions.
export const cashTransferPermissionPolicies = {
  view: permission("cash_transfers.view"),
  manage: permission("cash_transfers.manage"),
  post: permission("cash_transfers.post"),
} as const;

// ADR-071: post-dated cheques. Clearing posts a transfer, so it needs post.
export const chequePermissionPolicies = {
  view: permission("cheques.view"),
  manage: permission("cheques.manage"),
  post: permission("cheques.post"),
} as const;

export function ledgerAccountReferenceLabel(reference: { code: string; name: string } | null | undefined) {
  return reference ? `${reference.code} — ${reference.name}` : "—";
}
