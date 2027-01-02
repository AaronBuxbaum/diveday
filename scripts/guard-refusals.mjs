#!/usr/bin/env node
// Lists the `check:repo` guards that have refused nothing in 90 days, for the quarterly pass that
// deletes or merges them: a guard earns its place by catching something.
//
// The ledger, `scripts/guard-refusals.json`, is folded from the `check-repo-results` artifact every
// CI run uploads (`scripts/repo-check-report.mjs`). The artifacts live 90 days, so the ledger is
// what keeps a refusal past that: `--refresh` reads every artifact newer than the ledger's
// `scannedThrough` and folds it in. The weekly durations-refresh workflow runs it and commits the
// ledger to main with the duration files.
//
//   pnpm guards:stale              guards with no refusal in 90 days (`--days <n>` for another span)
//   pnpm guards:refresh            fold the newer CI artifacts into the ledger (needs `gh`)

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { foldRefusals, staleGuards } from "./repo-check-report.mjs";
import { GUARDS } from "./rules-registry.mjs";
import { readBounded, runBoundedAsync, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const LEDGER = path.join(ROOT, "scripts/guard-refusals.json");
const ARTIFACT = "check-repo-results";
const PARALLEL_DOWNLOADS = 8;

function readLedger() {
  try {
    return JSON.parse(readFileSync(LEDGER, "utf8"));
  } catch {
    return { scannedThrough: null, guards: {} };
  }
}

function gh(args) {
  return readBounded("gh", args, {
    cwd: ROOT,
    encoding: "utf8",
    timeoutMs: SUBPROCESS_TIMEOUTS.ghCli,
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** Every unexpired `check-repo-results` artifact created after `since`, newest first. */
function newerArtifacts(repo, since) {
  const found = [];
  for (let page = 1; ; page += 1) {
    const rows = JSON.parse(
      gh([
        "api",
        `repos/${repo}/actions/artifacts?name=${ARTIFACT}&per_page=100&page=${page}`,
        "--jq",
        "[.artifacts[] | {expired, created_at, run: .workflow_run.id}]",
      ]),
    );
    for (const row of rows) {
      if (since && row.created_at <= since) return found;
      if (!row.expired && row.run) found.push(row);
    }
    if (rows.length < 100) return found;
  }
}

/** Downloads each run's record; a run whose download fails is skipped and named. */
async function downloadRecords(repo, artifacts) {
  const dir = mkdtempSync(path.join(tmpdir(), "guard-refusals-"));
  const records = [];
  let skipped = 0;
  const queue = [...artifacts];
  async function worker() {
    for (let artifact = queue.shift(); artifact; artifact = queue.shift()) {
      const target = path.join(dir, String(artifact.run));
      const result = await runBoundedAsync(
        "gh",
        ["run", "download", String(artifact.run), "-R", repo, "-n", ARTIFACT, "-D", target],
        { cwd: ROOT, stdio: "ignore", timeoutMs: SUBPROCESS_TIMEOUTS.ghCli },
      );
      try {
        if (result.status !== 0) throw new Error(`exit ${result.status}`);
        const file = readdirSync(target).find((name) => name.endsWith(".json"));
        if (!file) throw new Error(`run ${artifact.run} holds no record`);
        const record = JSON.parse(readFileSync(path.join(target, file), "utf8"));
        records.push({ ...record, at: record.at || artifact.created_at });
      } catch {
        skipped += 1;
      }
    }
  }
  await Promise.all(Array.from({ length: PARALLEL_DOWNLOADS }, worker));
  rmSync(dir, { recursive: true, force: true });
  return { records, skipped };
}

async function refresh() {
  const repo =
    process.env.GITHUB_REPOSITORY ||
    gh(["api", "repos/{owner}/{repo}", "--jq", ".full_name"]).trim();
  const ledger = readLedger();
  const artifacts = newerArtifacts(repo, ledger.scannedThrough);
  const { records, skipped } = await downloadRecords(repo, artifacts);
  const ids = GUARDS.map(([id]) => id);
  const newest = artifacts[0]?.created_at ?? ledger.scannedThrough;
  writeFileSync(LEDGER, `${JSON.stringify(foldRefusals(ledger, records, ids, newest), null, 2)}\n`);
  console.log(
    `guard-refusals: folded ${records.length} of ${artifacts.length} runs${skipped ? ` (${skipped} unreadable, skipped)` : ""} into ${path.relative(ROOT, LEDGER)}`,
  );
}

function list(days) {
  const ledger = readLedger();
  const ids = GUARDS.map(([id]) => id);
  const stale = staleGuards(ledger, ids, { days });
  const unseen = ids.filter((id) => !ledger.guards?.[id]);
  console.log(
    `Ledger read through ${ledger.scannedThrough ?? "never"} (pnpm guards:refresh to update).`,
  );
  if (stale.length === 0) {
    console.log(`Every guard has refused something in the last ${days} days.`);
  } else {
    console.log(
      `${stale.length} guards have refused nothing in the last ${days} days; delete or merge each:`,
    );
    for (const row of stale) {
      const last = row.lastRefused
        ? `last refused ${row.lastRefused}`
        : `never refused (tracked since ${row.firstSeen})`;
      console.log(`- ${row.id}: ${last}`);
    }
  }
  if (unseen.length > 0) console.log(`Not in the ledger yet: ${unseen.join(", ")}.`);
}

const daysAt = process.argv.indexOf("--days");
if (process.argv.includes("--refresh")) await refresh();
else list(daysAt === -1 ? 90 : Number(process.argv[daysAt + 1]));
