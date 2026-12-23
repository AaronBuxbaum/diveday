#!/usr/bin/env node
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { E2E_DB_SNAPSHOT_DIR, e2eBuildEnv } from "./e2e-build-env.mjs";
import { buildFingerprint, writeBuildEvidence } from "./e2e-build-evidence.mjs";
import { runBounded, runBoundedAsync, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

const root = process.cwd();
const sw = runBounded("pnpm", ["build:sw"], {
  stdio: "inherit",
  timeoutMs: SUBPROCESS_TIMEOUTS.build,
});
if (sw.status !== 0) process.exit(sw.status ?? 1);
const fingerprint = buildFingerprint(root);
const snapshotStage = mkdtempSync(path.join(tmpdir(), "diveday-e2e-db-"));
process.on("exit", () => rmSync(snapshotStage, { recursive: true, force: true }));
const snapshot = runBoundedAsync(
  "pnpm",
  ["exec", "tsx", "scripts/e2e-db-snapshot.ts", snapshotStage],
  {
    stdio: "inherit",
    timeoutMs: SUBPROCESS_TIMEOUTS.build,
    env: { ...process.env, NODE_ENV: "production" },
  },
);
const result = runBounded("pnpm", ["exec", "next", "build"], {
  stdio: "inherit",
  timeoutMs: SUBPROCESS_TIMEOUTS.build,
  env: e2eBuildEnv(),
});
if (result.status !== 0) process.exit(result.status ?? 1);
const swAssets = runBounded("pnpm", ["build:sw:assets"], {
  stdio: "inherit",
  timeoutMs: SUBPROCESS_TIMEOUTS.build,
});
if (swAssets.status !== 0) process.exit(swAssets.status ?? 1);
const snapshotResult = await snapshot;
if (snapshotResult.status !== 0) {
  console.error("e2e: the database snapshot did not build; see its output above.");
  process.exit(snapshotResult.status);
}
const snapshotDir = path.join(root, E2E_DB_SNAPSHOT_DIR);
rmSync(snapshotDir, { recursive: true, force: true });
cpSync(snapshotStage, snapshotDir, { recursive: true });
writeBuildEvidence(root, fingerprint);
console.log("e2e: production build input fingerprint recorded.");
