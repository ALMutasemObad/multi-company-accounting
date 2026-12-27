import { Prisma, type PrismaClient } from "@prisma/client";
import { appendAudit } from "../audit/prisma-audit-append-adapter.js";
import type { ActorContext } from "../platform/actor-context.js";
import { calculateCosting } from "./calculation-engine.js";
import { CostingCalculationError } from "./calculation-errors.js";
import type {
  CalculatedLine,
  CostingCalculationInput,
  CostingCalculationResult,
  CostingLineInput,
  SensitivityAdjustment,
} from "./calculation-types.js";

/**
 * ADR-061: the costing calculator's API side. A preview runs the pure engine
 * and saves nothing. A cost card stores the request the user built (flat lines
 * linked by parentClientLineId) and recomputes its result on every read; only
 * a summary is kept for lists. Nothing here posts, moves stock or sets prices.
 */
export type CostingCardErrorReason = "NOT_FOUND" | "VERSION_CONFLICT" | "ARCHIVED";

export class CostingCardError extends Error {
  constructor(public readonly reason: CostingCardErrorReason) {
    super(reason);
  }
}

type DecimalText = string;

export type CostingPreviewLineRequest = Omit<CostingLineInput, "id" | "childLines"> & {
  clientLineId: string;
  parentClientLineId?: string | null | undefined;
};

export type CostingSensitivityAdjustmentRequest = Omit<SensitivityAdjustment, "lineId"> & {
  clientLineId: string;
};

export type CostingPreviewRequest = Omit<
  CostingCalculationInput,
  "lines" | "sensitivity"
> & {
  lines: CostingPreviewLineRequest[];
  sensitivity?:
    | Array<{
        id: string;
        label: string;
        adjustments?: CostingSensitivityAdjustmentRequest[] | undefined;
        outputQuantity?: DecimalText | undefined;
        pricingRate?: DecimalText | undefined;
      }>
    | undefined;
};

export type CostingCardInput = {
  name: string;
  notes?: string | null | undefined;
  calculation: CostingPreviewRequest;
};

export type CostingCardUpdate = {
  version: number;
  name?: string | undefined;
  notes?: string | null | undefined;
  calculation?: CostingPreviewRequest | undefined;
};

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined && entry !== null),
  ) as T;
}

/**
 * Converts the flat request lines into the engine's BOM tree. Unknown parents
 * are rejected, and a cycle (lines that never reach a root) is a BOM cycle.
 */
export function costingRequestToEngine(request: CostingPreviewRequest): CostingCalculationInput {
  const byId = new Map<string, CostingPreviewLineRequest>();
  for (const line of request.lines) {
    if (byId.has(line.clientLineId)) {
      throw new CostingCalculationError("COSTING_DUPLICATE_LINE_ID", "lines", {
        lineId: line.clientLineId,
      });
    }
    byId.set(line.clientLineId, line);
  }
  const children = new Map<string, CostingPreviewLineRequest[]>();
  const roots: CostingPreviewLineRequest[] = [];
  for (const line of request.lines) {
    const parentId = line.parentClientLineId ?? null;
    if (parentId === null) {
      roots.push(line);
      continue;
    }
    if (!byId.has(parentId)) {
      throw new CostingCalculationError("COSTING_INVALID_INPUT", "lines", {
        lineId: line.clientLineId,
        reason: "UNKNOWN_PARENT_LINE",
      });
    }
    children.set(parentId, [...(children.get(parentId) ?? []), line]);
  }
  let visited = 0;
  const build = (line: CostingPreviewLineRequest, ancestors: ReadonlySet<string>): CostingLineInput => {
    if (ancestors.has(line.clientLineId)) {
      throw new CostingCalculationError("COSTING_BOM_CYCLE", "lines", { lineId: line.clientLineId });
    }
    visited += 1;
    const next = new Set(ancestors).add(line.clientLineId);
    const childLines = (children.get(line.clientLineId) ?? []).map((child) => build(child, next));
    const { clientLineId, parentClientLineId: _parent, ...rest } = line;
    return {
      ...withoutUndefined(rest),
      id: clientLineId,
      ...(childLines.length > 0 ? { childLines } : {}),
    } as CostingLineInput;
  };
  const lines = roots.map((line) => build(line, new Set()));
  if (visited !== request.lines.length) {
    throw new CostingCalculationError("COSTING_BOM_CYCLE", "lines");
  }
  return withoutUndefined({
    calculationVersion: request.calculationVersion,
    objectKind: request.objectKind,
    currencyCode: request.currencyCode,
    outputQuantity: request.outputQuantity,
    outputUnitLabel: request.outputUnitLabel,
    lines,
    pricing: request.pricing ? withoutUndefined(request.pricing) : undefined,
    breakEven: request.breakEven ? withoutUndefined(request.breakEven) : undefined,
    sensitivity: request.sensitivity?.map((scenario) =>
      withoutUndefined({
        id: scenario.id,
        label: scenario.label,
        outputQuantity: scenario.outputQuantity,
        pricingRate: scenario.pricingRate,
        adjustments: scenario.adjustments?.map(({ clientLineId, ...rest }) => ({
          ...withoutUndefined(rest),
          lineId: clientLineId,
        })),
      }),
    ),
  }) as CostingCalculationInput;
}

/** Flattens the engine's line tree back to the request's flat shape. */
export function flattenCalculatedLines(lines: readonly CalculatedLine[]) {
  const flattened: Array<Record<string, unknown>> = [];
  const visit = (line: CalculatedLine, parentClientLineId: string | null, depth: number) => {
    const { id, children, ...rest } = line;
    flattened.push({ clientLineId: id, parentClientLineId, depth, ...rest });
    for (const child of children) visit(child, id, depth + 1);
  };
  for (const line of lines) visit(line, null, 0);
  return flattened;
}

export function costingResultJson(request: CostingPreviewRequest, result: CostingCalculationResult) {
  return {
    ...result,
    currencyCode: request.currencyCode,
    lines: flattenCalculatedLines(result.lines),
  };
}

type CostingCardRecord = Prisma.CostingCardGetPayload<Record<string, never>>;

/** Pure preview: runs the engine on the request alone. No database, no company. */
export function previewCosting(request: CostingPreviewRequest) {
  return costingResultJson(request, calculateCosting(costingRequestToEngine(request)));
}

export class CostingCardService {
  constructor(private readonly prisma: PrismaClient) {}

  preview(request: CostingPreviewRequest) {
    return previewCosting(request);
  }

  async list(
    context: ActorContext,
    input: {
      page: number;
      pageSize: number;
      status?: "ACTIVE" | "ARCHIVED" | undefined;
      search?: string | undefined;
    },
  ) {
    const where: Prisma.CostingCardWhereInput = {
      companyId: context.companyId,
      status: input.status ?? "ACTIVE",
      ...(input.search ? { name: { contains: input.search } } : {}),
    };
    return this.prisma.$transaction(async (tx) => ({
      data: await tx.costingCard.findMany({
        where,
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
      total: await tx.costingCard.count({ where }),
    }));
  }

  async get(context: ActorContext, id: bigint) {
    const card = await this.prisma.costingCard.findFirst({ where: { id, companyId: context.companyId } });
    if (!card) throw new CostingCardError("NOT_FOUND");
    return card;
  }

  async create(context: ActorContext, input: CostingCardInput) {
    const computed = this.compute(input.calculation);
    return this.prisma.$transaction(async (tx) => {
      const card = await tx.costingCard.create({
        data: {
          companyId: context.companyId,
          name: input.name,
          notes: input.notes ?? null,
          ...computed,
          createdById: context.userId,
          updatedById: context.userId,
        },
      });
      await this.audit(tx, context, "COSTING_CARD_CREATED", card.id);
      return card;
    });
  }

  async update(context: ActorContext, id: bigint, input: CostingCardUpdate) {
    const computed = input.calculation ? this.compute(input.calculation) : {};
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.costingCard.findFirst({ where: { id, companyId: context.companyId } });
      if (!current) throw new CostingCardError("NOT_FOUND");
      if (current.status === "ARCHIVED") throw new CostingCardError("ARCHIVED");
      if (current.version !== input.version) throw new CostingCardError("VERSION_CONFLICT");
      const changed = await tx.costingCard.updateMany({
        where: { id, companyId: context.companyId, version: input.version, status: "ACTIVE" },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          ...computed,
          updatedById: context.userId,
          version: { increment: 1 },
        },
      });
      if (changed.count !== 1) throw new CostingCardError("VERSION_CONFLICT");
      await this.audit(tx, context, "COSTING_CARD_UPDATED", id);
      return tx.costingCard.findUniqueOrThrow({ where: { id, companyId: context.companyId } });
    });
  }

  async setArchived(context: ActorContext, id: bigint, version: number, archived: boolean) {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.costingCard.findFirst({ where: { id, companyId: context.companyId } });
      if (!current) throw new CostingCardError("NOT_FOUND");
      if (current.version !== version) throw new CostingCardError("VERSION_CONFLICT");
      const changed = await tx.costingCard.updateMany({
        where: { id, companyId: context.companyId, version },
        data: {
          status: archived ? "ARCHIVED" : "ACTIVE",
          updatedById: context.userId,
          version: { increment: 1 },
        },
      });
      if (changed.count !== 1) throw new CostingCardError("VERSION_CONFLICT");
      await this.audit(tx, context, archived ? "COSTING_CARD_ARCHIVED" : "COSTING_CARD_RESTORED", id);
      return tx.costingCard.findUniqueOrThrow({ where: { id, companyId: context.companyId } });
    });
  }

  /** The card's saved request and its freshly computed result. */
  static detailJson(card: CostingCardRecord) {
    const calculation = card.inputSnapshot as unknown as CostingPreviewRequest;
    return {
      ...CostingCardService.json(card),
      calculation,
      result: costingResultJson(calculation, calculateCosting(costingRequestToEngine(calculation))),
    };
  }

  static json(card: CostingCardRecord) {
    return {
      id: card.id.toString(),
      name: card.name,
      objectKind: card.objectKind,
      currencyCode: card.currencyCode,
      calculationVersion: card.calculationVersion,
      inputHash: card.inputHash,
      fullCostPerOutput: card.fullCostPerOutput.toFixed(4),
      priceExTaxPerOutput: card.priceExTaxPerOutput?.toFixed(4) ?? null,
      notes: card.notes,
      status: card.status,
      version: card.version,
      createdById: card.createdById.toString(),
      updatedById: card.updatedById.toString(),
      createdAt: card.createdAt.toISOString(),
      updatedAt: card.updatedAt.toISOString(),
    };
  }

  private compute(calculation: CostingPreviewRequest) {
    const result = calculateCosting(costingRequestToEngine(calculation));
    return {
      objectKind: calculation.objectKind,
      currencyCode: calculation.currencyCode,
      calculationVersion: calculation.calculationVersion,
      inputSnapshot: calculation as unknown as Prisma.InputJsonValue,
      inputHash: result.inputHash,
      fullCostPerOutput: new Prisma.Decimal(result.layers.fullPerOutput),
      priceExTaxPerOutput: result.pricing ? new Prisma.Decimal(result.pricing.priceExTaxPerOutput) : null,
    };
  }

  private audit(tx: Prisma.TransactionClient, context: ActorContext, action: string, id: bigint) {
    return appendAudit(tx, {
      data: {
        companyId: context.companyId,
        actorUserId: context.userId,
        action,
        entityType: "COSTING_CARD",
        entityId: id.toString(),
      },
    });
  }
}
