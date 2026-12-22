import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { IdempotentCommandExecutor } from "../platform/idempotent-command-executor.js";
import { reserveMasterDataCode } from "../platform/master-data-code-service.js";
import { matchConflictNames, normalizeConflictName, type ConflictMatchKind } from "./conflict-name-matching.js";
import type { ProfessionalCustomerPort } from "./project-reference-ports.js";

/**
 * ADR-081 (F2): a conflict-of-interest check records the parties of a prospective
 * legal matter, searches earlier checks' parties and the company's customers for
 * candidate matches, and waits for an authorized person's reasoned decision. The
 * search never decides. A cleared check can open exactly one legal matter while
 * it is fresh.
 */
export const CONFLICT_CHECK_VALID_DAYS = 90;
export const CONFLICT_MATCH_LIMIT = 200;
const CUSTOMER_PAGE = 500;

export type ConflictCheckErrorReason =
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "VERSION_CONFLICT"
  | "CUSTOMER_NOT_FOUND"
  | "INVALID_PARTY"
  | "IDEMPOTENCY_MISMATCH"
  | "IDEMPOTENCY_IN_PROGRESS";

export class ConflictCheckError extends Error {
  constructor(public readonly reason: ConflictCheckErrorReason) {
    super(reason);
  }
}

type Role = "CLIENT" | "ADVERSE" | "RELATED";
type Status = "PENDING" | "CLEARED" | "DECLINED";

export type ConflictCheckInput = {
  subject: string;
  customerId?: bigint | null | undefined;
  parties: Array<{ role: Role; name: string; aliases?: string[] | undefined }>;
};

type SearchedName = { partyNumber: number; role: Role; name: string; normalizedName: string; isAlias: boolean };
type FoundMatch = {
  searchedIndex: number;
  source: "PARTY" | "CUSTOMER";
  kind: ConflictMatchKind;
  sourcePartyId: bigint | null;
  sourceCustomerId: bigint | null;
  matchedName: string;
};

const include = {
  parties: { orderBy: [{ partyNumber: "asc" as const }, { isAlias: "asc" as const }, { id: "asc" as const }] },
  matches: {
    orderBy: { id: "asc" as const },
    include: {
      sourceParty: { select: { role: true, conflictCheck: { select: { id: true, code: true, subject: true, status: true } } } },
      sourceCustomer: { select: { id: true, code: true } },
    },
  },
  customer: { select: { id: true, code: true, nameAr: true } },
  project: { select: { publicId: true, code: true } },
} satisfies Prisma.ProfessionalConflictCheckInclude;

type CheckRecord = Prisma.ProfessionalConflictCheckGetPayload<{ include: typeof include }>;

export class ProfessionalConflictCheckService {
  private readonly commands: IdempotentCommandExecutor;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly customers: ProfessionalCustomerPort,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.commands = new IdempotentCommandExecutor(prisma);
  }

  async list(context: ActorContext, input: { page: number; pageSize: number; status?: Status | undefined; customerId?: bigint | undefined; search?: string | undefined; available?: boolean | undefined }) {
    const freshFrom = new Date(this.clock().getTime() - CONFLICT_CHECK_VALID_DAYS * 86_400_000);
    const where: Prisma.ProfessionalConflictCheckWhereInput = {
      companyId: context.companyId,
      ...(input.status ? { status: input.status } : {}),
      ...(input.customerId ? { customerId: input.customerId } : {}),
      ...(input.search ? { OR: [{ code: { contains: input.search } }, { subject: { contains: input.search } }] } : {}),
      ...(input.available ? { status: "CLEARED", projectId: null, decidedAt: { gte: freshFrom } } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.professionalConflictCheck.findMany({ where, include, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (input.page - 1) * input.pageSize, take: input.pageSize }),
      this.prisma.professionalConflictCheck.count({ where }),
    ]);
    return { data: rows.map((row) => this.json(row)), meta: { page: input.page, pageSize: input.pageSize, total, totalPages: Math.ceil(total / input.pageSize) } };
  }

  async get(context: ActorContext, id: bigint) {
    const row = await this.prisma.professionalConflictCheck.findFirst({ where: { id, companyId: context.companyId }, include });
    if (!row) throw new ConflictCheckError("NOT_FOUND");
    return this.json(row);
  }

  /** Records the parties and runs the first search. Nothing is decided here. */
  create(context: ActorContext, input: ConflictCheckInput, idempotencyKey: string) {
    const names = ProfessionalConflictCheckService.names(input.parties);
    return this.commands.execute(
      {
        context,
        operation: "CREATE_PROFESSIONAL_CONFLICT_CHECK",
        key: idempotencyKey,
        fingerprint: JSON.stringify({ ...input, customerId: input.customerId?.toString() ?? null }),
        errors: {
          mismatch: () => new ConflictCheckError("IDEMPOTENCY_MISMATCH"),
          inProgress: () => new ConflictCheckError("IDEMPOTENCY_IN_PROGRESS"),
        },
        responseStatus: 201,
      },
      async (tx) => {
        const customerId = input.customerId ?? null;
        if (customerId && !(await this.customers.findInCompany(tx, context.companyId, customerId))) throw new ConflictCheckError("CUSTOMER_NOT_FOUND");
        const code = await reserveMasterDataCode(tx, context.companyId, "PROFESSIONAL_CONFLICT_CHECK");
        const check = await tx.professionalConflictCheck.create({
          data: { companyId: context.companyId, code, subject: input.subject.trim(), customerId, searchedAt: this.clock(), createdById: context.userId },
        });
        await tx.professionalConflictParty.createMany({ data: names.map((name) => ({ ...name, companyId: context.companyId, conflictCheckId: check.id })) });
        const matched = await this.storeSearch(tx, context.companyId, check.id);
        await this.audit(tx, context, "PROFESSIONAL_CONFLICT_CHECK_CREATED", check.id, { code, parties: names.length, matches: matched });
        return this.json(await this.load(tx, context.companyId, check.id));
      },
    );
  }

  /** Searches again while the check is pending, replacing the earlier candidates. */
  search(context: ActorContext, id: bigint, version: number) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, id);
      if (current.status !== "PENDING") throw new ConflictCheckError("INVALID_STATE");
      if (current.version !== version) throw new ConflictCheckError("VERSION_CONFLICT");
      await tx.professionalConflictMatch.deleteMany({ where: { companyId: context.companyId, conflictCheckId: id } });
      const matched = await this.storeSearch(tx, context.companyId, id);
      await tx.professionalConflictCheck.update({ where: { id_companyId: { id, companyId: context.companyId } }, data: { searchedAt: this.clock(), version: { increment: 1 } } });
      await this.audit(tx, context, "PROFESSIONAL_CONFLICT_CHECK_SEARCHED", id, { matches: matched });
      return this.json(await this.load(tx, context.companyId, id));
    }, { timeout: 15_000 });
  }

  /** An authorized person clears or declines the check, giving a reason either way. */
  decide(context: ActorContext, id: bigint, input: { version: number; decision: "CLEARED" | "DECLINED"; reason: string }) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lock(tx, context.companyId, id);
      if (current.status !== "PENDING") throw new ConflictCheckError("INVALID_STATE");
      if (current.version !== input.version) throw new ConflictCheckError("VERSION_CONFLICT");
      await tx.professionalConflictCheck.update({
        where: { id_companyId: { id, companyId: context.companyId } },
        data: { status: input.decision, decisionReason: input.reason.trim(), decidedById: context.userId, decidedAt: this.clock(), version: { increment: 1 } },
      });
      await this.audit(tx, context, input.decision === "CLEARED" ? "PROFESSIONAL_CONFLICT_CHECK_CLEARED" : "PROFESSIONAL_CONFLICT_CHECK_DECLINED", id);
      return this.json(await this.load(tx, context.companyId, id));
    });
  }

  private load(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    return tx.professionalConflictCheck.findUniqueOrThrow({ where: { id_companyId: { id, companyId } }, include });
  }

  private async lock(tx: Prisma.TransactionClient, companyId: bigint, id: bigint) {
    const rows = await tx.$queryRaw<Array<{ status: Status; version: number }>>(
      Prisma.sql`SELECT status, version FROM professional_conflict_checks WHERE id=${id} AND company_id=${companyId} FOR UPDATE`,
    );
    const row = rows[0];
    if (!row) throw new ConflictCheckError("NOT_FOUND");
    return { status: row.status, version: Number(row.version) };
  }

  /** Runs the search for every stored name of the check and keeps up to the limit. */
  private async storeSearch(tx: Prisma.TransactionClient, companyId: bigint, checkId: bigint) {
    const searched = await tx.professionalConflictParty.findMany({ where: { companyId, conflictCheckId: checkId }, orderBy: { id: "asc" } });
    const found: FoundMatch[] = [];
    const add = (match: FoundMatch) => { if (found.length <= CONFLICT_MATCH_LIMIT) found.push(match); };
    for (const [index, name] of searched.entries()) {
      const value = name.normalizedName;
      // Both directions of containment are confirmed word by word below.
      const rows = await tx.$queryRaw<Array<{ id: bigint; name: string; normalized_name: string }>>(Prisma.sql`
        SELECT id, name, normalized_name FROM professional_conflict_parties
        WHERE company_id=${companyId} AND conflict_check_id<>${checkId}
          AND (normalized_name=${value}
            OR (CHAR_LENGTH(${value}) >= 4 AND normalized_name LIKE CONCAT('%', ${value}, '%'))
            OR (CHAR_LENGTH(normalized_name) >= 4 AND ${value} LIKE CONCAT('%', normalized_name, '%')))
        ORDER BY id LIMIT ${CONFLICT_MATCH_LIMIT + 1}`);
      for (const row of rows) {
        const kind = matchConflictNames(value, row.normalized_name);
        if (kind) add({ searchedIndex: index, source: "PARTY", kind, sourcePartyId: row.id, sourceCustomerId: null, matchedName: row.name });
      }
    }
    let afterId: bigint | null = null;
    while (found.length <= CONFLICT_MATCH_LIMIT) {
      const page = await this.customers.scanNamesInCompany(companyId, { afterId, limit: CUSTOMER_PAGE });
      for (const customer of page) {
        const candidates = [customer.nameAr, customer.nameEn].filter((value): value is string => Boolean(value));
        for (const [index, name] of searched.entries()) {
          for (const candidate of candidates) {
            const kind = matchConflictNames(name.normalizedName, normalizeConflictName(candidate));
            if (kind) { add({ searchedIndex: index, source: "CUSTOMER", kind, sourcePartyId: null, sourceCustomerId: customer.id, matchedName: candidate }); break; }
          }
        }
      }
      if (page.length < CUSTOMER_PAGE) break;
      afterId = page[page.length - 1]!.id;
    }
    const capped = found.length > CONFLICT_MATCH_LIMIT;
    const kept = found.slice(0, CONFLICT_MATCH_LIMIT);
    if (kept.length) {
      await tx.professionalConflictMatch.createMany({
        data: kept.map((match) => ({
          companyId,
          conflictCheckId: checkId,
          partyId: searched[match.searchedIndex]!.id,
          source: match.source,
          kind: match.kind,
          sourcePartyId: match.sourcePartyId,
          sourceCustomerId: match.sourceCustomerId,
          matchedName: match.matchedName.slice(0, 200),
        })),
      });
    }
    await tx.professionalConflictCheck.update({ where: { id_companyId: { id: checkId, companyId } }, data: { matchesCapped: capped } });
    return kept.length;
  }

  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, id: bigint, details?: Prisma.InputJsonObject) {
    return appendAudit(tx, {
      data: { companyId: context.companyId, actorUserId: context.userId, action, entityType: "PROFESSIONAL_CONFLICT_CHECK", entityId: id.toString(), ...(details ? { details } : {}) },
    });
  }

  /** One stored row per name; aliases share their party's number. */
  static names(parties: ConflictCheckInput["parties"]): SearchedName[] {
    if (parties.length === 0 || parties.length > 50) throw new ConflictCheckError("INVALID_PARTY");
    if (!parties.some((party) => party.role === "CLIENT")) throw new ConflictCheckError("INVALID_PARTY");
    const rows: SearchedName[] = [];
    parties.forEach((party, index) => {
      const seen = new Set<string>();
      for (const [position, raw] of [party.name, ...(party.aliases ?? [])].entries()) {
        const name = raw.trim();
        const normalizedName = normalizeConflictName(name);
        if (!normalizedName) throw new ConflictCheckError("INVALID_PARTY");
        if (seen.has(normalizedName)) continue;
        seen.add(normalizedName);
        rows.push({ partyNumber: index + 1, role: party.role, name, normalizedName: normalizedName.slice(0, 200), isAlias: position > 0 });
      }
    });
    if (rows.length > 200) throw new ConflictCheckError("INVALID_PARTY");
    return rows;
  }

  private json(check: CheckRecord) {
    const freshUntil = check.decidedAt && check.status === "CLEARED" ? new Date(check.decidedAt.getTime() + CONFLICT_CHECK_VALID_DAYS * 86_400_000) : null;
    const partyNumbers = new Map(check.parties.map((party) => [party.id, party.partyNumber]));
    return {
      id: check.id.toString(),
      code: check.code,
      subject: check.subject,
      status: check.status,
      customer: check.customer ? { id: check.customer.id.toString(), code: check.customer.code, nameAr: check.customer.nameAr } : null,
      searchedAt: check.searchedAt.toISOString(),
      matchesCapped: check.matchesCapped,
      decisionReason: check.decisionReason,
      decidedById: check.decidedById?.toString() ?? null,
      decidedAt: check.decidedAt?.toISOString() ?? null,
      validUntil: freshUntil?.toISOString() ?? null,
      project: check.project ? { id: check.project.publicId, code: check.project.code } : null,
      createdById: check.createdById.toString(),
      createdAt: check.createdAt.toISOString(),
      version: check.version,
      parties: check.parties.map((party) => ({ partyNumber: party.partyNumber, role: party.role, name: party.name, isAlias: party.isAlias })),
      matches: check.matches.map((match) => ({
        partyNumber: partyNumbers.get(match.partyId)!,
        source: match.source,
        kind: match.kind,
        matchedName: match.matchedName,
        sourceRole: match.sourceParty?.role ?? null,
        sourceConflictCheck: match.sourceParty
          ? { id: match.sourceParty.conflictCheck.id.toString(), code: match.sourceParty.conflictCheck.code, subject: match.sourceParty.conflictCheck.subject, status: match.sourceParty.conflictCheck.status }
          : null,
        sourceCustomer: match.sourceCustomer ? { id: match.sourceCustomer.id.toString(), code: match.sourceCustomer.code } : null,
      })),
    };
  }
}

/**
 * Called by Professional Projects inside the transaction that opens a legal matter:
 * the check must be cleared, fresh, unused and for the same client, and it is then
 * linked to the new matter so it cannot open another one.
 */
export async function claimClearedConflictCheck(
  tx: Prisma.TransactionClient,
  input: { companyId: bigint; conflictCheckId: bigint; customerId: bigint; projectId: bigint; now: Date },
): Promise<"CONFLICT_CHECK_NOT_FOUND" | "CONFLICT_CHECK_NOT_CLEARED" | "CONFLICT_CHECK_EXPIRED" | "CONFLICT_CHECK_ALREADY_USED" | "CONFLICT_CHECK_CUSTOMER_MISMATCH" | null> {
  const rows = await tx.$queryRaw<Array<{ status: Status; customer_id: bigint | null; project_id: bigint | null; decided_at: Date | null }>>(
    Prisma.sql`SELECT status, customer_id, project_id, decided_at FROM professional_conflict_checks WHERE id=${input.conflictCheckId} AND company_id=${input.companyId} FOR UPDATE`,
  );
  const row = rows[0];
  if (!row) return "CONFLICT_CHECK_NOT_FOUND";
  if (row.status !== "CLEARED" || !row.decided_at) return "CONFLICT_CHECK_NOT_CLEARED";
  if (row.project_id !== null) return "CONFLICT_CHECK_ALREADY_USED";
  if (row.customer_id !== null && row.customer_id !== input.customerId) return "CONFLICT_CHECK_CUSTOMER_MISMATCH";
  if (input.now.getTime() - row.decided_at.getTime() > CONFLICT_CHECK_VALID_DAYS * 86_400_000) return "CONFLICT_CHECK_EXPIRED";
  await tx.professionalConflictCheck.update({
    where: { id_companyId: { id: input.conflictCheckId, companyId: input.companyId } },
    data: { projectId: input.projectId, version: { increment: 1 } },
  });
  return null;
}
