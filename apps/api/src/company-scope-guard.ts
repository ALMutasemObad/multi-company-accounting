import { appendFileSync } from "node:fs";
import { Prisma } from "@prisma/client";

/**
 * Company isolation guard.
 *
 * Every model that carries `companyId` is tenant data. A query on one of these models must name
 * the company it reads or writes, either in `where` (directly, in an AND branch, or through a
 * compound unique key that contains companyId) or in `data` for creates. The guard is a safety
 * net for that convention, not a replacement for it: services still scope their own queries.
 *
 * Modes (MCAP_COMPANY_SCOPE_GUARD): "off" (default), "report" (append violations to
 * MCAP_COMPANY_SCOPE_GUARD_REPORT), "enforce" (throw).
 */
export type CompanyScopeGuardMode = "off" | "report" | "enforce";

export const companyScopedModels: ReadonlySet<string> = new Set(
  Prisma.dmmf.datamodel.models
    .filter((model) => model.fields.some((field) => field.name === "companyId"))
    .map((model) => model.name),
);

const whereOperations = new Set([
  "findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow", "findMany",
  "count", "aggregate", "groupBy", "update", "updateMany", "updateManyAndReturn",
  "delete", "deleteMany", "upsert",
]);
const dataOperations = new Set(["create", "createMany", "createManyAndReturn", "upsert"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function whereNamesCompany(where: unknown): boolean {
  if (!isRecord(where)) return false;
  for (const [key, value] of Object.entries(where)) {
    if (key === "companyId" && value !== undefined) return true;
    if (key.includes("companyId") && isRecord(value) && value.companyId !== undefined) return true;
    if (key === "AND") {
      const branches = Array.isArray(value) ? value : [value];
      if (branches.some(whereNamesCompany)) return true;
    }
  }
  return false;
}

function dataNamesCompany(data: unknown): boolean {
  if (Array.isArray(data)) return data.length > 0 && data.every(dataNamesCompany);
  if (!isRecord(data)) return false;
  if (data.companyId !== undefined) return true;
  return isRecord(data.company) && (isRecord(data.company.connect) || isRecord(data.company.create));
}

export function companyScopeViolation(model: string, operation: string, args: unknown): string | null {
  if (!companyScopedModels.has(model)) return null;
  const input = isRecord(args) ? args : {};
  if (whereOperations.has(operation) && !whereNamesCompany(input.where)) return "where";
  if (dataOperations.has(operation)) {
    const data = operation === "upsert" ? input.create : input.data;
    if (!dataNamesCompany(data)) return "data";
  }
  return null;
}

function callerFrame(stack: string): string {
  const frame = stack.split("\n").slice(1)
    .find((line) => /\/apps\/api\/(src|tests|prisma)\//u.test(line) && !line.includes("company-scope-guard"));
  return (frame ?? "unknown").trim().replace(/^at\s+/u, "").replace(/\(?[^ ]*\/apps\/api\//u, "").replace(/\)$/u, "");
}

export function companyScopeGuardMode(value = process.env.MCAP_COMPANY_SCOPE_GUARD): CompanyScopeGuardMode {
  return value === "report" || value === "enforce" ? value : "off";
}

const delegateNames = new Map(
  [...companyScopedModels].map((model) => [model.charAt(0).toLowerCase() + model.slice(1), model]),
);
const operations = new Set([...whereOperations, ...dataOperations]);

/**
 * Wraps a client (or transaction client) so every model call is checked synchronously, while the
 * caller's stack is still available. Interactive transactions hand their callback a wrapped client.
 */
export function withCompanyScopeGuard<T extends object>(
  client: T,
  mode: CompanyScopeGuardMode = companyScopeGuardMode(),
  reportFile = process.env.MCAP_COMPANY_SCOPE_GUARD_REPORT,
): T {
  if (mode === "off") return client;
  const check = (model: string, operation: string, args: unknown) => {
    const violation = companyScopeViolation(model, operation, args);
    if (!violation) return;
    const previousLimit = Error.stackTraceLimit;
    Error.stackTraceLimit = 30;
    const stack = new Error().stack ?? "";
    Error.stackTraceLimit = previousLimit;
    const message = `${model}.${operation} without companyId in ${violation} at ${callerFrame(stack)}`;
    if (mode === "enforce") throw new Error(`Company scope guard: ${message}`);
    if (reportFile) appendFileSync(reportFile, `${message}\n`);
  };
  const wrapDelegate = (delegate: object, model: string) => new Proxy(delegate, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof property !== "string" || typeof value !== "function" || !operations.has(property)) return value;
      return (args: unknown, ...rest: unknown[]) => {
        check(model, property, args);
        return (value as (...input: unknown[]) => unknown).call(target, args, ...rest);
      };
    },
  });
  const wrapClient = <C extends object>(target: C): C => new Proxy(target, {
    get(inner, property, receiver) {
      const value = Reflect.get(inner, property, receiver);
      if (typeof property === "string" && delegateNames.has(property) && typeof value === "object" && value !== null) {
        return wrapDelegate(value, delegateNames.get(property)!);
      }
      if (property === "$transaction" && typeof value === "function") {
        return (input: unknown, ...rest: unknown[]) => {
          const wrapped = typeof input === "function"
            ? (tx: object) => (input as (client: object) => unknown)(wrapClient(tx))
            : input;
          return (value as (...args: unknown[]) => unknown).call(inner, wrapped, ...rest);
        };
      }
      return typeof value === "function" ? value.bind(inner) : value;
    },
  });
  return wrapClient(client);
}
