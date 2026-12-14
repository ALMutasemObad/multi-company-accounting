import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const readJson = async (relativePath) => JSON.parse(
  await readFile(new URL(relativePath, import.meta.url), "utf8"),
);

const parse = (version) => version.replace(/^[\^~]/u, "").split(".").map(Number);
const atLeast = (actual, minimum) => {
  const a = parse(actual);
  const b = parse(minimum);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index];
  }
  return true;
};

// Minimum versions that close advisories we have reviewed. Raise a floor when a
// new advisory lands; never lower one. Exact pins live in package.json only.
const patchedFloors = {
  "body-parser": "2.4.0",
  "cross-spawn": "7.1.1",
  "deepmerge-ts": "8.0.1",
  "effect": "3.22.1",
  "fast-uri": "3.1.9",
  "mariadb": "3.5.4",
  "mysql2": "3.23.1",
  "proxy-addr": "2.0.8",
  "qs": "6.16.1",
  "source-map-js": "1.2.2",
};

test("every root override is the version the lockfile resolves", async () => {
  const manifest = await readJson("../../package.json");
  const lockfile = await readJson("../../package-lock.json");
  for (const [name, wanted] of Object.entries(manifest.overrides ?? {})) {
    const resolved = lockfile.packages?.[`node_modules/${name}`];
    assert.ok(resolved, `${name} is overridden but not in the lockfile`);
    if (/^\d/u.test(wanted)) assert.equal(resolved.version, wanted, name);
    else assert.ok(atLeast(resolved.version, wanted), `${name} ${resolved.version} < ${wanted}`);
  }
});

test("no installed copy of a patched package is below its reviewed floor", async () => {
  for (const lockPath of ["../../package-lock.json", "../../deploy/scripts/prisma-toolchain/package-lock.json"]) {
    const lockfile = await readJson(lockPath);
    for (const [entry, dependency] of Object.entries(lockfile.packages ?? {})) {
      const name = entry.slice(entry.lastIndexOf("node_modules/") + "node_modules/".length);
      const floor = patchedFloors[name];
      if (floor && dependency.version) {
        assert.ok(atLeast(dependency.version, floor), `${lockPath}: ${entry} ${dependency.version} < ${floor}`);
      }
    }
  }
});
