import type {
  BankReconciliationCapabilities,
  BankReconciliationGroup,
  BankReconciliationMatch,
  BankReconciliationSessionDetail,
  BankStatementLine,
} from "./types";

export type ReconciliationLineState = "APPROVED" | "GROUPED" | "PROPOSED" | "CLASSIFIED" | "UNMATCHED";
export type BankReconciliationWriteAction = "IMPORT" | "SUGGEST" | "REVIEW" | "CLOSE";

export function canWriteBankReconciliation(
  capabilities: BankReconciliationCapabilities,
  action: BankReconciliationWriteAction,
) {
  if (action === "IMPORT") return capabilities.canImport;
  if (action === "SUGGEST") return capabilities.canSuggest;
  if (action === "REVIEW") return capabilities.canReview;
  return capabilities.canClose;
}

export function activeMatchForLine(matches: BankReconciliationMatch[], lineId: string) {
  return matches.find((match) => match.bankStatementLineId === lineId && match.status === "APPROVED")
    ?? matches.find((match) => match.bankStatementLineId === lineId && match.status === "PROPOSED")
    ?? null;
}

export function activeGroupForLine(groups: BankReconciliationGroup[], lineId: string) {
  return groups.find((group) => group.status === "APPROVED" && group.bankStatementLineIds.includes(lineId)) ?? null;
}

export function groupedBookMovementKeys(groups: BankReconciliationGroup[]) {
  return new Set(groups.filter((group) => group.status === "APPROVED").flatMap((group) => group.bookMovements.map((movement) => movement.key)));
}

export function reconciliationLineState(
  line: BankStatementLine,
  match: BankReconciliationMatch | null,
  group: BankReconciliationGroup | null = null,
): ReconciliationLineState {
  if (match?.status === "APPROVED") return "APPROVED";
  if (group?.status === "APPROVED") return "GROUPED";
  if (match?.status === "PROPOSED") return "PROPOSED";
  if (line.classification) return "CLASSIFIED";
  return "UNMATCHED";
}

export function sessionLineState(session: BankReconciliationSessionDetail, line: BankStatementLine) {
  return reconciliationLineState(line, activeMatchForLine(session.matches, line.id), activeGroupForLine(session.groups ?? [], line.id));
}

export function unresolvedLineCount(session: BankReconciliationSessionDetail) {
  return session.lines.filter((line) => {
    const state = sessionLineState(session, line);
    return state === "UNMATCHED" || state === "PROPOSED";
  }).length;
}

// ADR-077: exact decimal sum of four-place amounts without floating point.
function toUnits(value: string) {
  const match = /^(-)?(\d+)(?:\.(\d{1,4}))?$/u.exec(value.trim());
  if (!match) throw new Error(`Invalid decimal ${value}`);
  const units = BigInt(match[2]!) * 10000n + BigInt((match[3] ?? "").padEnd(4, "0") || "0");
  return match[1] ? -units : units;
}

function fromUnits(units: bigint) {
  const negative = units < 0n;
  const absolute = negative ? -units : units;
  const whole = absolute / 10000n;
  const fraction = (absolute % 10000n).toString().padStart(4, "0");
  return `${negative && absolute !== 0n ? "-" : ""}${whole}.${fraction}`;
}

export function sumDecimals(values: string[]) {
  return fromUnits(values.reduce((total, value) => total + toUnits(value), 0n));
}

export function groupDraftTotals(lineAmounts: string[], movementAmounts: string[]) {
  const lines = sumDecimals(lineAmounts);
  const movements = sumDecimals(movementAmounts);
  const difference = fromUnits(toUnits(lines) - toUnits(movements));
  const sizeOk = lineAmounts.length >= 1 && movementAmounts.length >= 1
    && lineAmounts.length <= 50 && movementAmounts.length <= 50
    && lineAmounts.length + movementAmounts.length >= 3;
  return { lines, movements, difference, sizeOk, balanced: toUnits(difference) === 0n };
}

export function isZeroDecimal(value: string) {
  return /^-?0(?:\.0+)?$/u.test(value);
}

function safeCsvCell(value: string) {
  const protectedValue = /^[=+@\t\r]/u.test(value) ? `'${value}` : value;
  return `"${protectedValue.replaceAll('"', '""')}"`;
}

export function reconciliationCsv(headers: string[], rows: string[][]) {
  return `\uFEFF${[headers, ...rows].map((row) => row.map(safeCsvCell).join(",")).join("\r\n")}`;
}
