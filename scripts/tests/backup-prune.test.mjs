import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sha256File } from "../lib/backup-format.mjs";

const repository = fileURLToPath(new URL("../..", import.meta.url));
const script = path.join(repository, "deploy/scripts/prune-cpanel-backups.sh");
const verifier = path.join(repository, "scripts/lib/backup-pair-verifier.mjs");
const DAY = 86_400;

async function makePair(root, name, ageDays, { tamper = false } = {}) {
  const database = path.join(root, `${name}.sql.gz.jwb`);
  const media = path.join(root, `${name}.tar.gz.jwb`);
  const files = [database, `${database}.json`, media, `${media}.json`];
  for (const file of files) await writeFile(file, `${name}:${path.basename(file)}`);
  const member = async (artifact) => ({
    artifact: { file: path.basename(artifact), sha256: await sha256File(artifact) },
    manifest: { file: `${path.basename(artifact)}.json`, sha256: await sha256File(`${artifact}.json`) },
  });
  const pair = path.join(root, `mcap-backup-pair-${name}.json`);
  await writeFile(pair, JSON.stringify({
    format: "mcap-backup-pair-v1", pairId: randomUUID(), createdAt: new Date().toISOString(),
    database: await member(database), media: await member(media),
  }));
  if (tamper) await writeFile(media, "changed after the pair was written");
  const when = Date.now() / 1000 - ageDays * DAY;
  for (const file of [...files, pair]) await utimes(file, when, when);
  return [...files, pair].map((file) => path.basename(file));
}

const run = (mode, root, keepCount, keepDays) => execFileSync(
  "bash", [script, mode, root, String(keepCount), String(keepDays), verifier, process.execPath], { encoding: "utf8" });

test("backup pruning lists first and removes only old, verified pairs beyond the newest ones", async (context) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "mcap-backup-prune-")));
  context.after(() => rm(root, { recursive: true, force: true }));
  const recent = await makePair(root, "recent", 1);
  const newestOld = await makePair(root, "newest-old", 30);
  const old = await makePair(root, "old", 40);
  const oldest = await makePair(root, "oldest", 50);
  const broken = await makePair(root, "broken", 60, { tamper: true });
  await writeFile(path.join(root, "payroll-keys-1.jwb"), "keys");
  const before = (await readdir(root)).sort();

  const listed = run("list", root, 2, 14);
  assert.deepEqual((await readdir(root)).sort(), before, "list changes nothing");
  assert.match(listed, /backup pairs: 5/u);
  assert.match(listed, /would remove 2 verified pair\(s\)/u);
  assert.match(listed, /kept 1 old pair\(s\) that did not verify/u);
  assert.doesNotMatch(listed, /mcap-backup-pair-|newest-old|sql\.gz|tar\.gz/u, "the output names no files");

  const applied = run("apply", root, 2, 14);
  assert.match(applied, /removed 2 verified pair\(s\)/u);
  const after = new Set(await readdir(root));
  for (const file of [...recent, ...newestOld, ...broken, "payroll-keys-1.jwb"]) assert.ok(after.has(file), `${file} stays`);
  for (const file of [...old, ...oldest]) assert.ok(!after.has(file), `${file} is removed`);
});

test("backup pruning keeps young pairs even beyond the newest count", async (context) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "mcap-backup-prune-")));
  context.after(() => rm(root, { recursive: true, force: true }));
  for (const age of [1, 2, 3]) await makePair(root, `day-${age}`, age);
  assert.match(run("apply", root, 1, 14), /removed 0 pairs/u);
  assert.equal((await readdir(root)).length, 15);
});

test("backup pruning works inside CageFS without /dev/fd", async () => {
  const { readFile } = await import("node:fs/promises");
  assert.doesNotMatch(await readFile(script, "utf8"), /<\s*<\s*\(/u);
});

test("backup pruning refuses an unknown mode or a relative directory", () => {
  assert.throws(() => run("delete", "/tmp", 1, 1));
  assert.throws(() => run("list", "relative", 1, 1));
});
