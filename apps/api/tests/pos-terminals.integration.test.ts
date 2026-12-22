import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { ensureHeadOfficeBranch } from "../src/branches/branch-reference.js";
import { createDatabase } from "../src/database.js";
import type { ActorContext } from "../src/platform/actor-context.js";
import { PrismaPosShiftTreasuryAdapter } from "../src/pos/adapters/prisma-pos-shift-treasury-adapter.js";
import { PrismaPosTerminalReferenceAdapter } from "../src/pos/adapters/prisma-pos-terminal-reference-adapter.js";
import { PosTerminalService } from "../src/pos/pos-terminal-service.js";
import { PosShiftService } from "../src/pos/shift-service.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;
const prefix = "IT-TRM-";
const cashierEmail = "it-terminal-cashier@test.invalid";

describe.runIf(enabled)("POS terminals with MariaDB (ADR-107)", () => {
  const db = prisma!;
  let context: ActorContext;
  let companyId: bigint;
  let headOffice: bigint;
  let otherBranch: bigint;
  let cashierId: bigint;
  const ids: Record<string, bigint> = {};
  let keys = 0;
  const run = crypto.randomUUID();
  const key = () => `it-terminal-${run}-${++keys}`;

  async function clean() {
    const drawers = { companyId, cashBankAccount: { code: { startsWith: prefix } } };
    const operation = { in: ["CREATE_POS_TERMINAL", "UPDATE_POS_TERMINAL", "OPEN_POS_SHIFT", "CLOSE_POS_SHIFT"] };
    await db.posOpenShift.deleteMany({ where: drawers });
    await db.posShift.deleteMany({ where: drawers });
    await db.posTerminal.deleteMany({ where: drawers });
    await db.idempotencyRecord.deleteMany({ where: { companyId, operation } });
    await db.auditLog.deleteMany({ where: { companyId, entityType: "POS_TERMINAL" } });
    await db.userBranchAccess.deleteMany({ where: { companyId, assignment: { user: { emailNormalized: cashierEmail } } } });
    await db.cashBankAccount.deleteMany({ where: { companyId, code: { startsWith: prefix } } });
    await db.warehouse.deleteMany({ where: { companyId, code: { startsWith: prefix } } });
    await db.branch.deleteMany({ where: { companyId, code: "BR-990107" } });
    await db.account.deleteMany({ where: { companyId, code: { startsWith: prefix } } });
    await db.userCompany.deleteMany({ where: { companyId, user: { emailNormalized: cashierEmail } } });
    await db.user.deleteMany({ where: { emailNormalized: cashierEmail } });
  }

  beforeAll(async () => {
    const user = await db.user.findUniqueOrThrow({ where: { emailNormalized: "admin@mcap.local" } });
    companyId = (await db.userCompany.findFirstOrThrow({ where: { userId: user.id, isActive: true } })).companyId;
    context = { userId: user.id, companyId, sessionId: null } as unknown as ActorContext;
    await clean();
    headOffice = await db.$transaction((tx) => ensureHeadOfficeBranch(tx, companyId));
    otherBranch = (await db.branch.create({ data: { companyId, code: "BR-990107", nameAr: "فرع المحطات" } })).id;
    cashierId = (await db.user.create({ data: { emailNormalized: cashierEmail, displayName: "IT terminal cashier" } })).id;
    await db.userCompany.create({ data: { companyId, userId: cashierId } });
    const accountTypeId = (await db.accountType.findFirstOrThrow({ where: { class: "ASSET" } })).id;
    for (const [name, branchId, accountType] of [["A", headOffice, "CASH"], ["B", otherBranch, "CASH"], ["SHARED", null, "CASH"], ["BANK", null, "BANK"]] as const) {
      const ledger = await db.account.create({ data: { companyId, accountTypeId, code: `${prefix}${name}-GL`, nameAr: name, level: 1, allowsPosting: true } });
      ids[name] = (await db.cashBankAccount.create({ data: { companyId, branchId, ledgerAccountId: ledger.id, accountType, code: prefix + name, nameAr: name } })).id;
    }
    ids.whA = (await db.warehouse.create({ data: { companyId, branchId: headOffice, code: `${prefix}WHA`, nameAr: "مستودع أ" } })).id;
    ids.whB = (await db.warehouse.create({ data: { companyId, branchId: otherBranch, code: `${prefix}WHB`, nameAr: "مستودع ب" } })).id;
  });

  afterAll(async () => {
    await clean();
    await db.$disconnect();
  });

  it("files a terminal under its warehouse's branch, keeps one terminal per drawer and links shifts to it", async () => {
    const terminals = new PosTerminalService(db, new PrismaPosTerminalReferenceAdapter());
    const shifts = new PosShiftService(db, new PrismaPosShiftTreasuryAdapter(), { post: async () => { throw new Error("no variance expected"); } });
    const input = (warehouse: string, drawer: string) => ({ nameAr: "كاشير", nameEn: null, warehouseId: ids[warehouse]!, cashBankAccountId: ids[drawer]! });

    await expect(terminals.create(context, input("whA", "BANK"), key())).rejects.toMatchObject({ reason: "INVALID_TERMINAL_CASH_ACCOUNT" });
    await expect(terminals.create(context, input("whB", "A"), key())).rejects.toMatchObject({ reason: "TERMINAL_BRANCH_MISMATCH" });

    const replayKey = key();
    const [first, replay] = await Promise.all([terminals.create(context, input("whA", "A"), replayKey), terminals.create(context, input("whA", "A"), replayKey)]);
    expect(replay).toEqual(first);
    expect(first).toMatchObject({ code: expect.stringMatching(/^POS-\d{6}$/u), branch: { id: headOffice.toString() }, isActive: true, version: 1 });
    await expect(terminals.create(context, input("whA", "A"), key())).rejects.toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    const second = await terminals.create(context, input("whB", "SHARED"), key());
    expect(second.branch.id).toBe(otherBranch.toString());

    // A shift opened on the drawer carries the terminal, and blocks moving or stopping it.
    const shift = await shifts.open(context, { cashBankAccountId: ids.A!, openingFloat: "10.0000" }, key());
    expect(shift.terminal).toMatchObject({ id: first.id, code: first.code });
    const change = (patch: object) => terminals.update(context, BigInt(first.id), { ...input("whA", "A"), isActive: true, version: 1, ...patch }, key());
    await expect(change({ isActive: false })).rejects.toMatchObject({ reason: "TERMINAL_SHIFT_OPEN" });
    await expect(change({ warehouseId: ids.whB!, cashBankAccountId: ids.B! })).rejects.toMatchObject({ reason: "TERMINAL_SHIFT_OPEN" });
    const renamed = await change({ nameAr: "كاشير المدخل" });
    expect(renamed).toMatchObject({ nameAr: "كاشير المدخل", version: 2 });
    await expect(change({ nameAr: "قديم" })).rejects.toMatchObject({ reason: "VERSION_CONFLICT" });

    await shifts.close(context, BigInt(shift.id), { countedCash: "10.0000" }, key());
    const moved = await change({ warehouseId: ids.whB!, cashBankAccountId: ids.B!, version: 2 });
    expect(moved).toMatchObject({ branch: { id: otherBranch.toString() }, version: 3 });
    // History keeps the terminal the shift was opened on.
    expect((await shifts.get(context, BigInt(shift.id))).terminal?.id).toBe(first.id);
    // A drawer without a terminal still opens a shift, as before.
    const plain = await shifts.open(context, { cashBankAccountId: ids.A!, openingFloat: "0.0000" }, key());
    expect(plain.terminal).toBeNull();

    await terminals.update(context, BigInt(second.id), { ...input("whB", "SHARED"), isActive: false, version: 1 }, key());
    const mine = (rows: Array<{ id: string }>) => rows.map(({ id }) => id).filter((id) => id === first.id || id === second.id);
    expect(mine(await terminals.list(context, false))).toEqual([first.id, second.id]);
    expect(mine(await terminals.list(context, true))).toEqual([first.id]);

    // A user limited to the head office neither sees nor changes the other branch's terminals.
    await db.userBranchAccess.create({ data: { companyId, userId: cashierId, branchId: headOffice } });
    const limited = { ...context, userId: cashierId };
    expect(mine(await terminals.list(limited, false))).toEqual([]);
    await expect(terminals.update(limited, BigInt(first.id), { ...input("whB", "B"), isActive: true, version: 3 }, key())).rejects.toMatchObject({ reason: "BRANCH_ACCESS_DENIED" });
  });
});
