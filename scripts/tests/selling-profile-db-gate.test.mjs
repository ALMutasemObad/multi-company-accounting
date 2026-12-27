import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { parseDocument } from 'yaml';
import {
  prepareUpgrade, r2Migration, validateEnvironment, verifyEngine, verifyTestReport, verifyUpgradedSentinel,
} from '../ci/selling-profile-db-gate.mjs';

const environment = {
  RUN_R2_DB_TESTS: 'true',
  DATABASE_URL: 'mysql://fixture:fixture@127.0.0.1:3306/test_mcap_finance',
  R2_DATABASE_URL: 'mysql://fixture:fixture@127.0.0.1:3306/test_mcap_finance',
  R2_DB_MIGRATION_MODE: 'fresh', EXPECTED_DATABASE_VERSION_PREFIX: '8.4.',
  R2_DB_GATE_ARTIFACT_DIR: 'tmp/ci/r2-db-gate',
};

test('R2 gate requires explicit opt-in, a dedicated loopback URL, matching migration target and mode', () => {
  assert.equal(validateEnvironment(environment).mode, 'fresh');
  for (const overrides of [
    { RUN_R2_DB_TESTS: 'false' }, { RUN_R2_DB_TESTS: undefined }, { R2_DATABASE_URL: undefined },
    { R2_DB_MIGRATION_MODE: undefined }, { R2_DB_MIGRATION_MODE: 'prod' },
    { EXPECTED_DATABASE_VERSION_PREFIX: undefined }, { R2_DB_GATE_ARTIFACT_DIR: undefined },
    { DATABASE_URL: 'mysql://fixture:fixture@127.0.0.1:3306/test_other' },
  ]) assert.throws(() => validateEnvironment({ ...environment, ...overrides }));
  for (const url of [
    'not a URL', 'postgres://fixture:fixture@127.0.0.1/test_fixture',
    'mysql://fixture:fixture@127.0.0.1/mcap_finance_test', 'mysql://fixture:fixture@127.0.0.1/test_',
    'mysql://fixture:fixture@127.0.0.1/test_fixture%2fproduction',
    'mysql://fixture:fixture@127.0.0.1/test_fixture?socket=/private/database.sock',
    'mysql://fixture:fixture@hosting.example/test_fixture',
  ]) assert.throws(() => validateEnvironment({ ...environment, DATABASE_URL: url, R2_DATABASE_URL: url }));
});

test('the CLI refuses missing opt-in before any driver connection or fixture work', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../ci/selling-profile-db-gate.mjs', import.meta.url)), 'run'],
    { env: { ...environment, RUN_R2_DB_TESTS: 'false' }, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /must be explicitly enabled/);
  assert.doesNotMatch(result.stderr, /mysql:\/\//);
});

test('engine firewall accepts only supported releases and the exact CI matrix family', async () => {
  for (const [version, prefix] of [['10.11.11-MariaDB-ubu2204', '10.11.11-MariaDB'], ['11.4.13-MariaDB-cll-lve-log', '11.4.13-MariaDB'], ['8.4.11', '8.4.']]) {
    assert.equal(await verifyEngine({ query: async () => [{ version }] }, prefix), version);
  }
  for (const [version, prefix] of [['10.4.32-MariaDB', '10.4.'], ['8.0.41', '8.0.'], ['8.4.11', '10.11.11-MariaDB']]) {
    await assert.rejects(verifyEngine({ query: async () => [{ version }] }, prefix));
  }
});

const sentinel = { id: '91', company_id: '7', unit_of_measure_id: '90', code: 'ITM-900000000001',
  name_ar: 'R2 upgrade sentinel', version: '0', is_active: '1' };
function fakeDatabase(options = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.includes('FROM _prisma_migrations')) return options.migrations ?? [
        { migration_name: '20260824200000_inventory_item_catalog', finished_at: new Date(), rolled_back_at: null },
      ];
      if (sql.includes('information_schema.tables')) return [{ count: options.tableCount ?? 0n }];
      if (sql.includes('FROM companies')) return options.emptyCompany ? [] : [{ id: 7n }];
      if (sql.startsWith('INSERT INTO units_of_measure')) return { insertId: 90n };
      if (sql.startsWith('INSERT INTO inventory_items')) {
        if (options.failInsert) throw new Error('fixture insert failed');
        return { insertId: 91n };
      }
      if (sql.includes('FROM inventory_items')) return options.itemMissing ? [] : [options.sentinel ?? sentinel];
      if (sql.includes('FROM sales_item_selling_profiles')) return [{ count: options.profileCount ?? 0n }];
      throw new Error(`Unexpected query: ${sql}`);
    },
    async beginTransaction() { calls.push({ sql: 'BEGIN' }); },
    async commit() { calls.push({ sql: 'COMMIT' }); },
    async rollback() { calls.push({ sql: 'ROLLBACK' }); },
  };
}

test('upgrade fixture proves baseline history and absent R2 table before writing a real Inventory row', async () => {
  const connection = fakeDatabase();
  const receipt = await prepareUpgrade(connection, '1');
  assert.deepEqual(receipt, { migration: r2Migration, baselineMigrationCount: 1, r2TableAbsentBeforeMigration: true, sentinel });
  const queries = connection.calls.map((call) => call.sql);
  const tableCheck = queries.findIndex((sql) => sql.includes('information_schema.tables'));
  const insert = queries.findIndex((sql) => sql.startsWith('INSERT INTO inventory_items'));
  assert.ok(tableCheck >= 0 && insert > tableCheck);
  assert.equal(queries.at(-1), 'COMMIT');
  const itemWrite = connection.calls[insert];
  assert.deepEqual(itemWrite.values, [7n, 90n, 'ITM-900000000001', 'R2 upgrade sentinel']);
  assert.match(itemWrite.values[2], /^ITM-[0-9]+$/u, 'the pre-upgrade fixture must satisfy the old response contract');
  assert.ok(itemWrite.sql.includes('VALUES (?, ?, ?, ?,'), 'fixture values must remain parameterized');
});

test('sentinel preparation fails closed before writes on wrong, partial, empty or already advanced baselines', async () => {
  for (const options of [
    { tableCount: 1n }, { emptyCompany: true }, { migrations: [] },
    { migrations: [{ migration_name: r2Migration, finished_at: new Date(), rolled_back_at: null }] },
    { migrations: [{ migration_name: '20260824200000_inventory_item_catalog', finished_at: null, rolled_back_at: null }] },
  ]) {
    const connection = fakeDatabase(options);
    await assert.rejects(prepareUpgrade(connection, '1'));
    assert.ok(!connection.calls.some((call) => call.sql.startsWith('INSERT')));
  }
  await assert.rejects(prepareUpgrade(fakeDatabase(), undefined));
});

test('a failed sentinel insert rolls back both fixture rows', async () => {
  const connection = fakeDatabase({ failInsert: true });
  await assert.rejects(prepareUpgrade(connection, '1'), /fixture insert failed/);
  assert.equal(connection.calls.at(-1).sql, 'ROLLBACK');
  assert.ok(!connection.calls.some((call) => call.sql === 'COMMIT'));
});

test('after upgrade the exact Inventory snapshot survives without an invented selling price', async () => {
  const receipt = await prepareUpgrade(fakeDatabase(), '1');
  await verifyUpgradedSentinel(fakeDatabase(), receipt, '91', '1');
  for (const options of [{ itemMissing: true }, { profileCount: 1n }, { sentinel: { ...sentinel, company_id: '8' } }]) {
    await assert.rejects(verifyUpgradedSentinel(fakeDatabase(options), receipt, '91', '1'));
  }
  await assert.rejects(verifyUpgradedSentinel(fakeDatabase(), receipt, undefined, '1'));
  await assert.rejects(verifyUpgradedSentinel(fakeDatabase(), receipt, '92', '1'));
  await assert.rejects(verifyUpgradedSentinel(fakeDatabase(), { ...receipt, r2TableAbsentBeforeMigration: false }, '91', '1'));
});

test('deployed baseline must already contain R2 and preserve its Inventory sentinel', async () => {
  const migrations = [{ migration_name: r2Migration, finished_at: new Date(), rolled_back_at: null }];
  const current = fakeDatabase({ migrations, tableCount: 1n });
  const receipt = await prepareUpgrade(current, '1', true);
  assert.equal(receipt.r2TableAbsentBeforeMigration, false);
  await verifyUpgradedSentinel(fakeDatabase(), receipt, '91', '1', true);
  for (const options of [
    { migrations, tableCount: 0n },
    { migrations: [{ ...migrations[0], finished_at: null }], tableCount: 1n },
    { migrations: [{ migration_name: '20260824200000_inventory_item_catalog', finished_at: new Date(), rolled_back_at: null }], tableCount: 1n },
  ]) {
    const connection = fakeDatabase(options);
    await assert.rejects(prepareUpgrade(connection, '1', true));
    assert.ok(!connection.calls.some((call) => call.sql.startsWith('INSERT')));
  }
  await assert.rejects(verifyUpgradedSentinel(fakeDatabase({ profileCount: 1n }), receipt, '91', '1', true));
  await assert.rejects(verifyUpgradedSentinel(fakeDatabase(), receipt, '91', '1', false));
});

function passingReport() {
  return { success: true, numTotalTests: 6, numPassedTests: 6, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0,
    testResults: [{ name: '/repo/apps/api/tests/selling-profile.integration.test.ts', status: 'passed',
      assertionResults: Array.from({ length: 6 }, () => ({ status: 'passed' })) }] };
}

test('a successful runner exit is insufficient: all six actual DB assertions must pass without skips', () => {
  assert.equal(verifyTestReport(passingReport()), 6);
  for (const change of [
    (report) => { report.success = false; },
    (report) => { report.numPendingTests = 6; },
    (report) => { report.numTodoTests = 1; },
    (report) => { report.numFailedTests = 1; },
    (report) => { report.testResults = []; },
    (report) => { report.testResults[0].status = 'failed'; },
    (report) => { report.testResults[0].name = 'some-other.test.ts'; },
    (report) => { report.testResults[0].assertionResults = []; },
    (report) => { report.testResults[0].assertionResults.pop(); },
    (report) => { report.testResults[0].assertionResults[0].status = 'pending'; },
    (report) => { report.numPassedTests = 0; },
  ]) { const report = passingReport(); change(report); assert.throws(() => verifyTestReport(report)); }
});

const workflow = parseDocument(await readFile(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')).toJS();
const upgradeScript = await readFile(new URL('../ci/database-upgrade-compatibility.sh', import.meta.url), 'utf8');
const databaseStartScript = await readFile(new URL('../ci/start-database-service.sh', import.meta.url), 'utf8');
const hostingGateScript = await readFile(new URL('../ci/hosting-engine-gate.sh', import.meta.url), 'utf8');
const upgradeGateScript = await readFile(new URL('../ci/upgrade-engine-gate.sh', import.meta.url), 'utf8');
const engineSteps = (job, script) => job.steps.filter((step) => step.run?.includes(`scripts/ci/${script}`));

test('fresh MariaDB/MySQL and both populated upgrade jobs wire explicit R2 opt-in to disposable service databases', () => {
  for (const [id, mode] of [['hosting-compatibility', 'fresh'], ['verify', 'fresh'], ['migration-upgrade-compatibility', 'upgrade']]) {
    const job = workflow.jobs[id];
    assert.equal(job.env.RUN_R2_DB_TESTS, 'true');
    assert.equal(job.env.R2_DB_MIGRATION_MODE, mode);
    // The runner context is unavailable in jobs.<job_id>.env. Resolve it only
    // after the runner has started, before the DB preflight or evidence writer.
    assert.equal(job.env.R2_DB_GATE_ARTIFACT_DIR, undefined);
    assert.doesNotMatch(JSON.stringify(job.env), /\$\{\{\s*runner\./);
    assert.equal(job.steps[0].run, 'echo "R2_DB_GATE_ARTIFACT_DIR=$RUNNER_TEMP/r2-db-gate" >> "$GITHUB_ENV"');
    assert.equal(job.env.DATABASE_URL, job.env.R2_DATABASE_URL);
    assert.equal(new URL(job.env.R2_DATABASE_URL).pathname, '/test_mcap_finance');
    assert.equal(job.services, undefined);
    assert.ok(job.steps.every((step) => step['continue-on-error'] === undefined));
    assert.ok(job.steps.some((step) => step.uses?.startsWith('actions/upload-artifact@') && step.if === 'always()' && step.with.path.includes('r2-db-gate')));
  }
  assert.match(databaseStartScript, /--env MYSQL_DATABASE=test_mcap_finance/u);
  const verifyCommands = workflow.jobs.verify.steps.map((step) => step.run ?? '').join('\n');
  assert.match(verifyCommands, /start-database-service\.sh\s+"mysql:8\.4\./);
  for (const commands of [verifyCommands, hostingGateScript]) {
    const migration = commands.indexOf('prisma migrate deploy');
    assert.ok(migration >= 0 && commands.indexOf('node scripts/ci/selling-profile-db-gate.mjs run') > migration);
  }
  assert.deepEqual(workflow.jobs['deploy-staging'].needs, ['hosting-compatibility', 'migration-upgrade-compatibility', 'verify']);
});

test('one runner per compatibility job still gates every pinned engine independently', () => {
  const hosting = workflow.jobs['hosting-compatibility'];
  const upgrade = workflow.jobs['migration-upgrade-compatibility'];
  // Branch protection requires this exact check name.
  assert.equal(hosting.name, 'iFastNet compatibility (Node 22 / MariaDB 10.11)');
  const hostingSteps = engineSteps(hosting, 'hosting-engine-gate.sh');
  assert.equal(hostingSteps.length, 2);
  assert.match(hostingSteps[0].run, / 10\.11 mariadb:10\.11\.11@sha256:[0-9a-f]{64} 10\.11\.11-MariaDB$/);
  assert.match(hostingSteps[1].run, / 11\.4\.13 mariadb:11\.4\.13@sha256:[0-9a-f]{64} 11\.4\.13-MariaDB$/);
  const upgradeSteps = engineSteps(upgrade, 'upgrade-engine-gate.sh');
  assert.equal(upgradeSteps.length, 3);
  assert.match(upgradeSteps[0].run, / mariadb-11\.4\.13 mariadb:11\.4\.13@sha256:[0-9a-f]{64} 11\.4\.13-MariaDB "mariadb-admin ping /);
  assert.match(upgradeSteps[1].run, / mariadb-10\.11 mariadb:10\.11\.11@sha256:[0-9a-f]{64} 10\.11\.11-MariaDB "mariadb-admin ping /);
  assert.match(upgradeSteps[2].run, / mysql-8\.4 mysql:8\.4\.11@sha256:[0-9a-f]{64} 8\.4\. "mysqladmin ping /);
  assert.deepEqual(upgradeSteps.map((step) => step.env.PRODUCTION_BASELINE_MODE), ['deployed', 'historical', 'historical']);
  assert.equal(upgradeSteps[0].env.PRODUCTION_BASELINE_COMMIT, '17917803dfec5c403066773009e8f60be462d70b');
  assert.equal(String(upgradeSteps[0].env.PRODUCTION_BASELINE_MIGRATION_COUNT), '86');
  for (const [job, steps] of [[hosting, hostingSteps], [upgrade, upgradeSteps]]) {
    const prerequisites = job.steps.findIndex((step) => step.id === 'engine-prerequisites');
    assert.equal(job.strategy, undefined);
    assert.ok(prerequisites >= 0 && job.steps.indexOf(steps[0]) === prerequisites + 1);
    // A failed engine must not hide the result of the engines after it.
    for (const step of steps) assert.equal(step.if, "${{ !cancelled() && steps.engine-prerequisites.outcome == 'success' }}");
  }
  for (const script of [hostingGateScript, upgradeGateScript]) {
    assert.match(script, /^set -Eeuo pipefail$/mu);
    assert.match(script, /bash scripts\/ci\/start-database-service\.sh "\$image"/u);
    assert.match(script, /database:verify-engine/u);
    assert.match(script, /npm run test:db -w @mcap\/api/u);
    assert.match(script, /export R2_DB_GATE_ARTIFACT_DIR="\$R2_DB_GATE_ARTIFACT_DIR\/\$engine_/u);
    assert.doesNotMatch(script, /\|\| true/u);
  }
  for (const command of ['pos-recovery-db-gate.mjs', 'npm run e2e', 'database-identities.integration.sh', 'database-roundtrip.sh']) {
    assert.ok(hostingGateScript.includes(command), command);
  }
});

test('upgrade captures sentinel after baseline fixtures and verifies it immediately after candidate migrations', () => {
  const preflight = upgradeScript.indexOf('selling-profile-db-gate.mjs" preflight-upgrade');
  const firstMigration = upgradeScript.indexOf('"$baseline_prisma" migrate deploy');
  const baselineSeed = upgradeScript.indexOf('"$baseline_tsx" prisma/demo-seed.ts');
  const prepare = upgradeScript.indexOf('selling-profile-db-gate.mjs" prepare-upgrade');
  const migration = upgradeScript.indexOf('"$prisma" migrate deploy');
  const gate = upgradeScript.indexOf('selling-profile-db-gate.mjs" run');
  const baselineTests = upgradeScript.indexOf('"$baseline_vitest" run');
  const previousTests = upgradeScript.lastIndexOf('"$baseline_vitest" run');
  assert.ok(preflight > 0 && firstMigration > preflight && baselineSeed > firstMigration);
  assert.ok(prepare > baselineSeed && migration > prepare && gate > migration && previousTests > gate);
  assert.ok(baselineTests > baselineSeed && baselineTests < prepare);
  assert.match(upgradeScript, /export R2_UPGRADE_SENTINEL_ITEM_ID/);
  assert.match(upgradeScript, /R2_UPGRADE_SENTINEL_ITEM_ID=%s\\n[\s\S]*GITHUB_ENV/);
  assert.doesNotMatch(upgradeScript, /selling-profile-db-gate[^\n]*\|\| true/);
});

test('the R2 currency fixture obeys the real GLOBAL scope CHECK and can be reused without modifying a row', async () => {
  const source = await readFile(new URL('../../apps/api/tests/selling-profile.integration.test.ts', import.meta.url), 'utf8');
  const migration = await readFile(new URL('../../apps/api/prisma/migrations/20260821200000_company_owned_currencies/migration.sql', import.meta.url), 'utf8');
  assert.match(migration, /`scope` = 'GLOBAL' AND `scope_key` = 'GLOBAL'/);
  assert.match(source, /currency\.upsert\(\{ where: \{ scopeKey_code: \{ scopeKey: "GLOBAL", code: "XTS" \} \}/);
  assert.match(source, /scope: "GLOBAL", scopeKey: "GLOBAL" \}, update: \{\}/);
  assert.doesNotMatch(source, /scopeKey: fixtureId/);
});

test('grocery frontend HTTP-harness gate is typed, runs after Chromium installation and retains failure artifacts', () => {
  const steps = workflow.jobs.verify.steps;
  assert.ok(steps.some((step) => step.run?.includes('node node_modules/typescript/bin/tsc -p tsconfig.grocery-integration.json --noEmit')));
  const install = steps.findIndex((step) => step.run?.includes('install --with-deps chromium'));
  const run = steps.findIndex((step) => step.run === 'node node_modules/@playwright/test/cli.js test --config playwright.grocery-integration.config.ts');
  assert.ok(install >= 0 && run > install);
  assert.match(steps[run].name, /HTTP harness/);
  assert.equal(steps[run]['continue-on-error'], undefined);
  assert.ok(steps.some((step) => step.uses?.startsWith('actions/upload-artifact@') && step.with.path.includes('tmp/agent/grocery-integration-results/')));
});
