import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseDocument } from 'yaml';
import { classify, isDocsOnly } from '../ci/docs-only-change.mjs';

const sha = 'a'.repeat(40);
const change = (file, status = 'M', oldMode = status === 'A' ? '000000' : '100644', newMode = '100644') =>
  `:${oldMode} ${newMode} ${sha} ${sha} ${status}\0${file}\0`;

test('only added or edited Markdown files under docs/ count as documentation', () => {
  assert.equal(isDocsOnly(change('docs/user-guide/crm-en.md', 'A')), true);
  assert.equal(isDocsOnly(change('docs/README.md') + change('docs/دليل/المبيعات.md', 'A')), true);
  for (const diff of [
    '',
    'unexpected',
    change('docs/a.md') + change('apps/api/src/app.ts'),
    change('README.md'),
    change('AGENTS.md'),
    change('THIRD_PARTY_NOTICES.md'),
    change('apps/docs/a.md'),
    change('docs/data.json'),
    change('docs/tool.mjs'),
    change('.github/workflows/ci.yml'),
    change('docs/a.md', 'D', '100644', '000000'),
    change('docs/a.md', 'T', '100644', '120000'),
    change('docs/a.md', 'A', '000000', '120000'),
    change('docs/a.md', 'M', '100644', '100755'),
    change('docs/a.md').slice(0, -1),
  ]) assert.equal(isDocsOnly(diff), false, JSON.stringify(diff));
});

test('only a pull request merge commit can be classified as documentation', () => {
  const git = (parents) => (args) => args[0] === 'rev-list' ? `${[sha, ...Array(parents).fill(sha)].join(' ')}\n` : change('docs/a.md');
  assert.equal(classify('pull_request', git(2)), true);
  assert.equal(classify('pull_request', git(1)), false);
  assert.equal(classify('push', git(2)), false);
  assert.equal(classify('workflow_dispatch', git(2)), false);
  assert.equal(classify(undefined, git(2)), false);
  assert.throws(() => classify('pull_request', () => { throw new Error('git failed'); }));
});

test('CI skips the full gates only after the documentation checks succeeded', async () => {
  const { jobs } = parseDocument(await readFile(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')).toJS();
  const { changes } = jobs;
  // Skipping this job on main would also skip the deployment that depends on it.
  assert.equal(changes.if, undefined);
  assert.equal(changes['continue-on-error'], undefined);
  assert.equal(changes.outputs.docs_only, '${{ steps.classify.outputs.docs_only }}');
  const classifyStep = changes.steps.findIndex((step) => step.id === 'classify');
  assert.equal(changes.steps[classifyStep].run, 'node scripts/ci/docs-only-change.mjs');
  assert.equal(changes.steps.find((step) => step.uses?.startsWith('actions/checkout@')).with['fetch-depth'], 2);
  const checks = changes.steps.slice(classifyStep + 1);
  for (const step of checks) {
    assert.equal(step.if, "steps.classify.outputs.docs_only == 'true'");
    assert.equal(step['continue-on-error'], undefined);
  }
  const commands = checks.map((step) => step.run ?? '').join('\n');
  for (const command of ['node scripts/architecture-boundaries.mjs', 'node scripts/architecture-debt-ratchet.mjs', 'npm run infra:test']) {
    assert.ok(commands.includes(command), command);
  }
  // A failed classification or documentation check runs, not skips, the full gates.
  for (const id of ['hosting-compatibility', 'migration-upgrade-compatibility', 'verify']) {
    assert.equal(jobs[id].needs, 'changes');
    assert.equal(jobs[id].if, "${{ !cancelled() && (needs.changes.result != 'success' || needs.changes.outputs.docs_only != 'true') }}");
  }
});
