import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyDefaultChartTemplate } from "../src/accounts/default-chart-template.js";
import { activeAccountingDefaultMappingKeys } from "../src/core-accounting/default-mappings/accounting-default-mapping-registry.js";
import {
  AccountingDefaultMappingError,
  inspectAccountingDefaultMapping,
  resolveAccountingDefaultForCommand,
} from "../src/core-accounting/default-mappings/accounting-default-mappings.js";
import { createDatabase } from "../src/database.js";

const enabled = process.env.RUN_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL);
const prisma = enabled ? createDatabase(process.env.DATABASE_URL!) : null;

describe.runIf(enabled)("ADR-023 company accounting default mappings", () => {
  let companyId: bigint;

  async function cleanup(targetCompanyId: bigint) {
    await prisma!.companyAccountingDefaultMapping.deleteMany({ where: { companyId: targetCompanyId } });
    await prisma!.account.updateMany({ where: { companyId: targetCompanyId }, data: { parentAccountId: null } });
    await prisma!.account.deleteMany({ where: { companyId: targetCompanyId } });
    await prisma!.company.delete({ where: { id: targetCompanyId } });
  }

  beforeAll(async () => {
    const leaked = await prisma!.company.findMany({ where: { name: { startsWith: "DEFAULT-MAPPINGS-IT-" } }, select: { id: true } });
    for (const company of leaked) await cleanup(company.id);
    const template = await prisma!.company.findFirstOrThrow({ orderBy: { id: "asc" } });
    const company = await prisma!.company.create({
      data: {
        organizationId: template.organizationId,
        baseCurrencyId: template.baseCurrencyId,
        name: `DEFAULT-MAPPINGS-IT-${Date.now()}`,
        timezone: "Asia/Riyadh",
      },
    });
    companyId = company.id;
    await prisma!.$transaction((tx) => applyDefaultChartTemplate(tx, companyId));
  });

  afterAll(async () => {
    if (prisma && companyId) await cleanup(companyId);
    await prisma?.$disconnect();
  });

  it("seeds one eligible row per active key with the default chart", async () => {
    const rows = await prisma!.companyAccountingDefaultMapping.findMany({ where: { companyId } });
    expect(rows.map((row) => row.key).sort()).toEqual([...activeAccountingDefaultMappingKeys].sort());
    expect(rows.every((row) => row.source === "TEMPLATE_SEED" && row.version === 0)).toBe(true);
    for (const key of activeAccountingDefaultMappingKeys) {
      const state = await inspectAccountingDefaultMapping(prisma!, companyId, key);
      expect(state.status, key).toBe("CONFIGURED");
    }
    const retained = rows.find((row) => row.key === "RETAINED_EARNINGS")!;
    const account = await prisma!.account.findUniqueOrThrow({ where: { id: retained.accountId } });
    expect(account.sourceTemplateKey).toBe("retained-earnings");
  });

  it("never overwrites an existing row when the chart template is applied again", async () => {
    const capital = await prisma!.account.findFirstOrThrow({ where: { companyId, sourceTemplateKey: "capital" } });
    const key = { companyId_key: { companyId, key: "RETAINED_EARNINGS" as const } };
    const original = await prisma!.companyAccountingDefaultMapping.findUniqueOrThrow({ where: key });
    await prisma!.companyAccountingDefaultMapping.update({
      where: key,
      data: { accountId: capital.id, source: "MANUAL", version: { increment: 1 } },
    });
    await prisma!.$transaction((tx) => applyDefaultChartTemplate(tx, companyId));
    expect(await prisma!.companyAccountingDefaultMapping.findUniqueOrThrow({ where: key })).toMatchObject({
      accountId: capital.id, source: "MANUAL", version: 1,
    });
    await prisma!.companyAccountingDefaultMapping.update({
      where: key,
      data: { accountId: original.accountId, source: original.source, version: 0 },
    });
  });

  it("resolves only stored, eligible rows and keeps the account in use", async () => {
    const ref = await prisma!.$transaction((tx) => resolveAccountingDefaultForCommand(tx, companyId, "RETAINED_EARNINGS"));
    expect(ref).toMatchObject({ key: "RETAINED_EARNINGS", mappingVersion: 0 });
    await expect(prisma!.account.delete({ where: { id: ref.accountId } })).rejects.toThrow();

    const revenue = await prisma!.account.findFirstOrThrow({ where: { companyId, sourceTemplateKey: "sales-revenue" } });
    const key = { companyId_key: { companyId, key: "RETAINED_EARNINGS" as const } };
    await prisma!.companyAccountingDefaultMapping.update({ where: key, data: { accountId: revenue.id } });
    await expect(prisma!.$transaction((tx) => resolveAccountingDefaultForCommand(tx, companyId, "RETAINED_EARNINGS")))
      .rejects.toEqual(new AccountingDefaultMappingError("ACCOUNTING_DEFAULT_MAPPING_INVALID", "RETAINED_EARNINGS"));

    await prisma!.companyAccountingDefaultMapping.delete({ where: key });
    await expect(prisma!.$transaction((tx) => resolveAccountingDefaultForCommand(tx, companyId, "RETAINED_EARNINGS")))
      .rejects.toEqual(new AccountingDefaultMappingError("ACCOUNTING_DEFAULT_MAPPING_REQUIRED", "RETAINED_EARNINGS"));
    expect(await inspectAccountingDefaultMapping(prisma!, companyId, "RETAINED_EARNINGS")).toEqual({
      status: "UNMAPPED", key: "RETAINED_EARNINGS",
    });
  });
});
