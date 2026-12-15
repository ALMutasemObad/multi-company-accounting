#!/usr/bin/env node
// Company isolation ratchet.
//
// The API's Prisma client can run with MCAP_COMPANY_SCOPE_GUARD=report, which records every query
// on a company-scoped model that does not name companyId (apps/api/src/company-scope-guard.ts).
// Most existing sites read or write by primary key after a company-scoped lookup, which is safe
// but not self-evident. This ratchet freezes those sites: a new unscoped site in apps/api/src
// fails CI until it is scoped, or reviewed and added to the baseline on purpose.
//
//   node scripts/company-scope-ratchet.mjs check <report>    fail on new sites
//   node scripts/company-scope-ratchet.mjs update <report>   rewrite the baseline
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const baselinePath = resolve(dirname(fileURLToPath(import.meta.url)), "company-scope-baseline.json");

export function sitesFromReport(text) {
  const sites = new Set();
  for (const line of text.split(/\r?\n/u)) {
    const match = line.match(/^([A-Za-z0-9]+)\.([A-Za-z]+) without companyId in (where|data) at (?:.* )?\(?(src\/[^:()\s]+)/u);
    if (match) sites.add(`${match[1]}.${match[2]} ${match[3]} @ ${match[4]}`);
  }
  return [...sites].sort();
}

function main() {
  const [command, reportPath] = process.argv.slice(2);
  if (!["check", "update"].includes(command) || !reportPath) {
    console.error("usage: company-scope-ratchet.mjs check|update <report>");
    process.exit(2);
  }
  let report = "";
  try {
    report = readFileSync(reportPath, "utf8");
  } catch {
    // No report means no query reached the guard with a violation.
  }
  const sites = sitesFromReport(report);
  if (command === "update") {
    writeFileSync(baselinePath, `${JSON.stringify({ sites }, null, 2)}\n`);
    console.log(`Company scope baseline updated: ${sites.length} reviewed site(s).`);
    return;
  }
  const baseline = new Set(JSON.parse(readFileSync(baselinePath, "utf8")).sites);
  const added = sites.filter((site) => !baseline.has(site));
  const gone = [...baseline].filter((site) => !sites.includes(site));
  if (gone.length > 0) {
    console.log(`${gone.length} baseline site(s) were not seen in this run (scoped since, or not exercised).`);
  }
  if (added.length > 0) {
    console.error("New queries on company-scoped models without companyId:");
    for (const site of added) console.error(`  ${site}`);
    console.error("Scope them by companyId, or review and run: node scripts/company-scope-ratchet.mjs update <report>");
    process.exit(1);
  }
  console.log(`Company scope ratchet passed: ${sites.length} known site(s), none new.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
