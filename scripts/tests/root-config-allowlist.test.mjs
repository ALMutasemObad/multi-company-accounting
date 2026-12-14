import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// Root-level config only grows on purpose. A one-off harness config belongs next to
// its tests (tests/<suite>/) or in an app folder, and is deleted when the work ends.
const allowed = new Set([
  "architecture-boundaries.json",
  "docker-compose.yml",
  "ecosystem.config.cjs",
  "package-lock.json",
  "package.json",
  "playwright.config.ts",
  "playwright.grocery-integration.config.ts",
  "playwright.integration.config.ts",
  "playwright.subscription-acceptance.config.ts",
  "playwright.subscription-discovery.config.ts",
  "playwright.track-e.config.ts",
  "playwright.track-r1.config.ts",
  "playwright.track-r3.config.ts",
  "playwright.visual.config.ts",
  "pos-recovery-db-vitest.config.ts",
  "subscription-discovery-vitest.config.mjs",
  "tsconfig.base.json",
  "tsconfig.e2e.json",
  "tsconfig.grocery-integration.json",
  "tsconfig.integration.json",
  "tsconfig.subscription-acceptance.json",
  "tsconfig.subscription-discovery.json",
  "tsconfig.track-e.json",
  "tsconfig.track-r1.json",
  "tsconfig.track-r3.json",
  "vite.grocery-integration.config.ts",
  "vite.integration.config.ts",
  "vite.subscription-acceptance.config.mjs",
  "vite.subscription-discovery.config.mjs",
  "vite.track-e.config.ts",
  "vite.track-r1-test.config.ts",
]);

test("repository root holds only approved config files", () => {
  const unexpected = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith(".") && !entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .filter((name) => !allowed.has(name))
    .sort();
  assert.deepEqual(unexpected, [], "Move new config next to its suite, or add it here with a reason in the PR.");
});
