import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const script = await readFile(new URL("../ci/database-upgrade-compatibility.sh", import.meta.url), "utf8");
const workflow = await readFile(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
const engineGate = await readFile(new URL("../ci/upgrade-engine-gate.sh", import.meta.url), "utf8");
const inventoryCostingMigration = await readFile(
  new URL("../../apps/api/prisma/migrations/20260826190000_inventory_weighted_average_costing/migration.sql", import.meta.url),
  "utf8",
);
const settlementFxMigration = await readFile(
  new URL("../../apps/api/prisma/migrations/20260826230000_realized_fx_settlements/migration.sql", import.meta.url),
  "utf8",
);

test("upgrade compatibility starts from a pinned production ancestor and populated fixtures", () => {
  assert.match(script, /PRODUCTION_BASELINE_COMMIT/u);
  assert.match(script, /PRODUCTION_BASELINE_MIGRATION_COUNT/u);
  assert.match(script, /merge-base --is-ancestor/u);
  assert.match(script, /git -C "\$workspace" archive/u);
  assert.match(script, /aligning the disposable baseline test's engine allowlist with the pinned deployed host/u);
  assert.match(script, /Expected exactly one historical engine allowlist in the disposable deployed-baseline test/u);
  assert.match(script, /npm ci/u);
  assert.match(script, /npm run prisma:generate/u);
  assert.match(script, /"\$baseline_tsx" prisma\/seed\.ts/u);
  assert.match(script, /"\$baseline_tsx" prisma\/demo-seed\.ts/u);

  const baselineMigration = script.indexOf('"$baseline_prisma" migrate deploy --config prisma.config.ts');
  const candidateUpgrade = script.indexOf('cd "$workspace/apps/api"');
  assert.ok(baselineMigration > 0);
  assert.ok(candidateUpgrade > baselineMigration, "candidate migrations must follow the populated production baseline");
});

test("upgrade compatibility proves the unchanged baseline before any candidate migration", () => {
  const baselineFixtures = script.indexOf('"$baseline_tsx" prisma/demo-seed.ts');
  const baselineTests = script.indexOf('"$baseline_vitest" run --no-file-parallelism');
  const sentinel = script.indexOf('log "recording an Inventory sentinel');
  const candidateUpgrade = script.indexOf('cd "$workspace/apps/api"');
  assert.ok(baselineTests > baselineFixtures);
  assert.ok(sentinel > baselineTests);
  assert.ok(candidateUpgrade > sentinel);
  assert.match(script, /proving the unchanged baseline on its own schema before candidate migrations/u);
  assert.ok(
    script.indexOf('log "recording the deployed R2 Inventory sentinel before baseline compatibility tests"')
      < script.indexOf('log "proving the unchanged baseline on its own schema before candidate migrations"'),
    "the deployed baseline's filtered upgrade-mode test requires its existing-schema sentinel first",
  );
  assert.equal(script.match(/"\$baseline_vitest" run --no-file-parallelism/g)?.length, 2);
  assert.doesNotMatch(script, /--retry|--exclude|--testNamePattern/u);
  assert.match(script, /prepare-deployed-upgrade/u);
  assert.match(script, /tests\/selling-profile\.integration\.test\.ts --no-file-parallelism/u);
});

test("upgrade compatibility proves the previous application on the advanced schema", () => {
  const candidateUpgrade = script.indexOf('cd "$workspace/apps/api"');
  const previousTests = script.lastIndexOf('"$baseline_vitest" run --no-file-parallelism');
  const previousRuntime = script.indexOf("node apps/api/dist/server.js");
  assert.ok(previousTests > candidateUpgrade);
  assert.ok(previousRuntime > previousTests);
  assert.match(script, /127\.0\.0\.1:3101\/ready/u);
  assert.match(script, /runtime_media_directory=\$\(mktemp -d "\$\{RUNNER_TEMP:-\/tmp\}\/mcap-upgrade-media\.XXXXXXXX"\)/u);
  assert.match(script, /MEDIA_ROOT="\$runtime_media_directory"/u);
  assert.match(script, /RATE_LIMIT_IDENTITY_SECRET=CI-only-upgrade-runtime-rate-limit-secret-2026/u);
  assert.match(script, /api_shutdown_completed/u);
  assert.doesNotMatch(script, /migrate reset|db push/u);
});

test("CI runs the upgrade gate on both supported release engines", () => {
  assert.match(workflow, /migration-upgrade-compatibility:/u);
  assert.match(workflow, /fetch-depth: 0/u);
  assert.match(workflow, /MariaDB 10\.11/u);
  assert.match(workflow, /MySQL 8\.4/u);
  assert.equal(workflow.match(/bash scripts\/ci\/upgrade-engine-gate\.sh/gu)?.length, 3);
  assert.match(engineGate, /bash scripts\/ci\/database-upgrade-compatibility\.sh/u);
  assert.match(
    workflow,
    /needs: \[hosting-compatibility, migration-upgrade-compatibility, verify\]/u,
    "staging deployment must wait for the populated upgrade gate",
  );
  assert.match(
    workflow,
    /shellcheck --shell=bash --severity=warning[\s\S]*scripts\/ci\/database-upgrade-compatibility\.sh/u,
  );
});

test("expand migrations preserve writes from the previous production application", () => {
  assert.match(inventoryCostingMigration, /unit_cost_base` DECIMAL\(19,8\) NOT NULL DEFAULT 0\.00000000/u);
  assert.match(inventoryCostingMigration, /total_cost_base` DECIMAL\(19,4\) NOT NULL DEFAULT 0\.0000/u);
  assert.match(inventoryCostingMigration, /is_cost_initialized` BOOLEAN NOT NULL DEFAULT FALSE/u);
  assert.doesNotMatch(
    inventoryCostingMigration,
    /MODIFY `is_valuation_initialized` BOOLEAN NOT NULL DEFAULT TRUE/u,
    "an old writer must not silently mark newly stocked balances as valued",
  );

  assert.match(settlementFxMigration, /original_base_amount` DECIMAL\(19,4\) NOT NULL DEFAULT 0\.0000/u);
  assert.match(settlementFxMigration, /outstanding_base_amount` DECIMAL\(19,4\) NOT NULL DEFAULT 0\.0000/u);
  assert.match(settlementFxMigration, /`original_base_amount` = 0 AND `outstanding_base_amount` = 0/u);
  assert.doesNotMatch(
    settlementFxMigration,
    /CREATE TRIGGER/u,
    "shared-host migration users must not require SUPER or trusted function creators",
  );
});
